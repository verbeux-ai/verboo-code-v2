/**
 * The account's Remote surface: the two calls a sign-in dialog needs, and the
 * status it reads.
 *
 * The browser hop is the one part the Client cannot perform, so the Host builds
 * the authorization URL and accepts the code the provider redirects with. The
 * dialog opens the URL through the product's external link service, which
 * already decides between the system browser and a granted popup.
 *
 * @module @deepseek-ai/dsh-openai-account/remote
 */

import { Remote } from '@deepseek-ai/dsh-typert-protocol'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { ServerResponse } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { OpenAiAccountStatus, SignInStart } from './types.ts'
import { OpenAiAccount } from './account.ts'

/**
 * One in-flight sign-in: the PKCE verifier and the redirect the request used.
 *
 * The handle is what the dialog returns, so the completion call cannot be
 * answered with a verifier the Host never issued.
 */
interface PendingSignIn {
  readonly verifier: string
  readonly redirectUri: string
  /** State the authorization request carried, which the callback must echo. */
  readonly state: string
  /** Epoch milliseconds after which the attempt is abandoned. */
  readonly expiresAt: number
  /** The browser code, or undefined if the attempt is abandoned. */
  readonly settled: Promise<string | undefined>
  readonly settle: (code: string | undefined) => void
  received: boolean
}

/** Path the provider redirects to; the Host's own webserver answers it. */
const CALLBACK_PATH = '/auth/callback'

/**
 * The sign-in surface the account dialog addresses.
 *
 * It never reports a token: the dialog learns whether a session exists, not what
 * it contains.
 */
export class OpenAiAccountLogin extends TypertRemoteService {
  static inject = ['openaiAccount', 'webServer']
  private readonly pending = new Map<string, PendingSignIn>()
  /** Deadline one abandoned attempt keeps its verifier, in milliseconds. */
  private readonly attemptTimeoutMs = 300_000

  /**
   * @param ctx - owning Cordis context, which already holds the account service.
   */
  constructor(ctx: Context) {
    super(ctx, 'openaiAccountLogin')
    // One callback route serves every attempt: the state decides which one a
    // response belongs to, so the path stays fixed.
    ctx.effect(() => {
      const unregister = ctx.on('webserver/request', async (req, res, next) => {
        const local = new URL(ctx.webServer.getOrigin())
        const host = req.headers.host?.toLowerCase()
        const url = URL.parse(req.url ?? '/', `${local.protocol}//${host ?? ''}/`)
        if (req.method !== 'GET' || url?.pathname !== CALLBACK_PATH || url.host !== host) {
          await next()
          return
        }
        const state = url.searchParams.get('state') ?? ''
        const attempt = this.findByState(state)?.[1]
        const redirect = attempt === undefined ? null : URL.parse(attempt.redirectUri)
        const target = redirect ?? local
        if (target.origin !== url.origin || (redirect !== null && redirect.pathname !== url.pathname)) {
          await next()
          return
        }
        if (url.searchParams.getAll('state').length > 1 || url.searchParams.getAll('code').length > 1) {
          res.writeHead(400, { 'cache-control': 'no-store' }).end()
          return
        }
        this.answerCallback(url, res)
      })
      return () => {
        unregister()
        for (const handle of this.pending.keys()) this.discard(handle)
      }
    }, 'OpenAI account: sign-in callback')
  }

  private discard(handle: string): void {
    const attempt = this.pending.get(handle)
    this.pending.delete(handle)
    attempt?.settle(undefined)
  }

  private findByState(state: string): [string, PendingSignIn] | undefined {
    const now = Date.now()
    for (const entry of this.pending) {
      const attempt = entry[1]
      if (attempt.expiresAt > now && OpenAiAccount.stateMatches(attempt.state, state)) return entry
    }
    return undefined
  }

