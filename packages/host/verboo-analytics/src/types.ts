import type { Branded } from '@deepseek-ai/dsh-brand'

/** Opaque server-issued identity for a product consent scope. */
export type ProductAnalyticsSubject = Branded<'ProductAnalyticsSubject'>

/** Explicit product measurement; these values never contain editor content. */
export type ProductDecision = 'unknown' | 'granted' | 'denied'

/** Preference confirmed by the collector for the current identity. */
export interface ProductConsent {
  subjectId: ProductAnalyticsSubject
  decision: ProductDecision
  revision: number
  policyVersion: 1
  decidedAt: string
  expiresAt: string
  enabled: boolean
  /** Signed order reference returned before a product action. */
  referenceProof?: string | undefined
}

/** Safe preference and delivery state available to local product UI. */
export interface ProductAnalyticsStatus {
  consent: ProductConsent | null
  pending: number
  lost: number
  failure: 'none' | 'unavailable' | 'storage' | 'rejected'
}

/** Surfaces assigned by the application composition, never inferred from a UA. */
export type ProductSurface = 'desktop' | 'cli' | 'dashboard'

/** Fixed feature dimensions; tool names, arguments and URLs are excluded. */
export const PRODUCT_FEATURES = [
  'conversation', 'model_switch', 'tool', 'browser', 'mcp', 'plan', 'goal', 'checkout', 'pane_split_right', 'pane_split_down', 'stop_button', 'project_add',
  'message_enter', 'message_button', 'message_queue_enter', 'message_queue_button', 'message_steer_enter', 'message_steer_button',
  'preference_busy_queue', 'preference_busy_steer', 'model_choice', 'queue_steer_button',
  'preference_coding_tools_on', 'preference_coding_tools_off',
  'preference_preset_cordis', 'preference_preset_ptc', 'preference_preset_minimal', 'preference_preset_standard', 'preference_preset_other',
  'preference_theme_light', 'preference_theme_dark', 'preference_theme_system', 'preference_minimalist_on', 'preference_minimalist_off',
  'preference_language_en', 'preference_language_pt', 'preference_language_zh', 'preference_language_ja',
  'preference_language_es', 'preference_language_fr', 'preference_language_de', 'preference_language_ru', 'preference_language_other',
  'desktop_update_download', 'desktop_update_install', 'desktop_update_error',
  'desktop_response_error', 'desktop_connection_recovered',
  'desktop_trial_modal_tokens_exhausted', 'desktop_trial_modal_trial_ended',
  'desktop_trial_modal_balance_refused', 'desktop_trial_modal_manual',
  'desktop_trial_modal_cta_impression', 'desktop_trial_modal_cta_clicked',
  'desktop_trial_composer_cta_impression', 'desktop_trial_composer_cta_clicked',
  'desktop_stamina_upgrade_impression', 'desktop_stamina_upgrade_clicked',
  'desktop_trial_retry_recovered', 'desktop_trial_retry_exhausted', 'desktop_trial_retry_other_failure', 'desktop_trial_retry_cancelled',
  'desktop_signin_prepare', 'desktop_signin_browser_open', 'desktop_signin_authorization', 'desktop_signin_callback',
  'desktop_startup_recovered_runtime', 'desktop_startup_recovered_timeout', 'desktop_startup_recovered_early_exit',
  'desktop_startup_recovered_profile', 'desktop_startup_recovered_other',
  'desktop_first_use_guide', 'desktop_first_use_task',
  'desktop_first_use_step_project', 'desktop_first_use_step_model', 'desktop_first_use_step_message',
  'desktop_first_use_step_split', 'desktop_first_use_step_tools', 'desktop_first_use_step_connections',
  'desktop_first_use_step_back',
  'terminal_open', 'files_open', 'document_open',
  'attachment_image', 'attachment_file', 'attachment_folder', 'attachment_upload_image', 'attachment_upload_file',
  'attachment_retry_image', 'attachment_retry_file',
  'schedule_create', 'schedule_edit', 'schedule_pause', 'schedule_resume', 'schedule_delete', 'schedule_run',
  'schedule_after', 'schedule_at', 'schedule_every', 'schedule_daily', 'schedule_weekly', 'schedule_cron', 'schedule_rrule', 'schedule_hook',
  'conversation_new', 'conversation_open', 'conversation_search', 'command_submit', 'integration_connect', 'mcp_connect', 'mcp_configure', 'mcp_probe',
] as const

