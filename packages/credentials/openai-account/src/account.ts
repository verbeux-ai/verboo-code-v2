/**
 * The [OI] account: the browser login, the token rotation behind it, and the
 * plan facts the login already carries.
 *
 * The ID token is a JWT whose payload names the ChatGPT plan and the end of its
 * paid window, so a successful login reports the subscription without a second
 * request. The access token is renewed through the refresh grant, which rotates
 * the refresh token. The grant file serializes refreshes across Hosts and is
 * replaced atomically before any caller receives the new access token.
 *
 * No token, and no provider response body, ever reaches a log or an error
 * message. Every failure becomes a fixed code from `types.ts`.
 *
 * @module @deepseek-ai/dsh-openai-account/account
 */

import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { AccountHttp, AccountRequestError, type JsonResponse } from './http.ts'
import { Config, deploymentOf, type Deployment } from './config.ts'
import type { LentOpenAiAccess, OpenAiAccountStatus } from './types.ts'
import { GrantVault } from './vault.ts'

/** Cordis service key the route and the Client both address. */
export const SERVICE_KEY = 'openaiAccount'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The [OI] account service; absent when this plugin is not composed. */
    openaiAccount: OpenAiAccount
  }
}

/** Authorization parameters that make the issued grant Codex-compatible. */
const EXTRA_AUTHORIZE_PARAMS: Readonly<Record<string, string>> = {
  id_token_add_organizations: 'true',
  codex_cli_simplified_flow: 'true',
  originator: 'codex_cli_rs',
}

/** Claims namespace the ChatGPT plan facts live under. */
export const AUTH_CLAIMS = 'https://api.openai.com/auth'

/** Token endpoint codes that prove the current refresh grant cannot be used again. */
const REJECTED_REFRESH_CODES = new Set([
  'invalid_grant', 'refresh_token_expired', 'refresh_token_reused', 'refresh_token_invalidated',
])

/** One stored grant: the tokens and the plan facts read out of the ID token. */
interface StoredGrant {
  readonly accessToken: string
  readonly refreshToken: string
  /** Epoch milliseconds at which the access token stops being accepted. */
  readonly expiresAt: number
  readonly accountId?: string
  readonly planType?: string
  readonly activeUntil?: string
}

/** The plan facts an ID token names. */
interface IdTokenClaims {
  readonly accountId?: string
  readonly planType?: string
  readonly activeUntil?: string
  readonly expiresAt?: number
  readonly issuedAt?: number
}

/**
 * Read a string field from an unknown record without asserting a shape.
 * @param record - record to read.
 * @param key - field name.
 * @returns the value, or undefined when it is absent, empty or not a string.
 */
export function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * Narrow an unknown value to a record so fields can be read from it.
 * @param value - value to narrow.
 * @returns the record, or undefined for anything else.
 */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** Require a definitive grant error before clearing the stored session. */
function refreshRejected(response: JsonResponse): boolean {
  if (response.status !== 400 && response.status !== 401) return false
  const error = asRecord(response.body)?.error
  const code = typeof error === 'string' ? error : asRecord(error)?.code
  return typeof code === 'string' && REJECTED_REFRESH_CODES.has(code.toLowerCase())
}

/**
 * Read the expiration and any plan facts carried by a JWT.
 *
 * The payload is the middle segment of the JWT and is base64url encoded. A token
 * this build cannot decode reports no facts rather than failing the login: the
 * plan is display data, while the tokens are what the route needs.
 * @param token - the JWT the token endpoint returned.
 * @returns the claims the payload supplies, or an empty record when it cannot be read.
 */
export function claimsOf(token: string): IdTokenClaims {
  const segments = token.split('.')
  if (segments.length < 2 || segments[1] === undefined) return {}
  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'))
  } catch {
    // A payload this build cannot decode carries no plan facts; the tokens are
    // still usable, so the login does not fail over display data.
    return {}
  }
  const root = asRecord(payload)
  if (root === undefined) return {}
  const auth = asRecord(root[AUTH_CLAIMS])
  const instant = (value: unknown) => typeof value === 'number' && Number.isFinite(value * 1000) ? value * 1000 : undefined
  const expiresAt = instant(root.exp)
  const issuedAt = instant(root.iat)
  const accountId = auth === undefined ? undefined : stringField(auth, 'chatgpt_account_id')
  const planType = auth === undefined ? undefined : stringField(auth, 'chatgpt_plan_type')
  const activeUntil = auth === undefined ? undefined : stringField(auth, 'chatgpt_subscription_active_until')
  return {
    ...accountId === undefined ? {} : { accountId },
    ...planType === undefined ? {} : { planType },
    ...activeUntil === undefined ? {} : { activeUntil },
    ...expiresAt === undefined ? {} : { expiresAt },
    ...issuedAt === undefined ? {} : { issuedAt },
  }
}

