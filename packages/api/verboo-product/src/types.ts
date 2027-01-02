/** Safe product projections. OAuth grants and Composio credentials are Host/server-only. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { TrialInferenceBlock } from '@deepseek-ai/dsh-verboo-account'
/** Opaque identity of one user-owned Composio connection. */
export type ConnectionId = Branded<'VerbooConnectionId'>
/** Opaque identifier of a Verboo plan. */
export type PlanId = Branded<'VerbooPlanId'>
/** Opaque server trial notice identity, including token-grant notices. */
export type TrialId = Branded<'VerbooTrialId'>
/** Opaque identity of one Host-owned display offer. */
export type TrialOfferId = Branded<'VerbooTrialOfferId'>
/** Opaque purchase operation or attempt identity retained for recovery. */
export type TrialAttemptId = Branded<'VerbooTrialAttemptId'>
/** Verified price terms for one discounted cycle and the subsequent recurring charge. */
export interface PurchaseCampaign {
  id: 'holiday-2026'
  initialAmountMinor: number
  renewalAmountMinor: number
}
/** Public recurring plan available for acquisition. */
export interface Plan {
  id: PlanId
  name: string
  /** Server routing slug; absent on older API projections. */
  slug?: string
  description: string
  priceCents: number | null
  currency: string | null
  interval: string
  /** One discounted cycle for a new card purchase. The recurring price stays in priceCents. */
  campaign?: PurchaseCampaign
  /** Set when the server lists the group without an acquisition offer. */
  unavailable?: true
  /** Server-reported limits and model catalog; omitted when unavailable. */
  usageLimitsEnabled?: boolean
  concurrentRequests?: number
  apiRateLimitRpm?: number
  apiAccessEnabled?: boolean
  structuredOutputEnabled?: boolean
  enableRanking?: boolean
  seatPurchasesEnabled?: boolean
  models?: { name: string; temporary: boolean }[]
}
/** Server-authoritative subscription information for one account. */
export interface Subscription {
  id: string
  planId: PlanId
  name: string
  /** Whether this subscription originates from a free-token grant. */
  freeTokenTrial?: true
  /** Server routing slug of this subscription's group. */
  slug?: string
  status: string
  renewsAt: string | null
  cancelAtEnd: boolean
  canUpgrade: boolean
  limitedUsage?: { concurrentRequests?: number; apiRateLimitRpm?: number }
  permissions?: SubscriptionPermissions
  activeChangeId?: PlanChangeId
  canRemoveTier?: boolean
  cancellation?: SubscriptionCancellation
  /** Full renewal amount per cycle, including quarterly subscriptions bought on the web. */
  billing: { amountMinor: number; currency: string; interval: BillingInterval } | null
}
/** Owned subscriptions and the public purchasable plan catalog. */
export interface Plans {
  subscriptions: Subscription[]
  catalog: Plan[]
  /** Regular prices for changes. Absent only on servers that share the purchase catalog. */
  changeCatalog?: Plan[]
}
/** Display-safe allowance state, without internal budgets or billing inputs. */
export interface UsageWindowsStatus {
  groupId: PlanId
  groupName: string
  limited: boolean
  blocked: boolean
  accountingPending: boolean
  availableAt: string | null
  windows: { id: string; durationSeconds: number; usedPercent: number; resetsAt: string | null }[]
}
/** Public stamina for one enrolled plan. Budgets, tariffs and costs stay on the server. */
export interface StaminaStatus {
  groupId: PlanId
  groupName: string
  remainingPercent: number
  nextOutputTps: number
  recovering: boolean
  fullAt: string | null
  accountingPending: boolean
  asOf: string
}
/** Opaque identity of one credit top-up. */
export type CreditTopupId = Branded<'VerbooCreditTopupId'>
/** Top-up amounts offered to the account, in US dollars. */
export interface CreditTopupAmounts {
  /** Choices in display order. */
  presetsUsd: readonly number[]
  /** Choice selected before the first click. */
  suggestedUsd: number
}
/** Pay-as-you-go credits of the signed-in account, as exact US dollar text. */
export interface CreditWallet {
  /** Negative after a request that cost more than was left. */
  balanceUsd: string
  /** Balance right after credits were last added; absent when no such entry is known. */
  fullUsd?: string
  topup: CreditTopupAmounts
}
/** One top-up; `url` is the payment page while the payment is pending. */
export interface CreditTopup {
  id: CreditTopupId
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'refunded' | 'chargeback'
  url?: string
}
/** Server-defined historical usage periods available in the account dashboard. */
export type UsagePeriod = '24h' | '7d' | '30d' | 'current_month' | 'previous_month'
/** One server-grouped usage bucket. */
export interface UsageBucket { bucket: string; reqCount: number; tokensIn: number; tokensOut: number; cachedTokens: number }
/** Historical subscription usage, preserving the server timezone and bucket. */
export interface UsageSummary {
  timezone: string
  bucket: 'minute' | 'hour' | 'day'
  reqTotal: number
  tokensInTotal: number
  tokensOutTotal: number
  cachedTokens: number
  buckets: UsageBucket[]
}
/** One activity day from the authoritative usage calendar. */
export interface UsageActivityDay { date: string; count: number }

