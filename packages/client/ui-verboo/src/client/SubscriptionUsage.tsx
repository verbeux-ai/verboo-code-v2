/**
 * The composer's external-subscription reading: a pill that appears only once
 * the reading matters, and a panel holding the detail behind it.
 *
 * The healthy window stays silent, so the dock keeps its resting height and the
 * composer is not turned into a dashboard. Purple is the Verboo plan's accent
 * and never appears here: this reading belongs to an external subscription, and
 * the two must not read as the same control.
 */
import { Fragment, useState } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ProductProps } from './contracts.ts'
import { CODEX_PROVIDER, resetText, subscriptionUsageAddress, subscriptionUsageState, subscriptionUsageVisible } from './subscription-usage-resource.ts'
import type { StaminaModelProps } from './stamina-selection.ts'
import css from './SubscriptionUsage.module.css'

/** The account identity the reading is addressed by, plus the accepted route. */
export type SubscriptionUsageProps = ProductProps & StaminaModelProps & {
  /** Product snapshot hook carrying the credential revision the address is built from. */
  readonly useSubscriptionUsageAddress: ProductProps['useProduct']
}

/**
 * @param props - the reading, its freshness, the accepted provider, and the locale seat.
 * @returns the pill and its panel, or null while the reading is not worth showing.
 */
export function SubscriptionUsage(props: PropsRuntime<'conversation.composer.dock'> & SubscriptionUsageProps) {
  const [open, setOpen] = useState(false)
  const address = props.useSubscriptionUsageAddress(subscriptionUsageAddress)
  const model = props.useStaminaModel(state => state.current)
  const resource = props.useResource<'verboo-subscription-usage'>(address)
  const locale = props.usePreferences(state => state.locale)
  const usage = resource.value
  // Only the external subscription's own route carries this reading; a Verboo
  // model leaves the dock untouched rather than showing a borrowed number.
  if (model?.provider !== CODEX_PROVIDER || usage === undefined) return null
  const stale = resource.status === 'failed'
  const state = subscriptionUsageState(usage)
  if (!subscriptionUsageVisible(state)) return null
  const plan = usage.planType == null ? props.t('subscription.plan') : props.t('subscription.planNamed', { plan: usage.planType })
  const reset = resetText(usage.resetAfterSeconds, locale)
  const label = state === 'unlimited'
    ? props.t('subscription.unlimited', { plan })
    : state === 'exhausted'
      ? props.t('subscription.exhausted', { plan })
      : props.t('subscription.used', { plan, percent: String(Math.round(usage.usedPercent)) })
  return (
    <span className={css.host} data-verboo-subscription-usage data-state={state} data-stale={stale || undefined}>
      <button
        type="button"
        className={css.pill}
        aria-expanded={open}
        onClick={() => { setOpen(current => !current) }}
      >
        <span className={css.dot} aria-hidden="true" />
        <span className={css.text}>{label}</span>
        {state === 'warn' && reset !== undefined && <span className={css.reset}>{reset}</span>}
      </button>
      {open && (
        <Fragment>
          <span className={css.scrim} role="presentation" onClick={() => { setOpen(false) }} />
          <div className={css.panel} role="dialog" aria-label={plan}>
            <p className={css.heading}>{label}</p>
            <dl className={css.rows}>
              {usage.resetAfterSeconds != null && (
                <Fragment>
                  <dt>{props.t('subscription.resetsIn')}</dt>
                  <dd>{reset ?? props.t('subscription.unknown')}</dd>
                </Fragment>
              )}
              {usage.credits != null && (
                <Fragment>
                  <dt>{props.t('subscription.credits')}</dt>
                  <dd>{String(usage.credits)}</dd>
                </Fragment>
              )}
              <dt>{props.t('subscription.asOf')}</dt>
              <dd>{new Date(usage.asOf).toLocaleTimeString(locale)}</dd>
            </dl>
            {stale && <p className={css.stale}>{props.t('subscription.stale')}</p>}
          </div>
        </Fragment>
      )}
    </span>
  )
}
