/**
 * The Claude Console sign-in held by `ant`, Anthropic's own command-line program.
 *
 * `ant` runs the OAuth exchange, stores the result, refreshes it, and revokes
 * it (https://platform.claude.com/docs/en/cli-sdks-libraries/cli/authentication).
 * This module only starts its commands, in a configuration directory of its
 * own, so a sign-in the user keeps for the terminal is neither read nor changed.
 *
 * @module @deepseek-ai/dsh-llm-anthropic-console/ant
 */
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { Readable } from 'node:stream'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle, SubprocessOutputMode, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { deadline } from '@deepseek-ai/dsh-timeout'

/** Limits and locations of the `ant` commands. */
export interface AntOptions {
  /** Program name looked up on PATH, or an absolute path. */
  readonly executable: string
  /** Directory where `ant` keeps this application's sign-in. */
  readonly directory: string
  /** Deadline in milliseconds of a command that needs no person, and of the page a sign-in starts with. */
  readonly commandTimeoutMs: number
  /** Time in milliseconds that `ant` waits for the user to approve in the browser. */
  readonly signInTimeoutMs: number
}

/** One browser sign-in in progress. */
export interface SignInAttempt {
  /** Claude Console page that asks the user for approval; `undefined` when `ant` gave none in time. */
  readonly url: Promise<string | undefined>
  /** Whether `ant` stored a sign-in; never rejects. */
  readonly completed: Promise<boolean>
}

/** Where Anthropic's installer, Homebrew, and `go install` put `ant`; a desktop session's PATH often lacks them. */
const INSTALL_DIRECTORIES = [
  join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), 'go', 'bin'),
].join(delimiter)

/** Version line that tells this program apart from Apache Ant, which has the same name. */
const VERSION_LINE = /^ant version \d/

/** The approval page `ant` prints, followed by the whitespace that shows it is complete. */
const AUTHORIZE_URL = /https:\/\/[^\s/]+\/oauth\/authorize\?\S+(?=\s)/

/** Most output kept of one stream; every command prints a few lines. */
const MAX_OUTPUT_BYTES = 65_536
const COLLECTED = { maxBytes: MAX_OUTPUT_BYTES }

/** Time a cancelled command has to exit. */
const GRACE_MS = 2_000

/**
 * How long one printed token serves further requests. `ant` renews a token
 * that has two minutes left, so a token it just printed outlives this.
 */
const TOKEN_REUSE_MS = 5_000

/** Find the approval page in the output, and keep reading so the program never writes to a closed stream. */
function authorizeUrl(output: Readable | undefined, timeoutMs: number): Promise<string | undefined> {
  const found = Promise.withResolvers<string | undefined>()
  let text = ''
  output?.setEncoding('utf8')
  output?.on('data', (chunk: string) => {
    text = (text + chunk).slice(-MAX_OUTPUT_BYTES)
    const url = AUTHORIZE_URL.exec(text)?.[0]
    if (url !== undefined) found.resolve(url)
  })
  const ended = (): void => { found.resolve(undefined) }
  output?.once('close', ended).once('error', ended)
  const timer = setTimeout(ended, timeoutMs)
  return found.promise.finally(() => { clearTimeout(timer) })
}

/** Runs `ant` for one installation of this application. */
export class AntCli {
  /** Paths already identified as Anthropic's program. */
  private readonly identified = new Set<string>()
  private completedSignIns = 0
  private token: { readonly value: Promise<string | undefined>; until: number } | undefined

  /**
   * @param subprocess - process service the commands run under.
   * @param options - program, directory, and deadlines.
   */
  constructor(private readonly subprocess: Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>, private readonly options: AntOptions) {}

  /**
   * Sign-ins completed since the application started. The stored sign-in can
   * belong to another organization each time this changes.
   * @returns the count.
   */
  get signIns(): number {
    return this.completedSignIns
  }

