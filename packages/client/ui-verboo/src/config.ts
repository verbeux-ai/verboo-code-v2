import Schema from '@deepseek-ai/schemastery'

/** Maximum transcript widths; each pane can shrink to fit its available space. */
export const CONVERSATION_WIDTHS = { narrow: 660, standard: 920, wide: 1200 } as const
/** Configurable transcript width preset. */
export type ConversationWidth = keyof typeof CONVERSATION_WIDTHS

/** The last upgrade impression reservation and the observed recovery for one account. */
export interface StaminaUpgradeHistory {
  shownAt: number
  groupId: string
  recovered: boolean
}

/** Browser refresh and reconciliation budgets. */
export interface Config {
  /** Global conversation appearance, shared by all existing and future panes. */
  minimalist: boolean
  conversationWidth: ConversationWidth
  /** Account reads that run together. The page has six connections to the Host, and what the user does needs the others. */
  backgroundReads: number
  /** Wait in milliseconds between attempts to change the side of a project while its server prepares itself or work ends. */
  cloudRetryMs: number
  /** How long work in progress may hold a change of side before the user is asked about it, in milliseconds. */
  cloudAskMs: number
  /** Wait in milliseconds before asking again for the browser of a server that has none yet. */
  serverBrowserAbsentMs: number
  /** Serialized pane arrangement, persisted in the Host profile across local-origin changes. */
  paneLayout: string
  /** Project folders explicitly collapsed in this Host profile, keyed by Workspace ID. */
  collapsedProjectFolders: Record<string, boolean>
  /** Whether the desktop welcome was dismissed or completed on this profile. */
  firstUseTourSeen: boolean
  /** Whether the tip about working in the cloud was closed on this profile. */
  cloudTipDismissed: boolean
  /** Servers whose readings stay in the sidebar on this profile, keyed by server ID. */
  pinnedServers: Record<string, boolean>
  /** Minimum width in CSS pixels of a split conversation pane. */
  minimumPaneWidth: number
  /** Minimum height in CSS pixels of a split conversation pane. */
  minimumPaneHeight: number
  /** Interval in milliseconds between visible account reconciliation reads. */
  refreshIntervalMs: number
  /** Interval in milliseconds between visible Stamina reads. */
  staminaRefreshIntervalMs: number
  /** Interval in milliseconds between visible reads of the external subscription's own limit service. */
  subscriptionUsageRefreshIntervalMs: number
  /** Suppress repeated upgrade prompts across windows and Desktop launches. */
  staminaUpgradeHistory: Record<string, StaminaUpgradeHistory>
  /** Interval in milliseconds between visible Plans allowance reads. */
  usageWindowsRefreshIntervalMs: number
  /** Interval in milliseconds between visible credit balance reads; each one locks the account's wallet on the server. */
  creditsRefreshIntervalMs: number
  /** Interval in milliseconds between visible readings of a server; each one runs a command there. */
  serverUsageRefreshIntervalMs: number
  /** Opt-in raw stamina percentage and server timestamp; never generation rates. */
  staminaDebug?: boolean
  /** Maximum duration in milliseconds of a browser authorization or billing handoff. */
  handoffTimeoutMs: number
}
/** Shared defaults; the Host exposes only diagnostics as a live preference. */
export const ConfigFields = {
  minimalist: Schema.boolean().default(true),
  conversationWidth: Schema.union(['narrow', 'standard', 'wide']).default('standard'),
  backgroundReads: Schema.natural().min(1).max(5).default(3),
  cloudRetryMs: Schema.number().min(500).max(60000).default(2000),
  cloudAskMs: Schema.number().min(1000).max(3600000).default(30000),
  serverBrowserAbsentMs: Schema.number().min(1000).max(3600000).default(30000),
  paneLayout: Schema.string().default(''),
  collapsedProjectFolders: Schema.dict(Schema.boolean()).default({}),
  firstUseTourSeen: Schema.boolean().default(false),
  cloudTipDismissed: Schema.boolean().default(false),
  pinnedServers: Schema.dict(Schema.boolean()).default({}),
  minimumPaneWidth: Schema.number().min(320).max(800).default(360),
  minimumPaneHeight: Schema.number().min(240).max(600).default(280),
  refreshIntervalMs: Schema.number().min(1000).max(30000).default(5000),
  staminaRefreshIntervalMs: Schema.number().min(1000).max(30000).default(2000),
  subscriptionUsageRefreshIntervalMs: Schema.number().min(5000).max(300000).default(30000),
  staminaUpgradeHistory: Schema.dict(Schema.object({
    shownAt: Schema.number().min(0).required(),
    groupId: Schema.string().required(),
    recovered: Schema.boolean().required(),
  })).default({}),
  usageWindowsRefreshIntervalMs: Schema.number().min(1000).max(60000).default(15000),
  creditsRefreshIntervalMs: Schema.number().min(5000).max(600000).default(60000),
  serverUsageRefreshIntervalMs: Schema.number().min(2000).max(600000).default(8000),
  staminaDebug: Schema.boolean().default(false),
  handoffTimeoutMs: Schema.number().min(10000).max(600000).default(180000),
}
export const Config = Schema.object(ConfigFields)