/** The PKCE verifier and the challenge derived from it. */
interface Pkce {
  readonly verifier: string
  readonly challenge: string
}

/**
 * Build one PKCE pair for an authorization request.
 * @returns the verifier to keep and the S256 challenge to send.
 */
export function pkcePair(): Pkce {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

/**
 * The [OI] account service: login, token renewal, and the status the Client reads.
 *
 * A stored grant is the only claim this service makes about being signed in; it
 * never asserts that the provider currently accepts the token.
 */
export class OpenAiAccount extends Service {
  static inject = ['credentials']
  static Config = Config
  private readonly deployment: Deployment
  private readonly http: AccountHttp
  private readonly vault: GrantVault
  private cachedGrant: { raw: string; grant: StoredGrant } | undefined
  private renewal: Promise<StoredGrant | undefined> | undefined
  private readonly grantFile: string
  /** Whether the OS credential store is expected to answer. */
  private readonly vaultUsable: boolean

  /**
   * @param ctx - owning Cordis context.
   * @param config - deployment configuration.
   * @param vault - optional credential-store fixture.
   */
  constructor(ctx: Context, config: Config = {}, vault?: GrantVault) {
    super(ctx, SERVICE_KEY)
    this.deployment = deploymentOf(config)
    this.http = new AccountHttp(this.deployment.requestTimeoutMs)
    const home = launchEnvironmentOf(ctx).get('DSH_HOME')?.value ?? join(homedir(), '.verboo-code')
    this.grantFile = join(home, 'openai-account.grant.json')
    this.vault = vault ?? new GrantVault(this.deployment.tokenUrl, home)
    // A Host without the OS credential store is a supported deployment: the
    // route stays signed out rather than failing the whole boot.
    this.vaultUsable = vault !== undefined || process.env.DSH_DISABLE_OS_KEYRING !== '1'
  }

  /** Serialize token exchanges and grant removal for this installation. */
  private async withGrantLock<T>(mutate: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await mkdir(dirname(this.grantFile), { recursive: true, mode: 0o700 })
    return withFileLock(this.grantFile, mutate, {
      waitMs: Math.max(30_000, this.deployment.requestTimeoutMs * 2),
      ...signal === undefined ? {} : { signal },
    })
  }

  /** Replace the sealed envelope while holding the grant file lock. */
  private async writeGrant(grant: StoredGrant): Promise<void> {
    try {
      await this.vault.prepare()
      const sealed = await this.vault.seal(grant)
      const raw = `${JSON.stringify(sealed)}\n`
      await writeFileAtomic(this.grantFile, raw, { mode: 0o600, dirMode: 0o700 })
      this.cachedGrant = { raw, grant }
    } catch (cause) {
      throw new AccountRequestError('credential_store_unavailable', { cause })
    }
  }

  /** Read the stored envelope, treating an absent or unreadable record as no session. */
  private async readGrant(): Promise<StoredGrant | undefined> {
    let raw: string
    try {
      raw = await readFile(this.grantFile, 'utf8')
    } catch {
      // No stored session is the ordinary first-run state, not a failure.
      return undefined
    }
    if (this.cachedGrant?.raw === raw) return this.cachedGrant.grant
    try {
      const grant = await this.vault.open(JSON.parse(raw)) as StoredGrant
      this.cachedGrant = { raw, grant }
      return grant
    } catch {
      // A record sealed for a different issuer belongs to that deployment, not
      // to this one. Reporting no session is right; deleting would destroy a
      // grant this configuration has no authority over.
      return undefined
    }
  }

  /**
   * Start one browser login and return the URL the system browser opens.
   * @param redirectUri - loopback callback the Host serves.
   * @param signal - caller's cancellation signal.
   * @returns the authorization URL and the verifier the callback must present.
   */
  begin(redirectUri: string, signal: AbortSignal): { url: string; verifier: string; state: string } {
    const pkce = pkcePair()
    const url = new URL(this.deployment.authorizeUrl)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', this.deployment.clientId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('scope', this.deployment.scopes.join(' '))
    url.searchParams.set('code_challenge', pkce.challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    const state = randomBytes(16).toString('base64url')
    url.searchParams.set('state', state)
    for (const [key, value] of Object.entries(EXTRA_AUTHORIZE_PARAMS)) url.searchParams.set(key, value)
    void signal
    return { url: url.href, verifier: pkce.verifier, state }
  }

  /**
   * Exchange one code the callback received, after proving the attempt's state.
   *
   * The provider echoes the state it was given; a response carrying any other
   * value did not come from this attempt, which is what stops a page from
   * handing over a code it obtained elsewhere.
   * @param expected - state the authorization request carried.
   * @param received - state the callback received, or null when it carried none.
   * @returns true only for a matching, non-empty state.
   */
  static stateMatches(expected: string, received: string | null): boolean {
    if (received === null) return false
    const a = Buffer.from(expected)
    const b = Buffer.from(received)
    // A length difference alone would leak nothing, but comparing fixed-size
    // buffers keeps the comparison constant time for equal lengths.
    return a.length === b.length && timingSafeEqual(a, b)
  }

  /**
   * Exchange one authorization code for a grant and persist it.
   * @param code - authorization code the callback received.
   * @param verifier - PKCE verifier kept from {@link begin}.
   * @param redirectUri - the exact redirect the authorization request used.
   * @param signal - caller's cancellation signal.
   * @returns the status the new grant reports.
   * @throws AccountRequestError when the exchange fails.
   */
  async complete(code: string, verifier: string, redirectUri: string, signal: AbortSignal): Promise<OpenAiAccountStatus> {
    const grant = await this.withGrantLock(async () => {
      const response = await this.http.json(this.deployment.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: this.deployment.clientId,
          code_verifier: verifier,
        }),
      }, { signal })
      return this.persist(response)
    }, signal)
    return this.statusOf(grant)
  }

  /**
   * Report the stored session's plan facts.
   * @returns the status; presence means a grant is stored, not that it is still accepted.
   */
  async status(): Promise<OpenAiAccountStatus> {
    if (!this.vaultUsable) return { signedIn: false }
    return this.statusOf(await this.readGrant())
  }

  /**
   * Produce a token the route may send, renewing an expired one.
   * @param signal - optional cancellation of the consumer. A started renewal owns its deadline and commit.
   * @returns the access token, or `undefined` when renewal cannot supply one or no grant is stored.
   * @throws AccountRequestError when the caller cancels.
   */
  async accessToken(signal?: AbortSignal): Promise<string | undefined> {
    if (!this.vaultUsable) return undefined
    if (signal?.aborted) throw new AccountRequestError('request_cancelled')
    const grant = await this.current(one => this.needsRenewal(one))
    if (signal?.aborted) throw new AccountRequestError('request_cancelled')
    return grant?.accessToken
  }

  /**
   * Copy the stored access for another machine of the user. It is not renewed here.
   * @returns the access, null when nobody is signed in, or undefined when that cannot be told or the access is about to end.
   */
  async lend(): Promise<LentOpenAiAccess | null | undefined> {
    if (!this.vaultUsable) return undefined
    const grant = await this.readGrant()
    if (grant === undefined) {
      return access(this.grantFile).then(() => undefined, (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined)
    }
    if (grant.accountId === undefined || this.needsRenewal(grant)) return undefined
    return {
      accessToken: grant.accessToken, accountId: grant.accountId, expiresAt: this.endOf(grant),
      ...grant.planType === undefined ? {} : { planType: grant.planType },
    }
  }

  /** Renew the stored access once more than half of its life is over, so that a copy of it lasts. The previous one still works. */
  async renewEarly(): Promise<void> {
    if (!this.vaultUsable) return
    await this.current((grant) => {
      const { issuedAt = Infinity, expiresAt = Infinity } = claimsOf(grant.accessToken)
      return this.needsRenewal(grant) || Date.now() - issuedAt > (expiresAt - issuedAt) / 2
    })
  }

  /** Read the stored grant, renewed when it is due. Undefined when there is none or it could not be renewed. */
  private async current(due: (grant: StoredGrant) => boolean): Promise<StoredGrant | undefined> {
    const grant = await this.readGrant()
    if (grant === undefined || !due(grant)) return grant
    this.renewal ??= this.withGrantLock(async () => {
      const current = await this.readGrant()
      if (current === undefined || !due(current)) return current
      return this.renew(current)
    }).finally(() => { this.renewal = undefined })
    return this.renewal
  }

  /** Remove the stored grant and tell the tree no session remains. */
  async signOut(): Promise<void> {
    await this.withGrantLock(() => this.removeGrant())
    this.ctx.emit('openai-account/signed-out')
  }

  /** Remove the grant while holding its file lock. */
  private async removeGrant(): Promise<void> {
    await rm(this.grantFile, { force: true })
    this.cachedGrant = undefined
  }

  /** Check the access token deadline against the provider refresh leeway. */
  private needsRenewal(grant: StoredGrant): boolean {
    return this.endOf(grant) - this.deployment.refreshLeewayMs <= Date.now()
  }

  private endOf(grant: StoredGrant): number {
    return Math.min(grant.expiresAt, claimsOf(grant.accessToken).expiresAt ?? Infinity)
  }

  /** The status one grant reports; absent fields stay absent rather than defaulted. */
  private statusOf(grant: StoredGrant | undefined): OpenAiAccountStatus {
    if (grant === undefined) return { signedIn: false }
    return {
      signedIn: true,
      ...grant.planType === undefined ? {} : { planType: grant.planType },
      ...grant.accountId === undefined ? {} : { accountId: grant.accountId },
      ...grant.activeUntil === undefined ? {} : { activeUntil: grant.activeUntil },
    }
  }

  /** Validate one token response and persist it before it is used. */
  private async persist({ status, body }: JsonResponse, previous?: StoredGrant): Promise<StoredGrant> {
    if (status === 400 || status === 401) throw new AccountRequestError('session_expired')
    if (status >= 400) throw new AccountRequestError('invalid_response')
    const record = asRecord(body)
    if (record === undefined) throw new AccountRequestError('invalid_response')
    const accessToken = stringField(record, 'access_token')
    const refreshToken = record.refresh_token === undefined ? previous?.refreshToken : stringField(record, 'refresh_token')
    const idToken = stringField(record, 'id_token')
    const claims = idToken === undefined ? previous : claimsOf(idToken)
    if (accessToken === undefined || refreshToken === undefined || claims === undefined)
      throw new AccountRequestError('invalid_response')
    const now = Date.now()
    const lifetime = record.expires_in
    const deadline = typeof lifetime === 'number' && lifetime >= 0
      ? now + lifetime * 1000
      : NaN
    const grant: StoredGrant = {
      accessToken,
      refreshToken,
      expiresAt: Number.isFinite(deadline) ? deadline : claimsOf(accessToken).expiresAt ?? now + 3_600_000,
      ...claims.accountId === undefined ? {} : { accountId: claims.accountId },
      ...claims.planType === undefined ? {} : { planType: claims.planType },
      ...claims.activeUntil === undefined ? {} : { activeUntil: claims.activeUntil },
    }
    await this.writeGrant(grant)
    this.ctx.emit('openai-account/stored')
    return grant
  }

  /**
   * Renew one grant through the refresh token.
   *
   * A rejected refresh clears the stored session, because the stored grant can
   * no longer produce a token; the tree is told once so the Client can ask for a
   * new sign-in instead of retrying a dead grant.
   */
  private async renew(grant: StoredGrant): Promise<StoredGrant | undefined> {
    let response
    try {
      response = await this.http.json(this.deployment.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: grant.refreshToken,
          client_id: this.deployment.clientId,
        }),
      }, {})
    } catch (_error) {
      // An interrupted exchange does not prove the provider rejected the grant.
      return undefined
    }
    if (refreshRejected(response)) {
      await this.removeGrant()
      this.ctx.emit('openai-account/signed-out')
      this.ctx.emit('openai-account/sign-in-required')
      return undefined
    }
    try {
      return await this.persist(response, grant)
    } catch (_error) {
      // An uncommitted replacement cannot supply a token to the caller.
      return undefined
    }
  }
}

export default OpenAiAccount