/** Credential-free identity and authorization state for an external account. */
export interface Connection {
  id: ConnectionId
  toolkit: string
  label: string
  status:
    | 'connected'
    | 'pending'
    | 'expired'
    | 'failed'
    | 'disconnected'
    | 'unknown'
}
/** One public Composio service; availability reflects its server-side authentication setup. */
export interface Toolkit {
  slug: string
  name: string
  available: boolean
  /** Absolute URL of the service's brand mark, when the catalog carries one. */
  logo?: string | undefined
  authType?: 'oauth' | 'credentials' | 'none' | 'setup' | undefined
}
/** The authenticated user’s external accounts and enabled services. */
export interface Connections {
  available: boolean
  toolkits: Toolkit[]
  accounts: Connection[]
}
/** Fixed product API failure categories without upstream response bodies. */
export type ProductError =
  | 'signed_out'
  | 'account_changed'
  | 'unavailable'
  | 'not_found'
  | 'terms_required'
  | 'request_failed'
  | 'quote_changed'
  | 'checkout_rejected'
  | 'contract_error'
/** A product API response whose failure never exposes credentials. */
export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: ProductError }

/** Account settings returned by the authenticated profile endpoint. */
export interface ProfileSettings {
  id: string
  name: string
  email: string
  hasPassword: boolean
  publicProfile: boolean
  anonymousHandle?: string | undefined
}

/** Password failures never include provider messages or password values. */
export type PasswordResult = { ok: true } | { ok: false; code: 'incorrect_password' | 'failed' }

/** Server-decided trial attention, scoped to the group whose access is ending. */
export interface TrialNotice {
  id: TrialId
  groupId: PlanId
  source: 'free_tokens' | 'trial' | 'stripe_trial'
  state: 'ending' | 'ended'
  endsAt?: string | undefined
  tokensRemaining?: number | undefined
  tokenLimit?: number | undefined
}
/** Confirmed quota for the token-based trial, independent of readiness to admit a request. */
export interface TrialTokenBalance {
  subscriptionId?: TrialId | undefined
  groupId: PlanId
  tokensRemaining: number
  tokenLimit: number
  accountingBlocked: boolean
  hasReservations?: boolean | undefined
  exhausted: boolean
}
/** A timestamped authoritative snapshot; errors are never an ended trial. */
export interface TrialStatus {
  asOf: string
  trials: TrialNotice[]
  paidGroupIds?: PlanId[]
  inferenceBlocks?: TrialInferenceBlock[]
  freeTokenBalance?: TrialTokenBalance | undefined
}
/** Display-only commercial offer. Signed provider quotes remain on the Host. */
export interface TrialOffer {
  attemptId?: TrialAttemptId
  pending?: TrialPayment
  paymentMethod: 'card' | 'pix'
  pixAvailable: boolean
  pixMandateAmountMinor?: number
  id: TrialOfferId
  planId: PlanId
  name: string
  amountMinor: number
  renewalAmountMinor: number
  currency: string
  interval: 'month' | 'year'
  expiresAt: string
  card: { brand: string; last4: string } | null
  methods: ('card' | 'pix')[]
}
/** A provider return is a navigation instruction, never proof of payment. */
export interface TrialPayment {
  status: 'pending' | 'requires_action' | 'completed' | 'setup_required' | 'reconfirm'
  attemptId: TrialAttemptId | null
  url: string | null
}
/** A server measurement of generation speed, scoped to the signed-in account. */
export interface SpeedMeasurement { value: number; quality: 'measured' | 'estimated'; partial: boolean; at: string; previous: boolean }
/** A safe live usage projection of the signed-in account; tickets and credentials stay on the Host. */
export interface SpeedFrame {
  at: string
  stale: boolean
  measurement: SpeedMeasurement | null
  /** Requests in progress across the account, or null when the service did not report a fresh count. */
  requests: number | null
}

