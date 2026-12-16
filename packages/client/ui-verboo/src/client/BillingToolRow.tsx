/** Transcript view of the recorded first-party billing tool result. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Glyph } from './Glyph.tsx'
import type { Key } from './locales.ts'
import css from './Plans.module.css'

const titles = {
  verboo_plan_status: 'yourSubscriptions',
  verboo_plan_change_preview: 'billingNewPlan',
  verboo_plan_change_request: 'billingChangePlan',
  verboo_plan_cancel: 'billingCancelSubscription',
  verboo_plan_operation: 'billingConversationOperation',
} as const satisfies Record<string, Key>

/** Tool keys matched by the transcript slot in the Verboo product composition. */
export const billingToolNames = Object.keys(titles)

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null
}

function decode(raw: string | undefined) {
  if (raw === undefined || raw.length > 48_000) return null
  try {
    return record(JSON.parse(raw))
  } catch {
    return null
  }
}

function message(data: Record<string, unknown> | null, t: PropsLocale<'verboo'>['t']): string {
  const operation = record(data?.operation)
  if (operation?.requiresCustomerAction === true) return t('billingConversationPayment')
  switch (operation?.status) {
    case 'scheduled': return t('billingChangeScheduled')
    case 'completed': return t('billingChangeComplete')
    case 'confirmed': return t('billingCancellationConfirmed')
    case 'expired': return t('billingExpired')
    case 'failed': return t('billingChangeFailed')
    case 'cancelled':
    case 'canceled': return t('canceled')
    case 'reconciliation_required': return t('billingReview')
    case 'unconfirmed': return t('billingUnknown')
  }
  if (operation) return t('billingProcessing')
  if (data?.ok === true) return data.operation === null ? t('billingConversationNoOperation') : t('billingConversationReady')
  switch (data?.code) {
    case 'not_approved':
    case 'cancelled': return t('billingConversationDeclined')
    case 'not_allowed':
    case 'not_found': return t('billingNoActions')
    case 'account_changed': return t('billingConversationAccountChanged')
    case 'operation_pending': return t('billingProcessing')
    case 'quote_changed': return t('billingExpired')
    case 'terms_required': return t('billingTermsRequired')
    default: return t('billingUnavailable')
  }
}

/**
 * Show localized progress and outcomes from the normal tool transcript without exposing raw input or output.
 * @param props - projected call stage and current locale.
 * @returns the compact billing row, including its pending and failure states.
 */
export function BillingToolRow({ toolName, phase, block, t }: ToolCallViewProps & PropsLocale<'verboo'>) {
  const title = titles[toolName as keyof typeof titles]
  const settled = phase === 'result'
  const text = settled ? block.content.find(item => item.type === 'text')?.text : undefined
  const detail = settled ? message(decode(text), t) : t('loading')
  return <div className={css.billingToolRow} data-tool={toolName} data-state={settled ? 'settled' : 'pending'}>
    <Glyph name="credit-card" size={15} />
    <span><strong>{t(title)}</strong><span>{detail}</span></span>
  </div>
}