/** Fixed categories accepted for a new product feature event. */
export type ProductFeature = typeof PRODUCT_FEATURES[number]

/** Completed stages of a Connections flow, with the service selected from a fixed vocabulary. */
export const INTEGRATION_FEATURES = ['connection_suggestion_shown', 'integration_connected', 'integration_used'] as const

/** Stages the desktop UI can observe; successful use is observed by the Host. */
export type ProductIntegrationClientFeature = Exclude<typeof INTEGRATION_FEATURES[number], 'integration_used'>

/** Public catalog slugs eligible for reporting individually. */
export const PRODUCT_INTEGRATIONS = [
  'asana', 'clickup', 'discordbot', 'figma', 'github', 'gmail', 'googlecalendar', 'googledocs', 'googledrive', 'googlesheets',
  'hubspot', 'jira', 'linear', 'microsoft_teams', 'notion', 'outlook', 'posthog', 'slack', 'stripe', 'trello', 'custom_mcp', 'other',
] as const

/** Desktop billing UI steps. The server owns payment and subscription facts. */
export const BILLING_FEATURES = [
  'billing_interval_selected', 'billing_plan_selected', 'billing_preview', 'billing_confirm', 'billing_cancelled', 'billing_result',
] as const

/** Allowlisted customer choices with an operation ID independent of any payment or subscription. */
export interface ProductBillingActivity {
  operationId: string
  feature: typeof BILLING_FEATURES[number]
  outcome: 'started' | 'completed' | 'failed' | 'cancelled'
  billingFlow: 'purchase' | 'change'
  fromPlan?: 'lite' | 'pro' | 'max' | 'ultra' | 'other'
  toPlan?: 'lite' | 'pro' | 'max' | 'ultra' | 'other'
  fromInterval?: 'month' | 'quarter' | 'year'
  toInterval: 'month' | 'quarter' | 'year'
  billingStatus?: 'pending' | 'requires_action' | 'scheduled' | 'confirmed' | 'failed' | 'cancelled' | 'unconfirmed'
}

/** Bounded model dimensions from first-party or official account catalogs. */
export interface ProductModelDetails {
  provider: 'verboo' | 'openai' | 'deepseek' | 'other'
  model: string
  effort: 'default' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'other'
  origin?: 'inherited' | 'model_selected' | 'effort_selected'
}

/** Safe result for preference changes; no upstream messages cross Remote. */
export type ProductConsentResult = { ok: true; status: ProductAnalyticsStatus } | { ok: false; code: 'unavailable' | 'storage' | 'account_changed' }

/** Causes approved for operational analytics, independent of displayed text. */
export const PRODUCT_ISSUE_REASONS = [
  'attachment_metadata_mismatch', 'attachment_integrity_failed', 'attachment_missing', 'attachment_read_failed',
  'model_listing_failed', 'stream_interrupted', 'request_timeout', 'trial_accounting_pending',
  'trial_image_limits_exceeded', 'trial_request_too_large', 'trial_exhausted', 'context_window_exceeded', 'model_unavailable',
  'authentication', 'quota', 'rate_limit', 'connection', 'timeout', 'service', 'request', 'empty_response', 'tools',
  'output_limit', 'output_recovery_stopped', 'process_interrupted', 'account_signed_out', 'ui_alert', 'renderer_exception', 'renderer_rejection',
  'update_failed', 'attachment_upload_failed', 'signin_failed', 'connection_failed', 'unclassified',
] as const

/** Bounded reason carried by a visible notice or a renderer failure. */
export type ProductIssueReason = typeof PRODUCT_ISSUE_REASONS[number]

/** Local observation passed to Host; no raw exception detail crosses Remote. */
export type ProductIssue =
  | { kind: 'turn'; sessionId: string; turn: number; reason: ProductIssueReason }
  | { kind: 'interface' | 'renderer'; id: string; reason: ProductIssueReason }