  /** Reply to one browser callback, then let the waiting attempt finish. */
  private answerCallback(url: URL, res: ServerResponse): void {
    const state = url.searchParams.get('state') ?? ''
    const code = url.searchParams.get('code')
    const denied = url.searchParams.has('error') || url.searchParams.has('error_description')
    if (denied) {
      const attempt = this.findByState(state)
      if (attempt !== undefined) this.discard(attempt[0])
    }
    const accepted = !denied && code !== null && this.acceptCallback(state, code)
    res.writeHead(accepted ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(accepted
      ? '<!doctype html><meta charset="utf-8"><title>Signed in</title><body style="font-family:system-ui;padding:48px"><h2>Signed in</h2><p>You can close this tab and return to Verboo Code.</p></body>'
      : `<!doctype html><meta charset="utf-8"><title>Sign-in failed</title><body style="font-family:system-ui;padding:48px"><h2>Sign-in failed</h2><p>${denied ? 'The authorization provider declined the sign-in. Return to Verboo Code and try again.' : 'This response did not belong to a sign-in this app started.'}</p></body>`)
  }

  /**
   * The account service this surface drives.
   *
   * Read through `ctx.get` on every call rather than captured once, so a
   * reloaded account plugin is the one that answers.
   */
  private get account(): OpenAiAccount {
    const service = this.ctx.get('openaiAccount')
    // The surface is mounted beside the account it drives; a missing service
    // means the composition is wrong, which must fail rather than go quiet.
    if (service === undefined) throw new Error('[OI] account: the account service is not mounted')
    return service
  }

  /**
   * Build the authorization URL for one sign-in attempt.
   * @param redirectUri - loopback callback the browser returns to.
   * @param signal - caller's cancellation signal.
   * @returns the URL to open and the handle the completion call presents.
   */
  @Remote('beginLogin')
  beginLogin(redirectUri: string, signal: AbortSignal): SignInStart {
    // Abandoned attempts would otherwise hold their verifier for the life of the
    // process; pruning here keeps the map bounded by attempts in progress.
    const now = Date.now()
    for (const [handle, attempt] of this.pending) {
      if (attempt.expiresAt <= now) this.discard(handle)
    }
    const handle = randomHandle()
    const started = this.account.begin(redirectUri, signal)
    const settled = Promise.withResolvers<string | undefined>()
    this.pending.set(handle, {
      verifier: started.verifier,
      redirectUri,
      state: started.state,
      expiresAt: now + this.attemptTimeoutMs,
      settled: settled.promise,
      settle: settled.resolve,
      received: false,
    })
    return { url: started.url, handle }
  }

  /**
   * Accept one code the browser delivered to the callback.
   *
   * The state is what proves the response belongs to an attempt this Host
   * started: a code arriving with any other value is refused rather than
   * exchanged.
   * @param state - state echoed by the provider.
   * @param code - authorization code the callback carried.
   * @returns true when an in-flight attempt accepted the code.
   */
  acceptCallback(state: string, code: string): boolean {
    const attempt = this.findByState(state)?.[1]
    if (attempt === undefined || attempt.received) return false
    attempt.received = true
    attempt.settle(code)
    return true
  }

  /**
   * Wait for the browser to reach the callback, then exchange its code.
   *
   * The listener is the Host's own webserver, so the reader never copies a code
   * between windows: the page the provider redirects to answers here.
   * @param handle - handle returned by {@link beginLogin}.
   * @param signal - caller's cancellation signal.
   * @returns the status of the session the exchange stored.
   * @throws when the handle is unknown, the attempt expires, or the exchange fails.
   */
  @Remote('awaitLogin')
  async awaitLogin(handle: string, signal: AbortSignal): Promise<OpenAiAccountStatus> {
    const now = Date.now()
    const pending = this.pending.get(handle)
    if (pending === undefined || pending.expiresAt <= now)
      throw new Error('[OI] account: unknown or expired sign-in attempt')
    const timer = new AbortController()
    const waiting = AbortSignal.any([signal, timer.signal])
    let code: string | undefined
    try {
      code = await Promise.race([
        pending.settled,
        wait(pending.expiresAt - now, undefined, { signal: waiting }),
      ])
    } finally {
      timer.abort()
    }
    if (code === undefined) {
      this.discard(handle)
      throw new Error('[OI] account: the sign-in attempt ended before authorization')
    }
    return this.completeLogin(handle, code, signal)
  }

  /**
   * Exchange the code the provider redirected with.
   * @param handle - handle returned by {@link beginLogin}.
   * @param code - authorization code from the callback.
   * @param signal - caller's cancellation signal.
   * @returns the status of the session the exchange stored.
   * @throws when the handle is unknown or the exchange fails.
   */
  @Remote('completeLogin')
  async completeLogin(handle: string, code: string, signal: AbortSignal): Promise<OpenAiAccountStatus> {
    signal.throwIfAborted()
    const pending = this.pending.get(handle)
    // A handle this service did not issue cannot carry a verifier it never
    // created, so an unknown one is refused rather than retried.
    if (pending === undefined || pending.expiresAt <= Date.now())
      throw new Error('[OI] account: unknown or expired sign-in attempt')
    this.discard(handle)
    return this.account.complete(code, pending.verifier, pending.redirectUri, signal)
  }

  /**
   * Report the stored session's plan facts.
   * @returns the status; presence means a grant is stored, not that it is accepted.
   */
  @Remote('status')
  async status(): Promise<OpenAiAccountStatus> {
    return this.account.status()
  }

  /** Remove the stored session. */
  @Remote('signOut')
  async signOut(): Promise<void> {
    await this.account.signOut()
  }
}

/**
 * Build an opaque handle for one sign-in attempt.
 * @returns a random identifier that carries no account fact.
 */
function randomHandle(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString('base64url')
}

export default OpenAiAccountLogin
