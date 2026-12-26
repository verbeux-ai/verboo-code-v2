/** The key that spends the account's credits: created on the first paid request, sealed at rest and revoked at sign-out. */
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import type { Deployment } from './config.ts'
import { AccountRequestError, VerbooHttp } from './http.ts'
import type { GrantVault } from './vault.ts'

const RECORD = credentialKey('verboo-account', 'credits')
/** Share of the key's lifetime left when a replacement is created. */
const RENEWAL_SHARE = 0.1

const secret = z.string().startsWith('vbk_payg_')
const created = z.object({ data: z.object({ id: z.uuid(), key: secret }) })
/** Without `key`, the record only names a server key that still has to be removed. */
const stored = z.object({
  id: z.uuid(),
  sessionId: z.string(),
  expiresAt: z.number(),
  key: secret.optional(),
})
type StoredKey = z.infer<typeof stored>

/** Login and bearer captured together from the account service. */
export interface CreditsSession {
  sessionId: AccountSessionId
  token: string
}

/** Stable app failure codes and safe diagnostics for requests paid with credits. */
export const creditFailures = {
  balance: { code: 'VERBOO_CREDITS_BALANCE', message: 'Your credits have run out. Add credits to continue.' },
  terms: { code: 'VERBOO_CREDITS_TERMS', message: 'Accept the current Verboo Code terms to use your credits.' },
  keyLimit: { code: 'VERBOO_CREDITS_KEY_LIMIT', message: 'Your account reached its limit of API keys. Remove one in the dashboard to use your credits here.' },
  keyRejected: { code: 'VERBOO_CREDITS_KEY_REJECTED', message: 'Verboo refused the key used for your credits. Try again.' },
  unavailable: { code: 'VERBOO_CREDITS_UNAVAILABLE', message: 'Your credits could not be used right now. Try again in a moment.' },
} as const

function creationFailure(error: AccountRequestError): LlmError {
  const failure = error.status === 402 ? creditFailures.balance
    : error.status === 428 ? creditFailures.terms
      : error.status === 409 ? creditFailures.keyLimit : creditFailures.unavailable
  return new LlmError(failure.message, failure.code, { cause: error, retainUnsentInput: true })
}

/** Owner of one installation's credits key. Every change runs under the credential document's writer lock. */
export class CreditsKey {
  /**
   * @param ctx - credential and account services.
   * @param deployment - account API origin and key lifetime.
   * @param vault - authenticated encryption shared with the account grant.
   * @param http - account client; a key creation is never repeated automatically.
   */
  constructor(
    private readonly ctx: Context,
    private readonly deployment: Pick<Deployment, 'apiOrigin' | 'creditsKeyLifetimeMs'>,
    private readonly vault: GrantVault,
    private readonly http: Pick<VerbooHttp, 'request'>,
  ) {}

  /**
   * Read this login's key, creating it when there is none, it is about to expire or it belongs to another login.
   * @param session - login that pays for the request.
   * @returns the bearer for one paid request.
   * @throws LlmError with a credits failure code when the server refuses a new key, or ABORTED after a login change.
   * @throws AccountRequestError `authentication_invalid` when the account token itself was rejected.
   */
  async resolve(session: CreditsSession): Promise<string> {
    const ready = this.usable(await this.read(await this.ctx.credentials.readRecord(RECORD)), session)
    if (ready !== undefined) return ready
    const outcome: { key?: string } = {}
    await this.ctx.credentials.modifyRecord(RECORD, async (record) => {
      // Sign-out needs the same lock, so the login checked here stays current until the record is written.
      if ((await this.ctx.deepseekAccount.getPlatformSession())?.sessionId !== session.sessionId)
        throw new LlmError('Your Verboo sign-in changed. Try again.', 'ABORTED')
      const current = await this.read(record)
      const usable = this.usable(current, session)
      if (usable !== undefined) {
        outcome.key = usable
        return undefined
      }
      if (current !== undefined) await this.remove(current.id, session.token)
      const next = await this.create(session)
      outcome.key = next.key
      return this.record(next)
    })
    /* v8 ignore next -- the mutation either assigned the key or threw */
    if (outcome.key === undefined) throw new LlmError(creditFailures.unavailable.message, creditFailures.unavailable.code)
    return outcome.key
  }

  /**
   * Stop using a key the gateway refused; a newer key is kept.
   * @param key - bearer sent with the refused request.
   */
  async reject(key: string): Promise<void> {
    await this.replace(current => current.key === key)
  }

  /** Discard the secret of an ended login, keeping the server key's identity for the next login to remove. */
  async forget(): Promise<void> {
    await this.replace(current => current.key !== undefined)
  }

  /**
   * Remove the key from the server while the signed-out login's token is still accepted.
   * @param session - login that was just signed out.
   */
  async revoke(session: CreditsSession): Promise<void> {
    const current = await this.read(await this.ctx.credentials.readRecord(RECORD))
    if (current?.sessionId !== session.sessionId) return
    await this.forget()
    if (await this.remove(current.id, session.token)) await this.ctx.credentials.deleteRecord(RECORD)
  }

  private usable(current: StoredKey | undefined, session: CreditsSession): string | undefined {
    if (current?.sessionId !== session.sessionId) return undefined
    return current.expiresAt - Date.now() > this.deployment.creditsKeyLifetimeMs * RENEWAL_SHARE ? current.key : undefined
  }

  private async replace(matches: (current: StoredKey) => boolean): Promise<void> {
    await this.ctx.credentials.modifyRecord(RECORD, async (record) => {
      const current = await this.read(record)
      if (current === undefined || !matches(current)) return undefined
      const { key: _discarded, ...identity } = current
      return this.record(identity)
    })
  }

  private async create(session: CreditsSession): Promise<StoredKey & { key: string }> {
    const expiresAt = Date.now() + this.deployment.creditsKeyLifetimeMs
    try {
      const { data } = created.parse(await this.http.request(`${this.deployment.apiOrigin}/api/me/api-keys`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Verboo Code app', access: 'prepaid', expiresAt: new Date(expiresAt).toISOString() }),
      }))
      return { id: data.id, key: data.key, sessionId: session.sessionId, expiresAt }
    } catch (error) {
      const safe = error instanceof AccountRequestError ? error : new AccountRequestError('contract_error')
      if (safe.code === 'authentication_invalid') throw safe
      throw creationFailure(safe)
    }
  }

  /** Best effort: a key that could not be removed stops working at its own expiry. */
  private async remove(id: string, token: string): Promise<boolean> {
    try {
      await this.http.request(`${this.deployment.apiOrigin}/api/me/api-keys/${id}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${token}` },
      })
      return true
    } catch (error) {
      // Already revoked, already gone, or created by another account: nothing is left for this login to remove.
      if (error instanceof AccountRequestError && [403, 404, 409].includes(error.status ?? 0)) return true
      console.error('[verboo-account] credits_key_revocation_unconfirmed')
      return false
    }
  }

  private async record(value: StoredKey): Promise<CredentialRecord> {
    return { kind: 'grant', payload: await this.vault.seal(value) }
  }

  private async read(record: CredentialRecord | undefined): Promise<StoredKey | undefined> {
    if (record?.kind !== 'grant' || !this.vault.owns(record.payload)) return undefined
    return stored.parse(await this.vault.open(record.payload))
  }
}
