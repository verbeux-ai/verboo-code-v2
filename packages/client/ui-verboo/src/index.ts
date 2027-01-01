/** Product settings keep refresh budgets static and diagnostics live on the Host. */
import type { Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { ConfigFields, type Config as BrowserConfig, type ConversationWidth } from './config.ts'

/** Host diagnostics can change without restarting the product or agent. */
export interface Config extends Omit<
  BrowserConfig,
  'staminaDebug' | 'paneLayout' | 'minimalist' | 'conversationWidth' | 'firstUseTourSeen' | 'cloudTipDismissed' |
  'collapsedProjectFolders' | 'pinnedServers' | 'staminaUpgradeHistory'
> {
  /** Changing conversation appearance preserves mounted editors and running work. */
  minimalist: Volatile<boolean>
  /** Share the selected transcript width across panes without reloading them. */
  conversationWidth: Volatile<ConversationWidth>
  /** Pane persistence never reloads the product or its Session views. */
  paneLayout: Volatile<string>
  /** Persist folder disclosure independently of pane layout. */
  collapsedProjectFolders: Volatile<BrowserConfig['collapsedProjectFolders']>
  firstUseTourSeen: Volatile<boolean>
  /** Closing the tip never reloads the product. */
  cloudTipDismissed: Volatile<boolean>
  /** Pinning a server never reloads the product. */
  pinnedServers: Volatile<BrowserConfig['pinnedServers']>
  /** Persist upgrade frequency without restarting the product. */
  staminaUpgradeHistory: Volatile<BrowserConfig['staminaUpgradeHistory']>
  /** Opt-in diagnostics exposed through the shared configuration form. */
  staminaDebug: Volatile<boolean>
}

/** Host settings expose the diagnostic switch as a live field. */
export const Config = Schema.object({
  ...ConfigFields,
  minimalist: ConfigFields.minimalist.volatile(),
  conversationWidth: ConfigFields.conversationWidth.volatile(),
  staminaDebug: ConfigFields.staminaDebug.volatile(),
  paneLayout: ConfigFields.paneLayout.volatile(),
  collapsedProjectFolders: ConfigFields.collapsedProjectFolders.volatile(),
  firstUseTourSeen: ConfigFields.firstUseTourSeen.volatile(),
  cloudTipDismissed: ConfigFields.cloudTipDismissed.volatile(),
  pinnedServers: ConfigFields.pinnedServers.volatile(),
  staminaUpgradeHistory: ConfigFields.staminaUpgradeHistory.volatile(),
})
export function apply(): void {}
