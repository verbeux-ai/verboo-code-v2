/** Account-scoped observations of explicit billing actions. Payment facts stay on the server. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { ProductBillingActivity } from '@deepseek-ai/dsh-host-verboo-analytics/types'
import type { BillingInterval, Plan, Subscription } from '@deepseek-ai/dsh-api-verboo-product/types'

type Activity = ProductBillingActivity
type Status = NonNullable<Activity['billingStatus']>
type Choice = Omit<Activity, 'feature' | 'outcome' | 'billingStatus'>
type Send = (event: Activity) => void
type Interaction = { send: Send; choice: Choice; submitted?: boolean; observed: Set<Status>; resultId?: string }

/** Capture the current grant once per interaction. An absent grant disables observation. */
export type CaptureBilling = () => Send | undefined

function tier(plan: Plan | Subscription): NonNullable<Activity['toPlan']> {
  const name = (plan.slug ?? plan.name).toLowerCase()
  return name === 'lite' || name === 'pro' || name === 'max' || name === 'ultra' ? name : 'other'
}

function statusOf(value: string): Status {
  switch (value) {
    case 'succeeded': case 'reactivated': case 'completed': return 'confirmed'
    case 'requires_action': case 'scheduled': case 'pending': case 'failed': return value
    case 'canceled': case 'cancelled': case 'abandoned': return 'cancelled'
    case 'expired': return 'failed'
    case 'processing': case 'verifying': return 'pending'
    default: return 'unconfirmed'
  }
}

/** Keep a filter choice separate from a visible quote so browsing cannot corrupt its attribution. */
export class BillingJourney {
  private filter: Interaction | undefined
  private active: Interaction | undefined

  /**
   * Create a short-lived observer for one billing surface.
   * @param flow - acquisition or a change to an existing subscription.
   * @param capture - optional account and consent boundary.
   */
  constructor(private readonly flow: Activity['billingFlow'], private readonly capture?: CaptureBilling) {}

  private start(toInterval: BillingInterval): Interaction | undefined {
    try {
      const send = this.capture?.()
      if (send) return { send, choice: { billingFlow: this.flow, toInterval, operationId: randomUUID() }, observed: new Set() }
    } catch (_error) { /* Optional analytics must not interrupt checkout. */ }
    return undefined
  }

  private emit(step: Interaction, feature: Activity['feature'], outcome: Activity['outcome'], status?: Status) {
    try {
      step.send({ ...step.choice, feature, outcome, ...(status && { billingStatus: status }) })
    } catch (_error) { /* A failed observer cannot change the billing flow. */ }
  }

  /**
   * Observe a deliberate catalog filter selection.
   * @param value - the selected catalog period.
   */
  interval(value: string): void {
    if (value !== 'month' && value !== 'quarter' && value !== 'year') return
    this.filter = this.start(value)
    if (this.filter) this.emit(this.filter, 'billing_interval_selected', 'completed')
  }

  /**
   * Observe the selected public tier and billing cycle.
   * @param target - plan chosen by the user.
   * @param interval - validated destination period.
   * @param source - original subscription when the user requests a change.
   */
  select(target: Plan, interval: BillingInterval, source?: Subscription): void {
    this.cancel()
    const step = this.filter?.choice.toInterval === interval ? this.filter : this.start(interval)
    this.filter = undefined
    this.active = step
    if (!step) return
    step.choice.toPlan = tier(target)
    if (source) {
      step.choice.fromPlan = tier(source)
      if (source.billing) {
        step.choice.fromInterval = source.billing.interval
        if (source.billing.interval !== interval) this.emit(step, 'billing_interval_selected', 'completed')
      }
    }
    this.emit(step, 'billing_plan_selected', 'completed')
  }

  /**
   * Observe the preview as presented. An unavailable quote ends this interaction.
   * @param ok - whether the application received a usable quote.
   */
  preview(ok: boolean): void {
    if (this.active) this.emit(this.active, 'billing_preview', ok ? 'completed' : 'failed')
    if (!ok) this.active = undefined
  }

  /** Mark the explicit submission independently of the eventual server result. */
  confirm(): void {
    if (!this.active || this.active.submitted) return
    this.active.submitted = true
    this.emit(this.active, 'billing_confirm', 'started')
  }

  /**
   * Correlate live status transitions in memory without sending the underlying identifiers.
   * @param status - latest server observation.
   * @param id - local correlation for an ongoing operation.
   * @param replaces - checkout request that the server reconciled to an attempt.
   */
  result(status: string, id?: string, replaces?: string): void {
    const step = this.active
    if (!step?.submitted || (id && step.resultId && id !== step.resultId && replaces !== step.resultId)) return
    if (id) step.resultId = id
    const value = statusOf(status)
    if (step.observed.has(value)) return
    step.observed.add(value)
    const outcome = value === 'cancelled' || value === 'failed' ? value :
      value === 'scheduled' || value === 'confirmed' ? 'completed' : 'started'
    this.emit(step, 'billing_result', outcome, value)
    if (value === 'confirmed' || value === 'failed' || value === 'cancelled') this.active = undefined
  }

  /** Report an unavailable preview or an unresolved submission, without mislabelling a failed link opener. */
  interrupted(): void {
    if (this.active?.submitted) {
      if (!this.active.resultId) this.result('unconfirmed')
    } else this.preview(false)
  }

  /**
   * Distinguish a dismissed preview from a submitted operation.
   * @param abandon - true when the user explicitly requests to end a provider checkout.
   */
  cancel(abandon = false): void {
    if (!this.active || (this.active.submitted && !abandon)) return
    this.emit(this.active, 'billing_cancelled', 'cancelled')
    if (!abandon) this.active = undefined
  }

  /** Drop the grant and all transient correlations on account change or disposal. */
  reset(): void {
    this.filter = undefined
    this.active = undefined
  }
}
