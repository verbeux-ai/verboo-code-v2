/** Choose which files of a local folder go to a customer server. Credentials are listed apart and never chosen silently. */
import { stat } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  GLOB_VCS_EXCLUDES, RAW_OUTPUT_MAX_BYTES, runRipgrep, SEARCH_GRACE_MS, SEARCH_STDERR_MAX_BYTES,
} from '@deepseek-ai/dsh-tool-fs-search'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'

const MAX_FILES = 50_000
/** The server accepts two compressed gibibytes. */
const MAX_BYTES = 2 * 1024 ** 3
const STAT_BATCH = 256

/** Rebuilt on the server, and often specific to this computer's system. */
const localOnly = [...GLOB_VCS_EXCLUDES, 'node_modules', '.venv', '__pycache__', '.DS_Store']
/** Finds credentials that ".gitignore" hides; {@link isSecret} decides. */
const secretGlobs = [
  '.env*', '.npmrc', '.netrc', '.pypirc', '.git-credentials', 'credentials', 'credentials.json', 'service*account*.json', 'id_*',
  '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', '*.tfstate',
  '**/.ssh/**', '**/.gnupg/**', '**/.kube/**', '**/.azure/**', '**/.aws/config', '**/.docker/config.json',
]
const secretNames = [
  /^\.env(?:\..+)?$/i, /^\.(?:npmrc|netrc|pypirc|git-credentials)$/i, /^credentials(?:\.json)?$/i, /^service[-_]?account.*\.json$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/i, /\.(?:pem|key|p12|pfx|jks|keystore|tfstate)$/i,
]
const example = /^\.env\.(?:example|sample|template|dist)$/i
const secretPath = /\/\.(?:(?:ssh|gnupg|kube|azure)\/|(?:aws\/config|docker\/config\.json)$)/i

/** Files that may go to the server. */
export interface ServerFiles {
  root: string
  /** Relative to `root`, with forward slashes. */
  files: string[]
  /** Files that look like credentials, in the same form. */
  secrets: string[]
  bytes: number
}

/** Takes the full path: the chosen folder itself may be the one that holds credentials. */
function isSecret(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return secretPath.test(path) || !example.test(name) && secretNames.some(pattern => pattern.test(name))
}

/**
 * List the files of a folder the way git would, whether or not git is installed.
 * @param ctx - scope with the subprocess and working-directory services.
 * @param exec - call whose project resolves a relative folder.
 * @param folder - local folder.
 * @param includeSecrets - whether files that look like credentials are chosen too.
 * @returns the selection, or why it cannot be sent.
 */
export async function chooseFiles(
  ctx: Context, exec: ToolRunContext, folder: string, includeSecrets: boolean,
): Promise<ServerFiles | 'folder_not_found' | 'folder_empty' | 'too_large'> {
  const base = exec.agent === undefined ? process.cwd() : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  const root = resolve(base, folder)
  if (!await stat(root).then(entry => entry.isDirectory(), () => false)) return 'folder_not_found'
  const list = async (...options: string[]) => {
    const excluded = localOnly.flatMap(name => [`--glob=!**/${name}`, `--glob=!**/${name}/**`])
    const found = await runRipgrep(ctx, exec, 'vps', ['--files', '--hidden', '--null', ...options, ...excluded, '--', root],
      RAW_OUTPUT_MAX_BYTES, SEARCH_GRACE_MS, SEARCH_STDERR_MAX_BYTES)
    return found.stdout.split('\0').filter(Boolean).map(path => relative(root, path).replaceAll('\\', '/'))
  }
  // A ".gitignore" applies outside a repository too. It usually hides the
  // credentials, which a second pass finds so the user learns they stayed behind.
  const [visible, hidden] = await Promise.all([
    list('--no-require-git', '--no-ignore-dot'), list('--no-ignore', ...secretGlobs.map(glob => `--iglob=${glob}`)),
  ])
  const held = (path: string) => isSecret(`${root.replaceAll('\\', '/')}/${path}`)
  const secrets = [...new Set([...visible, ...hidden])].filter(held).sort()
  const files = [...visible.filter(path => !held(path)), ...includeSecrets ? secrets : []]
  if (files.length === 0) return 'folder_empty'
  if (files.length > MAX_FILES) return 'too_large'
  let bytes = 0
  for (let start = 0; start < files.length; start += STAT_BATCH) {
    const sizes = await Promise.all(files.slice(start, start + STAT_BATCH)
      .map(file => stat(resolve(root, file)).then(entry => entry.size, () => 0)))
    bytes += sizes.reduce((total, size) => total + size, 0)
  }
  return bytes > MAX_BYTES ? 'too_large' : { root, files, secrets, bytes }
}
