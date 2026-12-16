/** Product settings keep refresh budgets static and diagnostics live on the Host. */
import type { Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { ConfigFields, type Config as BrowserConfig } from './config.ts'

/** Settings synchronized to the client as read-only references. */
export type Config = { [Key in keyof BrowserConfig]-?: Volatile<NonNullable<BrowserConfig[Key]>> }

/** Host schema supplies the defaults and validation for client settings. */
export const Config = Schema.object({
  minimumPaneWidth: ConfigFields.minimumPaneWidth.volatile(),
  minimumPaneHeight: ConfigFields.minimumPaneHeight.volatile(),
  refreshIntervalMs: ConfigFields.refreshIntervalMs.volatile(),
  staminaRefreshIntervalMs: ConfigFields.staminaRefreshIntervalMs.volatile(),
  usageWindowsRefreshIntervalMs: ConfigFields.usageWindowsRefreshIntervalMs.volatile(),
  handoffTimeoutMs: ConfigFields.handoffTimeoutMs.volatile(),
  minimalist: ConfigFields.minimalist.volatile(),
  conversationWidth: ConfigFields.conversationWidth.volatile(),
  staminaDebug: ConfigFields.staminaDebug.volatile(),
  paneLayout: ConfigFields.paneLayout.volatile(),
  collapsedProjectFolders: ConfigFields.collapsedProjectFolders.volatile(),
  firstUseTourSeen: ConfigFields.firstUseTourSeen.volatile(),
})
export function apply(): void {}