/** Billing period accepted by the commerce API. */
export type BillingInterval = 'month' | 'quarter' | 'year'
/** Opaque identity of a server subscription. */
export type BillingSubscriptionId = Branded<'BillingSubscriptionId'>
/** Opaque identity of a saved purchase attempt. */
export type PurchaseAttemptId = Branded<'PurchaseAttemptId'>
/** Opaque identity of a quoted billing action. */
export type BillingQuoteId = Branded<'BillingQuoteId'>
/** Next action recommended for the selected plan and account. */
export interface PurchaseRecommendation {
  action: 'checkout' | 'choose' | 'change' | 'manage' | 'convert' | 'resume' | 'recover' | 'support'
  subscriptions: {
    subscriptionId: BillingSubscriptionId
    action: PurchaseRecommendation['action']
    attemptId?: PurchaseAttemptId
  }[]
}
/** Checkout quote with authorization retained on the Host. */
export interface PurchaseQuote {
  id: BillingQuoteId
  planId: PlanId
  interval: BillingInterval
  initialAmountMinor: number
  renewalAmountMinor: number
  currency: string
  expiresAt: string
}
/** Status of the original purchase, as known by the server. */
export interface PurchaseProgress {
  id: PurchaseAttemptId
  planId: PlanId
  interval: BillingInterval
  status: 'unconfirmed' | 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'expired' | 'review' | 'reactivated' | 'abandoned'
  url: string | null
  canRetry?: boolean
  canAbandon?: boolean
  closedUnstarted?: boolean
  declined?: boolean
}
/** Actions explicitly enabled by the server for this subscription owner. */
export interface SubscriptionPermissions {
  cancel: boolean
  reactivate: boolean
  invoices: boolean
  paymentMethod: boolean
  cardUpdate?: boolean
}
/** Status of card setup for one subscription, with a validated handoff when available. */
export interface SubscriptionCardUpdate {
  id: string
  status: 'pending' | 'confirmed' | 'failed' | 'expired'
  url: string | null
  embedded?: EmbeddedCardSetup
}
/** Bootstrap data for opening Stripe card setup in the native window. */
export interface EmbeddedCardSetup {
  url: string
  clientSecret: string
  publishableKey: string
}
/** Durable cancellation result, including access through the paid cycle. */
export interface SubscriptionCancellation {
  collectionStatus: string
  localStatus: string
  accessUntil: string | null
  operationId?: string | undefined
}
/** Evidence of a lifecycle action on the selected subscription. */
export interface SubscriptionLifecycleProgress {
  action: 'cancel' | 'reactivate'
  status: 'unconfirmed' | 'pending' | 'confirmed' | 'reconciliation_required'
  cancellation: SubscriptionCancellation | null
}
/** One display-safe invoice belonging to the selected subscription. */
export interface SubscriptionInvoice {
  id: string
  number: string
  created: string
  amountDue: number
  amountPaid: number
  currency: string
  status: string
  url: string | null
}
/** Signed plan-change preview projected for display. */
export interface PlanChangeQuote {
  id: BillingQuoteId
  subscriptionId: BillingSubscriptionId
  targetPlanId: PlanId
  interval: BillingInterval
  currency: string
  amountDueNowCents: number
  creditNowCents: number
  nextRenewalAmountCents: number
  nextRenewalAt: string
  effectiveAt: string
  expiresAt: string
  undoesCancellation: boolean
  removesConcurrencyTier: boolean
  pixMandateAmountCents?: number
}
/** Opaque identity of a signed plan-change operation. */
export type PlanChangeId = Branded<'PlanChangeId'>
/** Server-confirmed progress of a change, or its identity during an uncertain write. */
export interface PlanChangeProgress {
  id: PlanChangeId
  status: string
  effectiveAt: string | null
  url: string | null
}
/** Opaque identity of one customer server. */
export type CloudServerId = Branded<'CloudServerId'>
/** Commands a customer or the Agent may send to a server. */
export type CloudServerAction = 'start' | 'stop' | 'restart' | 'reinstall'
/** One customer server without any provider detail. */
export interface CloudServer {
  id: CloudServerId
  name: string
  plan: { name: string; vcpu: number; memoryGb: number; diskGb: number } | null
  status: 'creating' | 'running' | 'stopped' | 'reinstalling' | 'suspended' | 'terminating' | 'terminated' | 'unknown'
  address: string | null
  /** End of the paid period, when the server and its files are erased. */
  expiresAt: string
  renewable: boolean
  /** Whether the account hears by e-mail what ended or waits while the application is closed, or null when it cannot be chosen. */
  emailNotices: boolean | null
}
/** Servers of the account and what it may do next. */
export interface CloudServers {
  enabled: boolean
  canBuy: boolean
  /** Paid servers not created yet. */
  waiting: number
  servers: CloudServer[]
}
/** What the Verboo Code engine of a customer server is doing, as this computer sees it. */
export type CloudEngineState =
  | 'ready'
  | 'starting'
  /** The server is installing the engine for the first time. */
  | 'preparing'
  | 'reinstalling'
  | 'server_stopped'
  | 'server_suspended'
  | 'server_unreachable'
  | 'server_unverified'
  /** The server does not offer an engine yet. */
  | 'unavailable'
