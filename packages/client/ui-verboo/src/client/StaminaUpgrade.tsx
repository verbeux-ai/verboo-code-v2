/** Inline, dismissible upgrade prompt for a low confirmed Stamina balance. */
import { useEffect, useRef, type ComponentProps } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ProductProps } from './contracts.ts'
import type { PaneSnapshot } from './panes/controller.ts'
import { TrialPromptNotice } from './Trial.tsx'
import { Glyph } from './Glyph.tsx'
import { staminaAddress } from './stamina-resource.ts'
import { selectStaminaForModel, type StaminaModelProps } from './stamina-selection.ts'
import { selectStaminaUpgrade, type StaminaUpgradeOffer } from './stamina-upgrade.ts'
import styles from './StaminaUpgrade.module.css'

/** Session-bound pane eligibility, dismissal and upgrade actions. */
export interface StaminaUpgradeInjected {
  readonly staminaSession: SessionId
  readonly upgradeRemainingPercent: number
  hooks: {
    staminaPanes: HostObservable<PaneSnapshot>
    dismissedStaminaUpgrades: HostObservable<ReadonlySet<string>>
  }
  observeStaminaUpgrade(offerKey: string): void
  dismissStaminaUpgrade(offerKey: string): void
  openStaminaUpgrade(address: string, offerKey: string, offer: StaminaUpgradeOffer): void
}

type StaminaUpgradeProps = PropsRuntime<'conversation.input.notice'> & ProductProps & StaminaModelProps & InjectFace<StaminaUpgradeInjected>

/**
 * Show the offer only in the focused Desktop conversation with a live reading.
 * @param props - scoped model, account, Stamina threshold and billing actions.
 * @returns an inline offer or no content.
 */
function StaminaUpgrade(props: StaminaUpgradeProps) {
  const { staminaSession, upgradeRemainingPercent, observeStaminaUpgrade } = props
  const focused = props.useStaminaPanes(state => state.references.get(state.layout.focused)?.sessionId === staminaSession)
  const address = props.useProduct(staminaAddress)
  const plans = props.useProduct(state => state.plansFailed ? null : state.plans)
  const model = props.useStaminaModel(state => state.current)
  const resource = props.useResource<'verboo-stamina'>(address)
  const { reading } = selectStaminaForModel(plans, model, resource.value)
  const offer = address === '' || !focused || plans === null || resource.status !== 'live' || reading === undefined ||
    reading.accountingPending || reading.remainingPercent > upgradeRemainingPercent ? undefined
    : selectStaminaUpgrade(plans, reading.groupId)
  const offerKey = offer === undefined ? undefined : JSON.stringify([address, offer.subscription.id, offer.plan.id])
  const dismissed = props.useDismissedStaminaUpgrades(state => offerKey !== undefined && state.has(offerKey))
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (element === null || offerKey === undefined || dismissed || typeof IntersectionObserver !== 'function') return
    let visible = false
    const report = () => {
      if (visible && document.visibilityState === 'visible') observeStaminaUpgrade(offerKey)
    }
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0)
      report()
    })
    observer.observe(element)
    document.addEventListener('visibilitychange', report)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', report)
    }
  }, [dismissed, observeStaminaUpgrade, offerKey])
  if (offer === undefined || offerKey === undefined || dismissed) return null
  return <div ref={ref} className={styles.card} data-verboo-stamina-upgrade>
    <span className={styles.icon}><Glyph name="gauge" size={16} /></span>
    <span className={styles.copy}>
      <strong>{props.t('staminaUpgradeTitle')}</strong>
      <span>{props.t('staminaUpgradeDescription')}</span>
    </span>
    <Button variant="outline" size="sm" onClick={() => props.openStaminaUpgrade(address, offerKey, offer)}>
      {props.t('staminaUpgradeAction', { plan: offer.plan.name })}
    </Button>
    <button type="button" className={styles.dismiss} aria-label={props.t('staminaUpgradeDismiss')}
      onClick={() => props.dismissStaminaUpgrade(offerKey)}><Glyph name="x" size={14} /></button>
  </div>
}

/**
 * Retain the trial notice while sharing the placement above the Desktop composer.
 * @param props - trial and paid Stamina notice bindings for this conversation.
 * @returns the applicable notices for the selected account and model.
 */
export function DesktopComposerNotice(props: ComponentProps<typeof TrialPromptNotice> & StaminaUpgradeProps) {
  return <>
    <TrialPromptNotice {...props} />
    <StaminaUpgrade {...props} />
  </>
}
