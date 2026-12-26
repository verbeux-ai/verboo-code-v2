/**
 * The Claude provider route.
 *
 * Registers the `anthropic` route on `ctx.llm`, authenticated by the user's
 * Claude Console sign-in. Anthropic's `ant` program performs the sign-in and
 * keeps it; this package opens it, asks `ant` for the current access token
 * before a request, and reads from Anthropic which models are offered.
 * Without a sign-in the route lists none.
 *
 * A Console sign-in is billed by token to a Console organization. It is not a
 * Claude.ai plan sign-in, which Anthropic does not permit other applications
 * to offer (https://code.claude.com/docs/en/legal-and-compliance).
 *
 * ```yaml
 * - id: llm-anthropic-console
 *   name: '@deepseek-ai/dsh-llm-anthropic-console'
 * ```
 *
 * @module @deepseek-ai/dsh-llm-anthropic-console
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import { LiveCatalogAdapter, LiveModelCatalog, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai'
import type {} from '@deepseek-ai/dsh-subprocess'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { AntCli } from './ant.ts'
import { Config, resolveConfig } from './config.ts'
import { DISPLAY_NAME, PROVIDER, readModels } from './models.ts'
import type { ClaudeConnectionStatus, ClaudeSignInFailure, ClaudeSignInStep } from './types.ts'

export { Config } from './config.ts'
export type { ClaudeConnectionStatus, ClaudeSignInFailure, ClaudeSignInStep } from './types.ts'

/** Refusal shown when a conversation uses Claude and nobody is signed in. */
export const CONNECT_MESSAGE = 'Sign in to the Claude Console in Connections → Providers to use this model.'

/** Refusal shown when Anthropic no longer accepts the stored sign-in. */
export const EXPIRED_MESSAGE = 'Your Claude Console sign-in has ended. Sign in again in Connections → Providers.'

/** Anthropic's installer for macOS, Linux, and WSL (https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart). */
const INSTALL_COMMAND = 'curl -fsSL https://platform.claude.com/install/ant.sh | sh'

/** Names where to sign in again when Anthropic refuses the token, which happens once `ant` can no longer renew it. */
class ConsoleAdapter extends LiveCatalogAdapter {
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const call = await super.prepareCall(provider, model, signal)
    return { ...call, stream: options => signedOut(call.stream(options)) }
  }
}