/** One command for a customer server. */
export interface ServerCommand {
  /** Bash script text. */
  command: string
  /** Absolute folder on the server. */
  directory: string
  timeoutSeconds: number
}
/** Local files to place on a customer server. */
export interface ServerUpload {
  /** Absolute local folder. */
  root: string
  /** Files relative to `root`, with forward slashes. */
  files: readonly string[]
  /** Absolute folder on the server, created when missing. */
  directory: string
}
/** Settled command on a customer server. Each stream keeps only its last 64 KiB. */
export interface ServerRun {
  exitCode: number
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
}
/** Why a server gave no result. Only `connection_lost` and `files_unreadable` may have had an effect. */
export type ServerRunError =
  | ProductError
  | 'server_busy'
  | 'server_suspended'
  | 'server_stopped'
  | 'server_unreachable'
  | 'server_unverified'
  | 'invalid_request'
  | 'command_not_run'
  | 'connection_lost'
  | 'files_unreadable'
  | 'cancelled'
/** Result of work on a customer server, without its address or ticket on failure. */
export type ServerRunResult =
  | { ok: true; data: ServerRun }
  | { ok: false; code: ServerRunError }
/** What the customer's environment on a server is using. */
export interface ServerUsage {
  /** Share of all processors over the last second, from 0 through 100. */
  cpu: { percent: number; cores: number }
  /** Memory of programs, without the files that the system keeps in memory while there is room. */
  memory: { usedBytes: number; totalBytes: number }
  /** Whole disk of the server, which is a little larger than the plan states. */
  disk: { usedBytes: number; totalBytes: number }
}
/** One reading of a server, or a fixed reason for its absence. */
export type ServerUsageResult =
  | { ok: true; data: ServerUsage }
  | { ok: false; code: ServerRunError }

