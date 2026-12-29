/** Browser-safe classification of fixed Desktop diagnostics. */
import type { ProductIssueReason } from './types.ts'

const issueCodes = new Map<string, ProductIssueReason>([
  ['MODEL_LISTING_FAILED', 'model_listing_failed'],
  ['VERBOO_TRIAL_BALANCE', 'trial_request_too_large'], ['VERBOO_TRIAL_IMAGE_LIMITS_EXCEEDED', 'trial_image_limits_exceeded'],
  ['VERBOO_TRIAL_IMAGE_COUNT_BEFORE_SEND', 'trial_image_limits_exceeded'],
  ['VERBOO_TRIAL_EXHAUSTED', 'trial_exhausted'], ['CONTEXT_WINDOW_EXCEEDED', 'context_window_exceeded'],
  ['UNKNOWN_MODEL', 'model_unavailable'], ['UNSUPPORTED_MODEL', 'model_unavailable'], ['MODEL_UNSUPPORTED', 'model_unavailable'],
  ['VERBOO_TRIAL_ACCOUNTING_PENDING', 'trial_accounting_pending'], ['VERBOO_TRIAL_PLAN_ALTERNATIVE', 'trial_accounting_pending'],
  ['ATTACHMENT_NOT_FOUND', 'attachment_missing'], ['ATTACHMENT_READ_FAILED', 'attachment_read_failed'],
  ['ATTACHMENT_CORRUPT', 'attachment_integrity_failed'], ['ATTACHMENT_METADATA_MISMATCH', 'attachment_metadata_mismatch'],
  ['VERBOO_STREAM_RECOVERY_TOOL', 'tools'], ['TRIAL_OUTPUT_RECOVERY_TOOL', 'tools'],
  ['INTERRUPTED', 'process_interrupted'], ['ACCOUNT_SIGNED_OUT', 'account_signed_out'],
  ['AUTH', 'authentication'], ['AUTH_FORBIDDEN', 'authentication'], ['ACCOUNT_SIGN_IN_REQUIRED', 'authentication'],
  ['ACCOUNT_REFRESH_FAILED', 'authentication'], ['ACCOUNT_TOKEN_INVALID', 'authentication'], ['INVALID_CREDENTIAL', 'authentication'],
  ['VERBOO_CREDITS_BALANCE', 'quota'], ['VERBOO_CREDITS_KEY_LIMIT', 'quota'], ['VERBOO_CREDITS_TERMS', 'request'],
  ['VERBOO_CREDITS_KEY_REJECTED', 'authentication'], ['VERBOO_CREDITS_UNAVAILABLE', 'service'],
  ['QUOTA', 'quota'], ['ACCOUNT_QUOTA', 'quota'], ['RATE_LIMIT', 'rate_limit'], ['TRANSPORT', 'connection'],
  ['VERBOO_CONNECT_UNAVAILABLE', 'connection'], ['VERBOO_CONNECTION_INTERRUPTED', 'connection'], ['TOOL_BATCH_INTERRUPTED', 'tools'],
  ['STREAM_CLOSED', 'stream_interrupted'], ['TIMEOUT', 'timeout'], ['SERVER', 'service'], ['INVALID_RESPONSE', 'service'],
  ['OUTPUT_RECOVERY_STOPPED', 'output_recovery_stopped'],
  ['OUTPUT_RECOVERY_EMPTY_AFTER_FILE_OPERATION', 'empty_response'],
  ['OUTPUT_RECOVERY_REPEATED_FILE_OPERATION', 'tools'],
  ['MALFORMED_RESPONSE', 'service'], ['VERBOO_TRIAL_RESUME_UNCONFIRMED', 'service'], ['INVALID_REQUEST', 'request'],
  ['VERBOO_TRIAL_IMAGE_NOT_AVAILABLE', 'request'], ['VERBOO_TRIAL_PLAN_UNAVAILABLE', 'request'],
  ['VERBOO_TRIAL_AUTHORIZATION_CONFLICT', 'request'], ['EMPTY_RESPONSE', 'empty_response'], ['TOOL_ACTIVATION_FAILED', 'tools'],
])

const fixedLocalAttachmentFailures = new Map<string, ProductIssueReason>([
  ['Stored attachment metadata does not match its reference.', 'attachment_metadata_mismatch'],
  ['Stored attachment failed integrity verification.', 'attachment_integrity_failed'],
  ['Attachment object is missing.', 'attachment_missing'],
  ['Unable to read image attachment.', 'attachment_read_failed'],
])

const fixedTransportInterruptions = new Set([
  'stream ended without finish_reason',
  'anthropic stream ended before message_stop',
  'openai responses stream ended before a terminal response event',
])

/**
 * Resolve diagnostics locally from a known code or an exact legacy app message.
 * @param code - local failure code, if available.
 * @param message - local display detail, never transmitted.
 * @returns a reason from the fixed vocabulary.
 */
export function productIssueReason(code: string | undefined, message: string): ProductIssueReason {
  if (code === undefined || code === 'UNKNOWN' || code === 'ATTACHMENT_CORRUPT') {
    const attachment = fixedLocalAttachmentFailures.get(message)
    if (attachment !== undefined) return attachment
  }
  if (code === 'MALFORMED_RESPONSE' && message === 'O modelo retornou uma chamada de ferramenta inválida. Tente novamente.') return 'tools'
  if (code?.toLowerCase() === 'request_timeout' ||
    ((code === undefined || code === 'UNKNOWN') && /^(?:Verboo Code: )?request_timeout$/i.test(message.trim()))) return 'request_timeout'
  if ((code === 'PI_AI_ERROR' || code === 'TRANSPORT') && /^stream interrupted[.!]?$/i.test(message.trim())) return 'stream_interrupted'
  if (code === 'TRANSPORT' && fixedTransportInterruptions.has(message.trim().toLowerCase())) return 'stream_interrupted'
  return issueCodes.get(code ?? '') ?? 'unclassified'
}
