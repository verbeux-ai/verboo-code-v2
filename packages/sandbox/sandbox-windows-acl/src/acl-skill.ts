/**
 * Registers the bundled Windows sandbox ACL diagnosis skill.
 *
 * The provider extracts a private filesystem copy on first use so external
 * PowerShell can execute the script even when the package lives inside ASAR or SEA.
 * Disposing the registration removes both the provider and its resource copy.
 *
 * @module @deepseek-ai/dsh-sandbox-windows-acl
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { BUNDLED_SKILL_RANK, type SkillCandidate, type SkillProvider } from '@deepseek-ai/dsh-skill'
import { parse as parseYaml } from 'yaml'

/** Bundled skill that diagnoses Windows sandbox ACL failures. */
export const ACL_DIAGNOSIS_SKILL = 'diagnose-windows-sandbox-acl'

/** Provider name this module registers the skill under. */
const PROVIDER = 'dsh-windows-acl'

function parseSkill(raw: string, path: string): { description: string; content: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) throw new Error(`dsh-sandbox-windows-acl: ${path} has no YAML frontmatter`)
  const metadata: unknown = parseYaml(frontmatter[1])
  const description = typeof metadata === 'object' && metadata !== null && 'description' in metadata
    ? metadata.description
    : undefined
  if (typeof description !== 'string' || description.length === 0) {
    throw new Error(`dsh-sandbox-windows-acl: ${path} has no description`)
  }
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

/**
 * Register the diagnostic catalog independently of its executable resources.
 * @param ctx - Context that owns the registration.
 */
export function registerAclDiagnosisSkill(ctx: Context): void {
  const packaged = fileURLToPath(new URL(`../assets/${ACL_DIAGNOSIS_SKILL}/`, import.meta.url))
  const locator = join(packaged, 'SKILL.md')
  ctx.effect(function* () {
    const lifetime = new AbortController()
    let metadata: Promise<{ raw: string; description: string }> | undefined
    let resources: Promise<string> | undefined
    yield async () => {
      lifetime.abort()
      const directory = await resources?.catch(() => undefined)
      if (directory !== undefined) await rm(directory, { recursive: true, force: true })
    }
    const readMetadata = () => metadata ??= readFile(locator, { encoding: 'utf8', signal: lifetime.signal })
      .then(raw => ({ raw, description: parseSkill(raw, locator).description }))
      .catch((error: unknown) => {
        metadata = undefined
        throw error
      })
    const materialize = async (): Promise<string> => {
      const { raw } = await readMetadata()
      const signal = lifetime.signal
      signal.throwIfAborted()
      const directory = await mkdtemp(join(tmpdir(), 'dsh-acl-skill-'))
      try {
        await mkdir(join(directory, 'scripts'))
        await writeFile(join(directory, 'SKILL.md'), raw, { flag: 'wx', mode: 0o600, signal })
        const script = join('scripts', 'diagnose-windows-sandbox-acl.ps1')
        const bytes = await readFile(join(packaged, script), { signal })
        await writeFile(join(directory, script), bytes, { flag: 'wx', mode: 0o600, signal })
        signal.throwIfAborted()
        return directory
      } catch (error) {
        await rm(directory, { recursive: true, force: true })
        throw error
      }
    }
    const provider: SkillProvider = {
      name: PROVIDER,
      async list(options) {
        options.signal?.throwIfAborted()
        const { description } = await readMetadata()
        lifetime.signal.throwIfAborted()
        options.signal?.throwIfAborted()
        const candidate: SkillCandidate = {
          name: ACL_DIAGNOSIS_SKILL,
          description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: PROVIDER,
          source: 'bundled',
          rank: BUNDLED_SKILL_RANK,
          locator,
        }
        return [candidate]
      },
      async get(entry, options) {
        options.signal?.throwIfAborted()
        const directory = await (resources ??= materialize().catch((error: unknown) => {
          resources = undefined
          throw error
        }))
        lifetime.signal.throwIfAborted()
        const { rank: _rank, locator: _entryPath, ...summary } = entry
        const resourcePath = join(directory, 'SKILL.md')
        const raw = await readFile(resourcePath, { encoding: 'utf8', signal: options.signal })
        lifetime.signal.throwIfAborted()
        return {
          ...summary,
          resourceBase: { kind: 'directory', path: directory },
          content: parseSkill(raw, resourcePath).content,
        }
      },
    }
    yield ctx.skills.registerProvider(() => provider)
  }, 'Windows ACL diagnosis skill resources')
}