/** How the files of one project are doing between this computer and its server. */
export interface CloudFilesState {
  /** `emptied` and `missing` stop the copies, so that losing a folder on one side never erases the other. */
  readonly state: 'connecting' | 'working' | 'same' | 'emptied' | 'missing'
  /** Side where the folder was emptied or is missing. */
  readonly side?: 'computer' | 'server' | undefined
  /** What is being done while it is `working`. */
  readonly step?: 'checking' | 'sending' | 'receiving' | 'saving' | undefined
  /** Files that one side already has of `allFiles`, the whole project, whose bytes are `size`. All are zero while nothing is copied. */
  readonly files: number
  readonly allFiles: number
  readonly size: number
  /** Bytes of every file copied in this step. */
  readonly copied: number
  /** File being copied, with `received` of its `expected` bytes. */
  readonly path?: string | undefined
  readonly received: number
  readonly expected: number
  /** Files that both sides changed. Both versions stay where they are until one is chosen. */
  readonly conflicts: readonly { readonly path: string; readonly computer: 'changed' | 'deleted'; readonly server: 'changed' | 'deleted' }[]
  /** Files that could not be copied. */
  readonly problems: readonly {
    readonly path: string
    readonly side: 'computer' | 'server'
    readonly reason: 'full' | 'permission' | 'link' | 'unsupported' | 'failed'
  }[]
  /** Conflicts and problems left out of the lists. */
  readonly more: number
}

/** Version of a file that stays after both sides changed it. With `both`, the one of the server gets another name. */
export type CloudConflictChoice = 'computer' | 'server' | 'both'

/** A project of this computer that was used in the cloud. */
export interface CloudPlace {
  /** Its path on this computer. */
  readonly path: string
  readonly server: CloudServerId
  /** Its folder on the server, or null before the first copy. */
  readonly directory: string | null
  /** Whether it works there now, instead of on this computer. */
  readonly away: boolean
  /** Whether files with keys and passwords go too. */
  readonly secrets: boolean
  readonly files: CloudFilesState | null
  /** Whether it goes there once the copy in progress ends. The change outlives the page that asked for it. */
  readonly going: boolean
}

/** Where projects of this computer work, and what their servers are doing. */
export interface CloudPlaces {
  /** Whether this application can use the cloud at all. */
  readonly available: boolean
  readonly projects: readonly CloudPlace[]
  readonly servers: readonly { readonly id: CloudServerId; readonly state: CloudEngineState | 'connecting' }[]
  /** What the user missed while no application was open, until it was seen. */
  readonly absence: CloudAbsence | null
}

/** The last thing that a conversation did while no application was open. */
export interface CloudMissed {
  readonly id: SessionId
  /** `waiting` needs an answer of the user. */
  readonly state: 'finished' | 'failed' | 'waiting'
  readonly at: string
}

/** What conversations on servers did while no application was open. */
export interface CloudAbsence {
  /** When the last application was closed. */
  readonly since: string
  /** Newest first, and never empty. */
  readonly conversations: readonly CloudMissed[]
}

/** Web address that starts one automation, or why it has none. */
export type TaskAddress =
  | {
    readonly state: 'open'
    /** Whoever has it can start the automation. */
    readonly url: string
    /** When the latest request reached the automation, or null. */
    readonly lastAt: string | null
  }
  | {
    /**
     * `here`: its project works on this computer. `waiting`: its server does not answer, or the automation is still on its
     * way there. `unavailable`: its server does not offer addresses yet.
     */
    readonly state: 'closed' | 'here' | 'waiting' | 'unavailable' | 'failed'
  }

/** What the user already decided about changing the side where a project works. */
export interface CloudSwitchOptions {
  /** Stop what still works on the side being left. */
  readonly take?: boolean
  /** Continue here from what was copied when the server does not answer. */
  readonly copied?: boolean
  /** Whether files with keys and passwords go too. */
  readonly secrets?: boolean
}

