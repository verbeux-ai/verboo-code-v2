/** Account of an engine running on the customer's own server, where nobody signs in. */
import { release } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountBonusBatch, AccountDetails, AccountView, PlatformSession } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountCredentialRevision, AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { Config, deploymentOf, routesToRouter } from './config.ts'
import type { Deployment } from './config.ts'

/** Sent where a token is expected; the inference proxy beside the engine replaces it. */
const PLACEHOLDER = 'machine'

/**
 * A permanent session without a credential. The proxy that receives the model
 * requests is outside the engine's reach and is the only holder of the real one.
 */
export class MachineAccount extends DeepSeekAccount {
  static Config = Config
  private readonly deployment: Deployment

  /**
   * @param ctx - owning context.
   * @param config - deployment whose router is the inference proxy.
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx)
    this.deployment = deploymentOf(config)
  }

  private view(): AccountView {
    return {
      credentialRevision: brandString<AccountCredentialRevision>(PLACEHOLDER),
      status: 'credential-stored',
      links: {
        usageUrl: `${this.deployment.apiOrigin}/pt/dashboard`,
        topUpUrl: `${this.deployment.apiOrigin}/pt/plans`,
      },
      attempt: null,
    }
  }

  override getState(): Promise<AccountView> { return Promise.resolve(this.view()) }

  override getProfile(): Promise<AccountDetails['profile']> {
    return Promise.resolve({ status: 'ready', value: { id: null, name: null, contact: null } })
  }

  override getBalance(): Promise<AccountDetails['balance']> { return Promise.resolve({ status: 'failed' }) }

  override getUnnotifiedBonuses(): Promise<AccountBonusBatch | null> { return Promise.resolve(null) }

  override ackBonusNotified(): Promise<boolean> { return Promise.resolve(false) }

  override startSignIn(): Promise<AccountView> { return this.getState() }

  override cancelSignIn(): Promise<AccountView> { return this.getState() }

  override signOut(): Promise<AccountView> { return this.getState() }

  override resolveToken(url: string): Promise<string | undefined> {
    return Promise.resolve(routesToRouter(this.deployment, url) ? PLACEHOLDER : undefined)
  }

  /**
   * A refusal concerns the proxy's credential, which it renews by itself.
   * @returns after nothing changed: this session has no login to remove.
   */
  override rejectToken(): Promise<void> { return Promise.resolve() }

  override getPlatformSession(): Promise<PlatformSession> {
    return Promise.resolve({
      origin: this.deployment.apiOrigin,
      token: PLACEHOLDER,
      userId: null,
      sessionId: brandString<AccountSessionId>(PLACEHOLDER),
    })
  }

  override getDeviceIdentity(): Promise<{ osVersion: string }> { return Promise.resolve({ osVersion: release() }) }

  override async *watch(signal: AbortSignal): AsyncIterable<AccountView> {
    if (signal.aborted) return
    yield this.view()
    await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  }
}
