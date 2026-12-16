/** Remote contract shared by the account providers. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  AccountClientMetadata,
  AccountDetails,
  AccountNotification,
  AccountNotificationBatch,
  AccountNotificationEvent,
  AccountNotificationId,
  AccountUpdate,
  AccountView,
  SignInAttemptId,
} from './types.ts'

export abstract class AccountRemoteService extends TypertRemoteService {
  protected constructor(ctx: Context) {
    super(ctx, 'deepseekAccount', { namespace: 'account' })
  }

  abstract getState(): Promise<AccountView>

  /**
   * Read stored-account presence and the latest login attempt.
   * @returns a snapshot without credentials or PKCE secrets.
   */
  @Remote('getState')
  remoteGetState(): Promise<AccountView> {
    return this.getState()
  }

  abstract getProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null>

  /**
   * Query Platform profile independently of wallet balances.
   * A ready result whose stable profile ID first becomes available or changes notifies identity-enabled watch
   * consumers, so they re-read getPlatformSession; repeated IDs stay silent.
   * @param client - identity of the requesting UI for this call.
   * @returns profile outcome, or null if signed out or the grant changed during the query.
   */
  @Remote('getProfile')
  remoteGetProfile(client: AccountClientMetadata): Promise<AccountDetails['profile'] | null> {
    return this.getProfile(client)
  }

  abstract getBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null>

  /**
   * Query Platform recharge and bonus wallet balances independently of profile data.
   * @param client - identity of the requesting UI for this call.
   * @returns balance outcome, or null if signed out or the grant changed during the query.
   */
  @Remote('getBalance')
  remoteGetBalance(client: AccountClientMetadata): Promise<AccountDetails['balance'] | null> {
    return this.getBalance(client)
  }

  abstract getNotifications(client: AccountClientMetadata): Promise<AccountNotificationBatch | null>

  /**
   * Query unconsumed account notifications in server order without reading profile data.
   * @param client - identity of the requesting UI for this call; its language selects the server-authored message.
   * @returns notifications with their next query delay, or null if signed out or the grant changed during the query.
   */
  @Remote('getNotifications')
  remoteGetNotifications(client: AccountClientMetadata): Promise<AccountNotificationBatch | null> {
    return this.getNotifications(client)
  }

  abstract getNotificationContent(id: AccountNotificationId, client: AccountClientMetadata): Promise<AccountNotification | null>

  /**
   * Query localized content of a notification, including one already consumed.
   * @param id - notification whose content is requested.
   * @param client - identity of the requesting UI; its language selects the localized content.
   * @returns content without changing consumption, or null if signed out or the grant changed.
   */
  @Remote('getNotificationContent')
  remoteGetNotificationContent(id: AccountNotificationId, client: AccountClientMetadata): Promise<AccountNotification | null> {
    return this.getNotificationContent(id, client)
  }

  abstract reportNotificationEvent(
    id: AccountNotificationId, event: AccountNotificationEvent, client: AccountClientMetadata,
  ): Promise<boolean>

  /**
   * Report a notification interaction; the backend decides consumption.
   * @param id - notification the user interacted with.
   * @param event - displayed frame, non-dismiss action click, or explicit dismissal.
   * @param client - identity of the requesting UI for this call.
   * @returns true once the server accepts the event; false if signed out or credentials changed during the call.
   */
  @Remote('reportNotificationEvent')
  remoteReportNotificationEvent(
    id: AccountNotificationId, event: AccountNotificationEvent, client: AccountClientMetadata,
  ): Promise<boolean> {
    return this.reportNotificationEvent(id, event, client)
  }

  abstract startSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView>

  /**
   * Join an active attempt or start browser authorization.
   * @param client - identity of the requesting UI; a new attempt captures it, and joining retains the original attempt's identity.
   * @param callbackOrigin - browser-accessible loopback HTTP origin, including any SSH local port.
   * @param loginSource - initiating UI, used to return from a failed exchange.
   * @returns the initial snapshot without waiting for browser approval.
   */
  @Remote('startSignIn')
  remoteStartSignIn(client: AccountClientMetadata, callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView> {
    return this.startSignIn(client, callbackOrigin, loginSource)
  }

  abstract cancelSignIn(attemptId: SignInAttemptId): Promise<AccountView>

  /**
   * Cancel only the named attempt; committing attempts settle before returning.
   * @param attemptId - attempt identity from this Host.
   * @returns state after cancellation or an already-started commit.
   */
  @Remote('cancelSignIn')
  remoteCancelSignIn(attemptId: SignInAttemptId): Promise<AccountView> {
    return this.cancelSignIn(attemptId)
  }

  abstract signOut(client: AccountClientMetadata): Promise<AccountView>

  /**
   * Remove the local grant while retaining API keys; the provider revokes it in the background.
   * @param client - identity of the requesting UI, captured for the background revocation retries.
   * @returns the signed-out state after local removal; remote failures never restore the grant.
   */
  @Remote('signOut')
  remoteSignOut(client: AccountClientMetadata): Promise<AccountView> {
    return this.signOut(client)
  }

  abstract hasRunningAccountTasks(): boolean

  /**
   * Inspect running work before sign-out.
   * @returns whether a registered report says a running task uses the account; false without reports.
   */
  @Remote('hasRunningAccountTasks')
  remoteHasRunningAccountTasks(): boolean {
    return this.hasRunningAccountTasks()
  }

  abstract watchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'>

  /**
   * Subscribe to live credential expiry without replay.
   * @param signal - subscription lifetime; provider disposal also ends it.
   * @returns expiry notifications emitted during the subscription.
   */
  @Remote({ name: 'watchExpiry', mode: 'stream' })
  remoteWatchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'> {
    return this.watchExpiry(signal)
  }

  abstract watchState(signal: AbortSignal): AsyncIterable<AccountUpdate>

  /**
   * Stream account state without the Host-only identity subscription option.
   * @param signal - subscription lifetime.
   * @returns initial state, login progress, and credential-change updates.
   */
  @Remote({ name: 'watch', mode: 'stream' })
  remoteWatchState(signal: AbortSignal): AsyncIterable<AccountUpdate> {
    return this.watchState(signal)
  }
}
