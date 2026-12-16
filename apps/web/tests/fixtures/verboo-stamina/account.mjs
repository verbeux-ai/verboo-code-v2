/** Test-only account provider with synthetic grants scoped to the loopback fixture. */
import { AccountRemoteService } from '../../../../../packages/account/deepseek-account/lib/index.js'

export default class FixtureAccount extends AccountRemoteService {
  constructor(ctx, config) {
    super(ctx)
    this.config = config
    this.account = config.accountId
    this.watchers = new Set()
  }

  async getState() {
    return {
      status: 'credential-stored', credentialRevision: `stamina-fixture:${this.account}`,
      attempt: null, links: { usageUrl: `${this.config.apiOrigin}/dashboard`, topUpUrl: `${this.config.apiOrigin}/plans` },
    }
  }

  async getProfile() { return { status: 'ready', value: { id: this.account, name: 'Stamina fixture', contact: null } } }
  async getBalance() { return null }
  async getNotifications() { return null }
  async getNotificationContent() { return null }
  async reportNotificationEvent() { return false }
  async startSignIn() { return this.getState() }
  async cancelSignIn() { return this.getState() }
  async signOut() { throw new Error('This fixture does not sign out') }
  async resolveToken() { return `stamina-fixture:${this.account}` }
  async rejectToken() {}
  async getDeviceIdentity() { return { osVersion: 'fixture' } }
  hasRunningAccountTasks() { return false }
  async *watchExpiry() {}
  async getPlatformSession() {
    return {
      origin: this.config.apiOrigin, token: `stamina-fixture:${this.account}`,
      userId: this.account, sessionId: `stamina-login:${this.account}`,
    }
  }

  setFixtureAccount(id) {
    this.account = id
    for (const changed of this.watchers) changed()
  }

  watchState(signal) {
    return this.watch(signal)
  }

  async *watch(signal) {
    let dirty = true
    let wake
    let type = 'snapshot'
    const changed = () => { dirty = true; wake?.() }
    this.watchers.add(changed)
    signal.addEventListener('abort', changed, { once: true })
    try {
      while (!signal.aborted) {
        if (!dirty) await new Promise(resolve => { wake = resolve })
        wake = undefined
        if (signal.aborted) return
        dirty = false
        yield { type, state: await this.getState() }
        type = 'credentials-changed'
      }
    } finally {
      this.watchers.delete(changed)
      signal.removeEventListener('abort', changed)
    }
  }
}
