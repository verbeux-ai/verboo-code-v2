import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {
  HostObservable,
  InjectFace,
  PropsLocale,
  PropsRenderSlots,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { FontRole, FontSizes, ThemePreference } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { CloudMode, CloudSnapshot } from './cloud.ts'
import type { BillingState, CardSetupLabels, LifecycleAction } from './billing-model.ts'
import type { ProductSnapshot } from './model.ts'
import type { CreditsInjected } from './Credits.tsx'
import type { DesktopUpdateState } from './update-source.ts'
import type {
  BillingSubscriptionId,
  CloudAbsence,
  CloudServerId,
  ConnectionId,
  CreditWallet,
  Plan,
  PurchaseAttemptId,
  ServerMcp,
  Subscription,
  PlanId,
  ServerUsage,
  StaminaStatus,
  UsageWindowsStatus,
  SpeedFrame,
  ProfileSettings, PasswordResult, Result,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import type { McpServerInput } from '@deepseek-ai/dsh-api-verboo-mcp/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { Key } from './locales.ts'
import type { Config, ConversationWidth } from '../config.ts'
import type {} from '@deepseek-ai/dsh-openai-account/remote'
import type { ClaudeConnectionStatus } from '@deepseek-ai/dsh-api-remotes/client'
import type { SubscriptionUsage } from './subscription-usage-resource.ts'
import type { StaminaModelState } from './stamina-selection.ts'
import type { ConnectionStateSource } from '@deepseek-ai/dsh-client-connection/client'
/** Transport observations; a disconnected conversation cannot report a confirmed idle state. */
export interface ExecutionInjected {
  hooks: { executionConnection: ConnectionStateSource }
}
/** Session-scoped execution facts rendered below the composer. */
export type ExecutionProps = PropsRuntime<'conversation.composer.dock'> & PropsLocale<'verboo'> & InjectFace<ExecutionInjected>
/** Theme and language choices observed by product components. */
export interface PreferenceSnapshot {
  theme: ThemePreference
  fontSizes: FontSizes
  conversationWidth: ConversationWidth
  canSetConversationWidth: boolean
  locale: string
  languages: readonly { id: string; label: string }[]
}
/** Renderer-bound account observations and user commands. */
/** Stored [OI] session facts the dialog reads; presence is a storage claim only. */
export interface OpenAiStatus {
  /** Whether a session is stored for this installation. */
  readonly signedIn: boolean
  /** ChatGPT plan named by the stored token, such as `team`. */
  readonly planType?: string
  /** End of the paid window, as an ISO-8601 instant. */
  readonly activeUntil?: string
}

/** The actions and stores the product face contributes to every surface it mounts. */
export interface ProductInjected {
  hooks: {
    product: HostObservable<ProductSnapshot>
    preferences: HostObservable<PreferenceSnapshot>
    navigation: HostObservable<readonly { id: MainPanelId; label: string }[]>
    /** Stored [OI] session facts, read after the Verboo sign-in and whenever the account dialog opens. */
    externalStatus: HostObservable<OpenAiStatus>
    /** Stored Claude Console sign-in, read at the same moments as {@link OpenAiStatus}. */
    claudeStatus: HostObservable<ClaudeConnectionStatus>
  }
  start(): void
  reopen(): void
  cancel(): void
  retryAccount(): void
  getProfileSettings(): Promise<Result<ProfileSettings>>
  updateProfileSettings(input: { owner: string; name?: string; publicProfile?: boolean }): Promise<Result<ProfileSettings>>
  updateAccountPassword(input: { owner: string; currentPassword?: string; newPassword: string }): Promise<PasswordResult>
  signOutAll(owner: string): Promise<boolean>
  signOut(): Promise<boolean>
  startSession(): void
  openSession(id: SessionId): void
  openWorkspace(id: WorkspaceId): void
  addProject(): Promise<void>
  renameProject(id: WorkspaceId, title: string): Promise<void>
  removeProject(id: WorkspaceId): Promise<void>
  sessionMenu(
    id: SessionId,
    title: string,
    point: { x: number; y: number },
  ): void
  selectPanel(id: MainPanelId | null): void
  toggleSidebar(): void
  loadPlans(): void
  loadConnections(): void
  /** Start one [OI] sign-in: build the URL, open it, and return the handle it issued. */
  beginOpenAiSignIn(): Promise<{ url: string; handle: string } | undefined>
  /** Wait for the browser to reach the callback, then finish the [OI] sign-in. */
  completeOpenAiSignIn(handle: string): Promise<boolean>
  /** Read the stored [OI] session's plan facts. */
  openAiStatus(): Promise<OpenAiStatus>
  /** Remove the stored [OI] session. */
  signOutOpenAi(): Promise<void>
  /** Refresh the external subscription reading after a sign-in change. */
  refreshSubscriptionUsage(): void
  /** Re-read the stored [OI] session and open the dialog that reports it. */
  openOpenAiDialog(): void
  /** Close the [OI] dialog. */
  closeOpenAiDialog(): void
  /** Re-read the stored Claude Console sign-in and open the dialog that manages it. */
  openClaudeDialog(): void
  refreshStamina(): void
  /** Read again every server whose meters are on screen. */
  refreshServerUsage(): void
  connect(slug: string, label: string): Promise<boolean>
  reopenConnection(id: ConnectionId): void
  disconnect(id: ConnectionId): Promise<boolean>
  /** Re-read every user-defined MCP server and its live connection state. */
  loadMcpServers(): void
  /** Read how the user-defined MCP servers work on the servers of the user that are in use. */
  serverMcp(signal: AbortSignal): Promise<readonly ServerMcp[]>
  /** Create or replace one user-defined MCP server. */
  saveMcpServer(input: McpServerInput): Promise<boolean>
  /** Remove one user-defined MCP server and withdraw its tools. */
  deleteMcpServer(name: string): Promise<boolean>
  /** Connect or disconnect one stored definition without editing it. */
  setMcpEnabled(name: string, enabled: boolean): Promise<boolean>
  /** Test a definition without saving it. */
  probeMcpServer(input: McpServerInput): Promise<boolean>
  /** Start an OAuth sign-in for one stored definition. */
  signInMcpServer(name: string): Promise<boolean>
  /** Store a pasted bearer token for one OAuth definition. */
  setMcpToken(name: string, token: string): Promise<boolean>
  /** Drop one definition's OAuth grant. */
  signOutMcpServer(name: string): Promise<boolean>
  /** Drop the last probe outcome. */
  clearMcpProbe(): void
  billing(id: PlanId | null, purchase: boolean): void
  dismiss(): void
  setTheme(theme: 'light' | 'dark' | 'system'): void
  setFontSize(role: FontRole, size: number): void
  setConversationWidth(width: ConversationWidth): Promise<boolean>
  openShortcuts(): void
  setLocale(locale: string): void
  retryModel(): void
  help(): void
  viewTour?(): void
}
/** Localized product observations and commands for a root component. */
export type ProductProps = PropsLocale<'verboo'> & InjectFace<ProductInjected>
/** Product capabilities and the central page renderer. */
export type PageProps = ProductProps & PropsRuntime<'main'>
/** Servers whose readings stay in the sidebar, and the command that changes one. */
export interface ServerPinsInjected {
  hooks: { pinnedServers: HostObservable<ConfigFormSnapshot<Pick<Config, 'pinnedServers'>>> }
  /** Keep the reading of a server in the sidebar, or take it out; resolves to whether the choice was stored. */
  pinServer(id: CloudServerId, pinned: boolean): Promise<boolean>
}
/** Pins as a component receives them. */
export type ServerPins = InjectFace<ServerPinsInjected>
/** Product capabilities and the navigation renderer. */
export type SidebarProps = ProductProps & PropsRuntime<'sidebar'> & PropsRenderSlots<'sidebar.footer.row'>
  & ServerPins & InjectFace<ExecutionInjected & CreditsInjected & {
    hooks: {
      desktopUpdate: HostObservable<DesktopUpdateState>
      navigationSearch: HostObservable<boolean>
      projectDisclosure: HostObservable<ConfigFormSnapshot<Pick<Config, 'collapsedProjectFolders'>>>
      /** The tip about working in the cloud applies and was not closed. */
      cloudTip: HostObservable<boolean>
      /** What conversations on servers did while no application was open, until it was seen. */
      cloudAbsence: HostObservable<CloudAbsence | null>
      /** Last Verboo model accepted by a focused conversation; null before one resolves. */
      staminaModel: HostObservable<StaminaModelState>
    }
    keyedHooks: { projectCloud: (path: string) => HostObservable<CloudSnapshot> }
    toggleCloud: CloudMode['toggle']
    openCloud: CloudMode['details']
    /** Close the tip about working in the cloud for good. */
    dismissCloudTip(this: void): void
    /** Stop listing one conversation among what was missed, or all of them for null. */
    seenInCloud(this: void, session: SessionId | null): void
    /** Open the public help center in an external browser. */
    openSupport(): void
    /** Live account speed and requests in progress; the stream lasts until the signal aborts. */
    usageSpeed(signal: AbortSignal): AsyncIterable<SpeedFrame>
    setProjectExpanded(workspaceId: WorkspaceId, expanded: boolean): Promise<boolean>
    setNavigationSearch(open: boolean): void
    installDesktopUpdate(confirmed: boolean): Promise<void>
    pauseDesktopUpdate(paused: boolean): Promise<void>
    cancelDesktopUpdate(): Promise<void>
    retryDesktopUpdate(): Promise<void>
  }>
/** The desktop tour step recorded by privacy-gated observations. */
export type FirstUseStep = `desktop_first_use_step_${'project' | 'model' | 'message' | 'split' | 'tools' | 'connections'}`

/** Desktop tour visibility and privacy-gated interaction observations. */
export interface FirstUseInjected {
  hooks: { firstUse: HostObservable<{ visible: boolean; measurable: boolean }> }
  observeFirstUse(): void
  startFirstUse(): void
  observeFirstUseStep(step: FirstUseStep, outcome: 'started' | 'completed' | 'cancelled'): void
  backFirstUse(): void
  finishFirstUse(completed: boolean): void
}

/** Locale and commands for the desktop tour renderer. */
export type FirstUseProps = PropsLocale<'verboo'> & InjectFace<FirstUseInjected>
/** Locale and runtime context for the conversation intro renderer. */
export type HeroProps = PropsLocale<'verboo'> & PropsRuntime<'conversation.hero.intro'>
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    verboo: Key
  }

  interface ResourceProtocolMap {
    /** Public stamina for the account encoded in the resource address. */
    'verboo-stamina': StaminaStatus[]
    /** Public allowance windows for the account encoded in this address. */
    'verboo-usage-windows': UsageWindowsStatus[]
    /** Pay-as-you-go balance of the account encoded in this address. */
    'verboo-credits': CreditWallet
    /** What one server of the account encoded in this address is using. */
    'verboo-server-usage': ServerUsage
    /** Usage reading of the external subscription serving the account's ChatGPT route. */
    'verboo-subscription-usage': SubscriptionUsage
  }
}


/** Inline billing actions bound to the current product account. */
export interface BillingInjected {
  hooks: { billingPanel: HostObservable<BillingState> }
  selectBillingInterval(interval: string): void
  choosePurchase(plan: Plan): void
  manageSubscription(subscription: Subscription | null): void
  confirmPurchase(): void
  reopenPurchase(id: PurchaseAttemptId): void
  retryPurchase(id: PurchaseAttemptId): void
  abandonPurchase(id: PurchaseAttemptId): void
  openBillingTerms(): void
  closePurchase(): void
  refreshBilling(): void
  previewPlanChange(id: BillingSubscriptionId, plan: Plan, removeTier?: boolean): void
  confirmPlanChange(): void
  reviewSubscriptionAction(action: LifecycleAction | null): void
  updateSubscription(id: BillingSubscriptionId): void
  loadBillingInvoices(id: BillingSubscriptionId): void
  updateBillingCard(id: BillingSubscriptionId, labels?: CardSetupLabels): void
  openBillingPortal(id: BillingSubscriptionId): void
  openBillingLink(url: string): void
}