async function *signedOut(chunks: AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
  for await (const chunk of chunks) {
    yield chunk.type === 'finish' && chunk.reason.kind === 'error' && chunk.reason.failure.code === 'AUTH'
      ? { ...chunk, reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL', message: EXPIRED_MESSAGE } } }
      : chunk
  }
}

/** The Claude route and the Console sign-in that authenticates it. */
export class AnthropicConsoleRoute extends TypertRemoteService {
  static inject = ['llm', 'subprocess']
  static Config = Config

  private readonly ant: AntCli
  private readonly catalog: LiveModelCatalog
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - owning Cordis context.
   * @param config - deployment configuration.
   */
  constructor(ctx: Context, config: Config = {}) {
    // Typert resolves the gateway service key from source, so it must be a
    // string literal at the call site rather than a module constant.
    super(ctx, 'llmAnthropicConsole')
    const { baseURL, generationsPerLine: perLine, ...limits } = resolveConfig(config)
    const home = launchEnvironmentOf(ctx).get('DSH_HOME')?.value ?? join(homedir(), '.verboo-code')
    this.ant = new AntCli(ctx.subprocess, { ...limits, directory: join(home, 'anthropic-console') })
    this.catalog = new LiveModelCatalog({
      // Medium is the effort Anthropic recommends starting from, and each token is billed to the user.
      profiles: resolveProfiles({ [PROVIDER]: { displayName: DISPLAY_NAME, baseURL, reasoning: 'medium' } }),
      scope: async () => await this.accessToken() === undefined ? undefined : this.scope(),
      read: async (_scope, installed, signal) =>
        readModels({ baseURL, accessToken: await this.requireToken(), perLine, installed, signal }),
      timeoutMs: limits.modelListTimeoutMs,
      refreshIntervalMs: limits.modelListRefreshIntervalMs,
      onFailure: (error) => {
        ctx.logger.warn(`llm-anthropic-console: the Claude model list could not be read (${error instanceof Error ? error.message : 'unknown failure'}); the previous list stays in use`)
      },
    })
    const registration = ctx.llm.registerAdapter([PROVIDER], new ConsoleAdapter(this.catalog, {
      // pi-ai reads `sk-ant-oat` in a key as a Claude plan token and then presents itself as Claude Code.
      // A Console token has the same prefix, so it travels as a bearer token through `authContext` instead.
      resolveApiKey: async () => {
        await this.requireToken()
        return undefined
      },
      auth: {
        credentials: {
          read: () => Promise.resolve(undefined),
          /* v8 ignore start -- pi-ai calls these only for sign-ins it runs itself, and this route offers it none. */
          list: () => Promise.resolve([]),
          modify: () => Promise.resolve(undefined),
          delete: () => Promise.resolve(),
          /* v8 ignore stop */
        },
        authContext: {
          // Every other name stays unanswered, so no credential of the environment reaches a request.
          /* v8 ignore next -- pi-ai asks for this name first and stops at its answer. */
          env: name => name === 'ANTHROPIC_AUTH_TOKEN' ? this.accessToken() : Promise.resolve(undefined),
          /* v8 ignore next -- no Anthropic credential of pi-ai is a file. */
          fileExists: () => Promise.resolve(false),
        },
      },
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
        attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref,
      ),
      onReplayDegrade: ({ model, reason }) => {
        ctx.logger.warn(`llm-anthropic-console: sending a stored "${model}" message as provider-neutral content (${reason})`)
      },
    }))
    this.catalog.mount(ctx, () => { registration.replace([PROVIDER]) })
    ctx.effect(() => () => { this.lifetime.abort() }, 'llm-anthropic-console: sign-ins in progress')
  }

  /** Identity of the served model list: another sign-in can belong to another organization. */
  private scope(): string {
    return `sign-in ${this.ant.signIns}`
  }

  /** The current token; a program that cannot be run is reported and counts as signed out. */
  private async accessToken(): Promise<string | undefined> {
    try {
      return await this.ant.accessToken()
    } catch (error) {
      this.ctx.logger.warn(`llm-anthropic-console: ant could not be run (${error instanceof Error ? error.message : 'unknown failure'}); Claude is disconnected`)
      return undefined
    }
  }

  private async requireToken(): Promise<string> {
    const token = await this.accessToken()
    if (token === undefined) throw new LlmError(CONNECT_MESSAGE, 'MISSING_CREDENTIAL')
    return token
  }

  /**
   * Report the sign-in this computer holds.
   * @returns the connection state, without any part of a token.
   */
  @Remote('status')
  async status(): Promise<ClaudeConnectionStatus> {
    if (await this.accessToken() !== undefined) return { connected: true, installed: true }
    if (await this.ant.locate() !== undefined) return { connected: false, installed: true }
    return { connected: false, installed: false, ...process.platform === 'win32' ? {} : { installCommand: INSTALL_COMMAND } }
  }

  /**
   * Sign in through the browser, then read the models the sign-in can use.
   * The read is free and runs no inference.
   * @param signal - caller cancellation, which ends an attempt the user has not approved yet.
   * @returns the page the caller opens, then the outcome; a sign-in that offers no model is removed again.
   */
  @Remote({ mode: 'stream' })
  async *signIn(signal: AbortSignal): AsyncIterable<ClaudeSignInStep> {
    const program = await this.ant.locate()
    if (program === undefined) {
      yield { phase: 'failed', reason: 'not-installed' }
      return
    }
    const stop = new AbortController()
    const attempt = this.ant.signIn(program, AbortSignal.any([signal, stop.signal, this.lifetime.signal]))
    try {
      const url = await attempt.url
      if (url === undefined) {
        yield { phase: 'failed', reason: 'not-completed' }
        return
      }
      yield { phase: 'approve', url }
      yield await attempt.completed ? await this.verify(signal) : { phase: 'failed', reason: 'not-completed' }
    } finally {
      stop.abort() // Without a page, or with a caller that left at it, the program would keep waiting.
    }
  }

  private async verify(signal: AbortSignal): Promise<ClaudeSignInStep> {
    const scope = this.scope()
    let reason: ClaudeSignInFailure = 'no-models'
    try {
      const models = await this.catalog.inspect(scope, signal)
      if (models.length > 0) {
        this.catalog.adopt(scope, models)
        return { phase: 'connected' }
      }
    } catch (error) {
      const status = error instanceof LlmError ? error.failure.status : undefined
      // An unreachable list says nothing about the sign-in: the catalog reads it again when a selector asks.
      if (status !== 401 && status !== 403) return { phase: 'connected' }
      reason = 'rejected'
    }
    await this.ant.signOut()
    return { phase: 'failed', reason }
  }

  /**
   * Revoke the sign-in at Anthropic and remove it from this computer.
   * @throws when it could not be removed.
   */
  @Remote('signOut')
  async signOut(): Promise<void> {
    await this.ant.signOut()
  }
}

export default AnthropicConsoleRoute

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Claude route and its Claude Console sign-in; absent in compositions without this plugin. */
    llmAnthropicConsole: AnthropicConsoleRoute
  }
}
