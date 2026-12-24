/** Inline, dismissible upgrade prompt for a confirmed Stamina exhaustion. */
import { useEffect, useRef, type ComponentProps } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ProductProps } from './contracts.ts'
import type { PaneSnapshot } from './panes/controller.ts'
import { TrialPromptNotice } from './Trial.tsx'
import { Glyph } from './Glyph.tsx'
import { staminaAddress } from './stamina-resource.ts'
import { selectStaminaForModel, type StaminaModelProps } from './stamina-selection.ts'
import { selectStaminaUpgrade, staminaUpgradeRecoveryPercent, type StaminaUpgradeOffer } from './stamina-upgrade.ts'
import styles from './StaminaUpgrade.module.css'

/** A reserved display for one focused conversation and matching offer. */
export interface StaminaUpgradePresentation {
  id: string
  sessionId: SessionId
  key: string
}

/** Session-bound eligibility, recorded cadence and billing actions. */
export interface StaminaUpgradeInjected {
  readonly staminaSession: SessionId
  hooks: {
    staminaPanes: HostObservable<PaneSnapshot>
    upgradeSettings: HostObservable<Pick<ConfigFormSnapshot<unknown>, 'revision' | 'writable'>>
    upgradePresentation: HostObservable<StaminaUpgradePresentation | null>
  }
  saveStaminaUpgradeReading(address: string, key: string, groupId: string, percentage: number): void
  observeStaminaUpgrade(id: string): void
  dismissStaminaUpgrade(id: string): void
  openStaminaUpgrade(address: string, key: string, id: string, offer: StaminaUpgradeOffer): void
}

type StaminaUpgradeProps = PropsRuntime<'conversation.input.notice'> & ProductProps & StaminaModelProps & InjectFace<StaminaUpgradeInjected>

/**
 * Show the offer only in the focused Desktop conversation with a live reading.
 * @param props - scoped model, account, offer history and billing actions.
 * @returns an inline offer or no content.
 */
function StaminaUpgrade(props: StaminaUpgradeProps) {
  const { staminaSession, saveStaminaUpgradeReading, observeStaminaUpgrade, dismissStaminaUpgrade } = props
  const focused = props.useStaminaPanes(state => state.references.get(state.layout.focused)?.sessionId === staminaSession)
  const revision = props.useUpgradeSettings(state => state.writable ? state.revision : undefined)
  const address = props.useProduct(staminaAddress)
  const plans = props.useProduct(state => state.plansFailed ? null : state.plans)
  const model = props.useStaminaModel(state => state.current)
  const resource = props.useResource<'verboo-stamina'>(address)
  const { reading } = selectStaminaForModel(plans, model, resource.value)
  const confirmed = resource.status === 'live' && reading !== undefined && !reading.accountingPending ? reading : undefined
  const offer = address === '' || !focused || plans === null || confirmed === undefined
    ? undefined : selectStaminaUpgrade(plans, confirmed.groupId)
  const key = offer === undefined ? undefined : JSON.stringify([address, offer.subscription.id, offer.plan.id])
  const groupId = confirmed?.groupId
  const remaining = confirmed?.remainingPercent
  const presentation = props.useUpgradePresentation(state => state?.sessionId === staminaSession ? state : null)
  const id = presentation?.id
  const visible = presentation !== null && key === presentation.key && remaining !== undefined &&
    remaining < staminaUpgradeRecoveryPercent
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (revision !== undefined && key !== undefined && groupId !== undefined && remaining !== undefined) {
      saveStaminaUpgradeReading(address, key, groupId, remaining)
    }
  }, [address, groupId, key, remaining, revision, saveStaminaUpgradeReading])
  useEffect(() => {
    if (id !== undefined && !visible) dismissStaminaUpgrade(id)
  }, [dismissStaminaUpgrade, id, visible])
  useEffect(() => {
    const element = ref.current
    if (element === null || id === undefined || !visible || typeof IntersectionObserver !== 'function') return
    let intersects = false
    const report = () => {
      if (intersects && document.visibilityState === 'visible') observeStaminaUpgrade(id)
    }
    const observer = new IntersectionObserver((entries) => {
      intersects = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0)
      report()
    })
    observer.observe(element)
    document.addEventListener('visibilitychange', report)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', report)
    }
  }, [id, observeStaminaUpgrade, visible])
  if (!visible || offer === undefined) return null
  return <div className={styles.frame}>
    <div ref={ref} className={styles.card} data-verboo-stamina-upgrade>
      <span className={styles.icon}><Glyph name="sparkles" size={19} /></span>
      <span className={styles.copy}>
        <strong>{props.t('staminaUpgradeTitle')}</strong>
        <span>{props.t('staminaUpgradeDescription')}</span>
      </span>
      <Button variant="primary" className={styles.action}
        onClick={() => { props.openStaminaUpgrade(address, presentation.key, presentation.id, offer) }}>
        {props.t('staminaUpgradeAction', { plan: offer.plan.name })}
        <Glyph name="arrow-right" size={15} />
      </Button>
      <button type="button" className={styles.dismiss} aria-label={props.t('staminaUpgradeDismiss')}
        onClick={() => { dismissStaminaUpgrade(presentation.id) }}><Glyph name="x" size={14} /></button>
    </div>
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