/** What became of a request to change the side where a project works. */
export type CloudSwitch =
  | { readonly outcome: 'done' }
  /** The side being left is still working. */
  | { readonly outcome: 'working' }
  /** The project has files with keys and passwords, and nobody decided about them. */
  | { readonly outcome: 'secrets'; readonly files: readonly string[] }
  /** The files could not be made the same. */
  | { readonly outcome: 'files'; readonly reason: 'folder' | 'full' | 'emptied' | 'missing' | 'failed' }
  /** `server` does not answer: the one of the request, or the one that the project has to leave first. */
  | { readonly outcome: 'unreachable'; readonly server: CloudServerId; readonly state: CloudEngineState }
  | { readonly outcome: 'failed' }

/** One tab of the browser on a server. */
export interface ServerBrowserTab {
  readonly id: string
  readonly url: string
  readonly title: string
  readonly loading: boolean
  /** Why the page is not shown. */
  readonly fault?: 'not-found' | 'insecure' | 'unreachable' | 'crashed' | 'too-heavy' | 'browser-unavailable' | undefined
}

/** A file that a page of the server downloaded. */
export interface ServerBrowserDownload {
  readonly id: string
  readonly name: string
  readonly status: 'downloading' | 'complete' | 'failed'
  readonly size: number
  readonly received: number
}

/** Everything about the tabs of a conversation that a screen shows around the page. */
export interface ServerBrowserState {
  readonly type: 'state'
  readonly tabs: readonly ServerBrowserTab[]
  readonly active?: string | undefined
  readonly back: boolean
  readonly forward: boolean
  /** The assistant works with these tabs. */
  readonly attached: boolean
  /** An action of the assistant is in progress. */
  readonly working: boolean
  /** The user has the control, and the assistant waits. */
  readonly user: boolean
  /** Actions of the assistant until now. A short one can begin and end between two states. */
  readonly uses: number
  /** A step that the assistant asks the user to do. */
  readonly ask?: { readonly id: string; readonly reason: string; readonly message: string } | undefined
  /** A question of the page that blocks it. */
  readonly dialog?: { readonly type: 'alert' | 'confirm' | 'prompt' | 'auth'; readonly message: string; readonly value?: string | undefined } | undefined
  /** The page waits for a file. */
  readonly chooser?: { readonly multiple: boolean } | undefined
  readonly downloads: readonly ServerBrowserDownload[]
}

/** What a view of the browser on a server receives. */
export type ServerBrowserFrame =
  | {
    readonly type: 'connection'
    /** `local` means that the conversation left the server. */
    readonly state: 'open' | 'lost' | 'preparing' | 'unavailable' | 'local'
  }
  | ServerBrowserState
  /** JPEG in base64, and the size of the page in CSS pixels. Each one needs an `ack`. */
  | { readonly type: 'picture'; readonly number: number; readonly width: number; readonly height: number; readonly data: string }
  /** The page opened a native menu, which its picture does not show. */
  | {
    readonly type: 'select'
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly selected: number
    readonly options: readonly { readonly label: string; readonly disabled: boolean; readonly group?: string | undefined }[]
  }
  /** A date or a color has to be chosen for a field, whose own picker the picture does not show. */
  | {
    readonly type: 'pick'
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly kind: 'color' | 'date' | 'time' | 'datetime-local' | 'month' | 'week'
    readonly value: string
    readonly min: string
    readonly max: string
    readonly step: string
  }
  /** The user asked for the menu of a place, and the page has none of its own there. */
  | {
    readonly type: 'context'
    readonly x: number
    readonly y: number
    readonly editable: boolean
    readonly selected: boolean
    readonly link?: string | undefined
  }
  | { readonly type: 'cursor'; readonly cursor: string }
  | { readonly type: 'copied'; readonly text: string }

/** Language and time of this computer, which the browser of a server shows to sites. */
export interface DeviceSettings {
  readonly languages: readonly string[]
  readonly timeZone: string
}