  /**
   * Find Anthropic's program.
   * @returns its path, or `undefined` when it is not installed.
   */
  async locate(): Promise<string | undefined> {
    for (const environment of [undefined, { PATH: INSTALL_DIRECTORIES }]) {
      let path: string
      try {
        path = await this.subprocess.resolveExecutable(this.options.executable, environment)
      } catch (error) {
        if (error instanceof SubprocessExecutableNotFoundError) continue
        throw error
      }
      if (this.identified.has(path)) return path
      if (VERSION_LINE.test(await this.run(path, ['--version']) ?? '')) {
        this.identified.add(path)
        return path
      }
    }
    return undefined
  }

  /**
   * Read a current access token, which `ant` renews first when it is about to expire.
   * @returns the token, or `undefined` when no sign-in is stored.
   */
  accessToken(): Promise<string | undefined> {
    if (this.token === undefined || this.token.until <= Date.now()) {
      // Concurrent callers share one read: two renewals would spend the same refresh token.
      const read = { value: this.readToken(), until: Infinity }
      this.token = read
      read.value.then(() => { read.until = Date.now() + TOKEN_REUSE_MS }, () => { read.until = 0 })
    }
    return this.token.value
  }

  private async readToken(): Promise<string | undefined> {
    const program = await this.locate()
    if (program === undefined) return undefined
    return (await this.run(program, ['auth', 'print-credentials', '--access-token']))?.trim() || undefined
  }

  /**
   * Start a sign-in. The caller opens the page: a browser started by `ant`
   * would end with it on systems that stop a program's whole process group.
   * @param program - path from {@link locate}.
   * @param signal - ends the attempt.
   * @returns the attempt, whose page and outcome arrive later.
   * @throws when `signal` is already aborted.
   */
  signIn(program: string, signal: AbortSignal): SignInAttempt {
    const child = this.start([
      program, 'auth', 'login', '--no-browser', '--callback-port', '0', '--timeout', `${this.options.signInTimeoutMs}ms`,
    ], signal, 'pipe')
    const settled = (completed: boolean): boolean => {
      this.token = undefined
      if (completed) this.completedSignIns += 1
      return completed
    }
    return {
      url: authorizeUrl(child.stderr, this.options.commandTimeoutMs),
      completed: this.finish(child).then(settled, () => settled(false)),
    }
  }

  /**
   * Revoke the stored sign-in at Anthropic and delete it, with the organization
   * it was bound to, so the next sign-in can choose another.
   * @throws Error when it could not be deleted.
   */
  async signOut(): Promise<void> {
    const program = await this.locate()
    const removed = program === undefined ? undefined : await this.run(program, ['auth', 'logout', '--all'])
    this.token = undefined
    if (removed === undefined) throw new Error('llm-anthropic-console: ant did not remove the stored sign-in')
  }

  /** Run one unattended command; `undefined` when it reports a failure. */
  private async run(program: string, args: readonly string[]): Promise<string | undefined> {
    using limit = deadline(undefined, this.options.commandTimeoutMs, 'ANTHROPIC_COMMAND_TIMEOUT')
    const child = this.start([program, ...args], limit.signal, COLLECTED)
    const succeeded = await this.finish(child)
    limit.signal.throwIfAborted()
    return succeeded ? child.collected.stdout?.readFrom(0).text : undefined
  }

  private start(argv: readonly string[], signal: AbortSignal, stderr: SubprocessOutputMode): SubprocessHandle {
    // Another credential, profile, or endpoint from the environment would take precedence over the stored sign-in.
    const ambient = Object.keys(process.env).filter(name => /^ANTHROPIC_/i.test(name))
    return this.subprocess.spawn({
      argv,
      cwd: homedir(),
      env: { ...Object.fromEntries(ambient.map(name => [name, undefined])), ANTHROPIC_CONFIG_DIR: this.options.directory },
      signal,
      graceMs: GRACE_MS,
      stdio: { stdin: 'ignore', stdout: COLLECTED, stderr },
    })
  }

  private async finish(child: SubprocessHandle): Promise<boolean> {
    try {
      return (await child.done).exitCode === 0
    } finally {
      child.terminate()
      await child.waitForExit()
    }
  }
}
