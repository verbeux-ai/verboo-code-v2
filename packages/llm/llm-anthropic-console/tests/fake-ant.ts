/** A subprocess service whose programs are doubles of `ant`, Anthropic's command-line program. */
import { PassThrough } from 'node:stream'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'

/** What `ant auth login --no-browser --callback-port 0` prints, with fixture values. */
export const APPROVAL_URL = 'https://platform.claude.com/oauth/authorize?client_id=fixture&redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback&state=fixture'
const LOGIN_OUTPUT = `Creating profile "default".\nAuthorization URL (open on the machine where your SSH session originates):\n\n  ${APPROVAL_URL}\n\nWaiting for callback on http://localhost:1/callback ...\n`

/** Where the default lookup finds `ant`. */
export const ANT = '/fixture/bin/ant'

interface Reply { code: number; stdout?: string }

/** Programs and the stored sign-in of one fixture computer. */
export class FakeAnt implements Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> {
  /** Every started command. */
  readonly spawned: SubprocessSpawnSpec[] = []
  /** Reply of `--version`, by program path. */
  versions: Record<string, Reply> = { [ANT]: { code: 0, stdout: 'ant version 2.24.0\n' } }
  /** Program found on PATH. */
  onPath: string | undefined = ANT
  /** Program found where installers put it. */
  installed: string | undefined
  /** What a login prints before it waits for the browser. */
  loginOutput: readonly string[] = [LOGIN_OUTPUT]
  /** Replaces the reply of one command, named by its first two arguments. */
  readonly replies = new Map<string, () => Promise<Reply>>()
  private browser = Promise.withResolvers<string | undefined>()

  /** @param token - access token of the stored sign-in, when there is one. */
  constructor(public token?: string) {}

  /** Finish the browser step of the current login. A missing token stands for a refusal. */
  answer(token?: string): void {
    this.browser.resolve(token)
  }

  /** Started commands without the program path. */
  get commands(): string[] {
    return this.spawned.map(spec => spec.argv.slice(1).join(' '))
  }

  async resolveExecutable(command: string, env?: Readonly<Record<string, string>>): Promise<string> {
    const found = env === undefined ? this.onPath : this.installed
    if (found === undefined) throw new SubprocessExecutableNotFoundError(`${command} was not found`)
    return found
  }

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    spec.signal?.throwIfAborted()
    this.spawned.push(spec)
    const stderr = new PassThrough()
    let stdout = ''
    const killed = Promise.withResolvers<SubprocessOutcome>()
    spec.signal?.addEventListener('abort', () => { killed.resolve({ exitCode: null, signal: 'SIGTERM' }) }, { once: true })
    const ran = this.run(spec.argv, stderr).then((reply): SubprocessOutcome => {
      stdout = reply.stdout ?? ''
      return { exitCode: reply.code, signal: null }
    })
    const done = Promise.race([ran, killed.promise]).finally(() => { stderr.end() })
    return {
      stdin: undefined, stdout: undefined, control: undefined,
      stderr: spec.stdio.stderr === 'pipe' ? stderr : undefined,
      collected: { stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) } },
      done, terminate: () => {}, waitForExit: async () => true,
    }
  }

  private async run([program = '', ...args]: readonly string[], stderr: PassThrough): Promise<Reply> {
    if (args[0] === '--version') return this.versions[program] ?? { code: 1 }
    const command = args.slice(0, 2).join(' ')
    const replaced = this.replies.get(command)
    if (replaced !== undefined) return replaced()
    switch (command) {
      case 'auth print-credentials': return this.token === undefined ? { code: 1 } : { code: 0, stdout: `${this.token}\n` }
      case 'auth logout':
        this.token = undefined
        return { code: 0 }
      case 'auth login': {
        this.browser = Promise.withResolvers()
        for (const part of this.loginOutput) {
          stderr.write(part)
          await new Promise(resolve => setImmediate(resolve)) // Deliver each part on its own.
        }
        const token = await this.browser.promise
        if (token === undefined) return { code: 1 }
        this.token = token
        return { code: 0 }
      }
      default: throw new Error(`Unexpected command: ${args.join(' ')}`)
    }
  }
}