/** What the user does in a page of the server. Modifiers are bits: 1 Alt, 2 Control, 4 Meta and 8 Shift. */
export type ServerBrowserInput =
  | { readonly type: 'view'; readonly on: boolean; readonly width: number; readonly height: number; readonly scale: number; readonly languages: readonly string[]; readonly timeZone: string }
  | {
    readonly type: 'mouse'
    readonly event: 'move' | 'down' | 'up' | 'wheel'
    readonly x: number
    readonly y: number
    readonly button: 'none' | 'left' | 'middle' | 'right' | 'back' | 'forward'
    readonly buttons: number
    readonly clicks: number
    readonly deltaX: number
    readonly deltaY: number
    readonly modifiers: number
  }
  | {
    readonly type: 'key'
    readonly event: 'down' | 'up'
    readonly key: string
    readonly code: string
    readonly keyCode: number
    readonly text: string
    readonly modifiers: number
    readonly repeat: boolean
  }
  | { readonly type: 'text' | 'compose' | 'paste' | 'pick'; readonly text: string }
  | { readonly type: 'copy'; readonly cut: boolean }
  | { readonly type: 'choose'; readonly index: number }
  | { readonly type: 'take' | 'give' | 'back' | 'forward' | 'reload' | 'stop' | 'chooser.cancel' | 'site.clear' | 'ack' }
  | { readonly type: 'ask.done'; readonly id: string }
  | { readonly type: 'dialog'; readonly accept: boolean; readonly text: string; readonly user: string }
  | { readonly type: 'open'; readonly url: string }
  | { readonly type: 'tab.new'; readonly url?: string }
  | { readonly type: 'tab.close' | 'tab.select'; readonly tab: string }

/** Where a download is now, or why it is not on this computer. */
export type ServerFileResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly code: 'not-found' | 'not-saved' | 'server-unreachable' }

/** One time that an item of the vault was used. */
export interface VaultUse {
  readonly at: string
  readonly what: 'sign-in' | 'request' | 'file'
  readonly where: string
}

/** Names one item of the vault of a server. */
export type VaultItemId = Branded<'VaultItemId'>

/** A sign-in or a key of a server, without its secrets. They never come back to this computer. */
export interface VaultItem {
  readonly id: VaultItemId
  readonly kind: 'login' | 'key'
  readonly title: string
  readonly username: string
  readonly sites: readonly string[]
  /** Header that the service of a key expects, or an empty text for the usual one. */
  readonly header: string
  /** Programs, and so the assistant, can read the key. */
  readonly readable: boolean
  /** Folder on the server of the only project that may use it, or an empty text. */
  readonly project: string
  readonly hasPassword: boolean
  readonly hasCode: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastUse: VaultUse | null
}

/** What the user wrote about an item. A field that is absent stays as it is. */
export interface VaultChange {
  readonly kind?: 'login' | 'key'
  readonly title?: string
  readonly username?: string
  readonly password?: string
  readonly code?: string
  readonly sites?: readonly string[]
  readonly header?: string
  readonly readable?: boolean
  readonly project?: string
}

/** Answer of the vault, or a fixed reason. */
export type VaultResult<Value> =
  | { readonly ok: true; readonly data: Value }
  | {
    readonly ok: false
    readonly code: 'server-unreachable' | 'unavailable' | 'item-not-found' | 'code-invalid' | 'item-invalid' | 'vault-full' | 'not-saved' | 'file-unreadable'
  }

/** How one MCP server of this computer works on a server of the user. */
export interface ServerMcpState {
  readonly name: string
  /** `local` for one that needs this computer, so it never goes there. */
  readonly state: 'waiting' | 'starting' | 'ready' | 'failed' | 'local'
  /** Why it failed, when the server knows a fixed reason. */
  readonly reason?: 'command_missing' | 'stopped' | 'refused' | 'unreachable' | undefined
  /** What the program or the service said, without secrets. */
  readonly detail?: string | undefined
}

/** The MCP servers of this computer on a server where one of its projects works. */
export interface ServerMcp {
  readonly server: CloudServerId
  /** Name that the user gave to the server, or null while it is unknown. */
  readonly name: string | null
  readonly states: readonly ServerMcpState[]
}
