/** Trial offers live beside the composer and in one dismissible, accessible app modal. */
import { useEffect, useId, useRef, useState } from 'react'
import { Modal, Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  HostObservable,
  InjectFace,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PlanId, TrialNotice } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ProductProps } from './contracts.ts'
import type { ProductSnapshot } from './model.ts'
import type { TrialSnapshot } from './trial-model.ts'
import { Glyph } from './Glyph.tsx'
import {
  selectStaminaForModel,
  type StaminaModelProps,
} from './stamina-selection.ts'
import css from './Trial.module.css'

export interface TrialInjected {
  hooks: { trial: HostObservable<TrialSnapshot> }
  selectTrialGroup(this: void, group: PlanId | null, slug?: string): void
  showTrial(this: void, plans?: boolean): void
  closeTrial(this: void): void
  trackTrialModalShown(this: void, hasPlansCta: boolean): void
  trackTrialModalPlansClicked(this: void): void
  quoteTrial(this: void, plan: PlanId): void
  confirmTrial(this: void, method: 'card'): void
  refreshTrial(this: void): void
  reopenTrial(this: void): void
}
type TrialProps = ProductProps & InjectFace<TrialInjected>
type TrialComposerProps = TrialProps & StaminaModelProps & {
  trialSessionId?: string
  beginTrialComposerCta(this: void): (() => void) | undefined
}

export interface TrialPromptInjected {
  setTrialPromptBlock(this: void, owner: symbol, reason?: string): void
}

const TRIAL_MODAL_MOTION = { durationMs: 360, closing: false }
const TRIAL_GAUGE_ARC = 'M 2.5 17 A 9.5 9.5 0 0 1 21.5 17'

function exhaustedTokens(notice: TrialNotice | undefined): boolean {
  return notice?.source === 'free_tokens' && notice.state === 'ended' && notice.tokensRemaining === 0
}

function useComposerTrial(props: TrialComposerProps) {
  const state = props.useTrial(s => s)
  const plans = props.useProduct(s => s.plans)
  const model = props.useStaminaModel(s => s.current)
  const { group } = selectStaminaForModel(plans, model, undefined)
  const groupId = group?.id ?? undefined
  const hidden = (state.paidGroupIds?.length ?? 0) > 0 || (model !== null && model.provider !== 'deepseek-account')
  const block = hidden ? undefined : state.inferenceBlocks?.find(item => item.slug === group?.slug)
  const notice = hidden ? undefined : groupId !== undefined
    ? (state.allNotices ?? state.notices).find(item => item.groupId === groupId)
    : state.notices[0]
  const reported = state.freeTokenBalance
  const limit = notice?.tokenLimit
  const balance = hidden ? undefined : reported !== undefined && (groupId === undefined || groupId === reported.groupId)
    ? reported
    : notice?.source === 'free_tokens' && notice.tokensRemaining !== undefined && limit !== undefined && limit > 0
      ? { groupId: notice.groupId, tokenLimit: limit, tokensRemaining: notice.tokensRemaining,
        accountingBlocked: false, exhausted: exhaustedTokens(notice), subscriptionId: undefined, hasReservations: false }
      : undefined
  return { state, groupId, slug: group?.slug, notice, block, balance }
}

/** Keep the draft accessible and offer plans above the disabled send control. */
export function TrialPromptNotice(props: PropsRuntime<'conversation.input.notice'> &
  TrialComposerProps & InjectFace<TrialPromptInjected>) {
  const { groupId, slug, notice, block, balance } = useComposerTrial(props)
  const confirmedExhausted = balance?.exhausted === true && balance.tokensRemaining === 0
  const [owner] = useState(() => Symbol('Verboo trial prompt block'))
  const reason = block?.reason === 'balance' ? props.t('trialBalancePaused')
    : block?.reason === 'exhausted' || confirmedExhausted || (groupId !== undefined && exhaustedTokens(notice))
      ? props.t('trialExhaustedDescription') : undefined
  const { setTrialPromptBlock } = props
  useEffect(() => {
    if (reason === undefined) return
    setTrialPromptBlock(owner, reason)
    return () => { setTrialPromptBlock(owner) }
  }, [owner, reason, setTrialPromptBlock])
  if (block?.reason !== 'balance') return null
  return (
    <aside className={css.promptNotice} data-verboo-trial-prompt-notice>
      <span role="status">{props.t('trialBalancePaused')}</span>
      <Button variant="primary" onClick={() => {
        if (notice === undefined) {
          props.selectPanel('verboo.plan' as MainPanelId)
          return
        }
        props.selectTrialGroup(notice.groupId, slug)
        props.showTrial(true)
      }}>{props.t('trialUpgrade')}</Button>
    </aside>
  )
}

function openComposerTrialPlans(props: TrialComposerProps, notice: TrialNotice | undefined, slug: string | undefined) {
  if (notice === undefined || notice.state === 'ending') {
    props.selectPanel('verboo.plan' as MainPanelId)
    return
  }
  props.selectTrialGroup(notice.groupId, slug)
  props.showTrial(true)
}

function useTrialComposerCta(visible: boolean, identity: string | undefined, begin: TrialComposerProps['beginTrialComposerCta']) {
  const observation = useRef<{ identity: string; click: () => void }>()
  useEffect(() => {
    if (!visible || identity === undefined) return
    const observe = () => {
      if (observation.current?.identity === identity || document.visibilityState !== 'visible') return
      const click = begin()
      if (click !== undefined) observation.current = { identity, click }
    }
    observe()
    document.addEventListener('visibilitychange', observe)
    return () => { document.removeEventListener('visibilitychange', observe) }
  }, [visible, identity, begin])
  return () => {
    if (observation.current?.identity === identity) observation.current?.click()
  }
}

/** Compact trial balance disclosure in the composer toolbar. */
export function TrialGauge(props: PropsRuntime<'conversation.input.left'> & TrialComposerProps) {
  const { state, notice, slug, block, balance } = useComposerTrial(props)
  const locale = props.usePreferences(preferences => preferences.locale)
  const panelId = useId()
  const disclosure = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [mode, setMode] = useState<'preview' | 'open' | null>(null)
  const owner = props.useProduct(product => product.profile?.id)
  const readingKey = balance === undefined ? undefined : `${owner}:${balance.subscriptionId ?? balance.groupId}`
  const trackClick = useTrialComposerCta(mode !== null, readingKey, props.beginTrialComposerCta)
  useEffect(() => { setMode(null) }, [readingKey])
  useEffect(() => {
    if (mode === null) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !disclosure.current?.contains(event.target)) setMode(null)
    }
    document.addEventListener('pointerdown', outside)
    return () => { document.removeEventListener('pointerdown', outside) }
  }, [mode])
  if (balance === undefined) return null
  const percent = balance.exhausted || notice?.state === 'ended' ? 0
    : Math.min(100, Math.ceil(100 * balance.tokensRemaining / balance.tokenLimit))
  const formatted = new Intl.NumberFormat(locale, { style: 'percent' }).format(percent / 100)
  const gaugeColor = `color-mix(in srgb, var(--verboo-trial-gauge-full) ${percent}%, var(--verboo-trial-gauge-empty))`
  const pending = block?.reason === 'balance' || balance.accountingBlocked || balance.hasReservations === true
  return (
    <div ref={disclosure} className={css.gauge} data-verboo-trial-gauge
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setMode(value => value ?? 'preview') }}
      onPointerLeave={() => {
        if (!disclosure.current?.contains(document.activeElement)) setMode(value => value === 'preview' ? null : value)
      }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMode(null) }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || mode === null) return
        event.preventDefault()
        event.stopPropagation()
        trigger.current?.focus()
        setMode(null)
      }}
    >
      <button ref={trigger} type="button" className={css.gaugeButton} aria-label={props.t('trialGaugeTitle')}
        aria-expanded={mode !== null} aria-controls={mode === null ? undefined : panelId}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setMode(value => value ?? 'preview') }}
        onClick={() => { setMode(value => value === 'open' ? null : 'open') }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"
          className={css.gaugeGraphic} style={{ color: gaugeColor }}>
          <path d={TRIAL_GAUGE_ARC} stroke="currentColor" strokeWidth="2" className={css.gaugeTrack} />
          <path d={TRIAL_GAUGE_ARC} stroke="currentColor" strokeWidth="2" pathLength="100"
            strokeDasharray="100 100" strokeDashoffset={100 - percent} className={css.gaugeLevel} />
          <g className={css.gaugeNeedle} style={{ transform: `rotate(${percent * 1.8 - 90}deg)` }}>
            <path d="M12 17 V10.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <circle cx="12" cy="17" r="1.2" fill="currentColor" />
          </g>
        </svg>
      </button>
      <span className={css.visuallyHidden} role="meter" aria-label={props.t('trialFreeBalance')}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} />
      {mode !== null && (
        <div className={css.gaugePopover}>
          <div id={panelId} className={css.gaugePanel} role="region" aria-label={props.t('trialGaugeTitle')}>
            <div className={css.gaugeLine}>
              <span>{props.t('trialGaugePercent', { percent: formatted })}</span>
              <span aria-hidden="true">·</span>
              <button type="button" onClick={() => { trackClick(); setMode(null); openComposerTrialPlans(props, notice, slug) }}>
                {props.t('trialViewPlans')}
              </button>
            </div>
            {pending && !balance.exhausted && <span role="status">{props.t('trialGaugePending')}</span>}
            {state.stale && <button type="button" onClick={props.refreshTrial}>{props.t('trialStale')}</button>}
          </div>
        </div>
      )}
    </div>
  )
}

/** Quiet, actionable balance notice without a blocking modal while the trial is still valid. */
export function TrialDock(
  props: PropsRuntime<'conversation.composer.dock'> & TrialComposerProps,
) {
  const { state, groupId, slug, notice, block, balance } = useComposerTrial(props)
  if (balance !== undefined) {
    const remaining = balance.tokensRemaining / balance.tokenLimit
    const stage = balance.exhausted || exhaustedTokens(notice) ? 'exhausted'
      : block?.reason === 'balance' || balance.accountingBlocked || state.stale || notice?.state === 'ended' ? null
        : remaining > 0 && remaining <= 0.5 ? remaining <= 0.1 ? 'low' : 'midpoint'
          : props.trialSessionId !== undefined && props.trialSessionId === state.revisitedSession ? 'revisited' : null
    if (stage !== null) return <TrialConversion key={`${balance.subscriptionId ?? balance.groupId}:${stage}`}
      stage={stage} grant={balance.subscriptionId} onPlans={() => { openComposerTrialPlans(props, notice, slug) }}
      begin={props.beginTrialComposerCta} t={props.t} />
    if (notice?.state !== 'ended') return null
  }
  if (!notice || block?.reason === 'balance') return null
  return (
    <aside className={css.dock} data-verboo-trial-notice>
      <Glyph name="sparkles" size={14} />
      <span>
        {props.t(notice.state === 'ended' ? 'trialEnded' : 'trialEnding')}
      </span>
      <button
        onClick={() => {
          props.selectTrialGroup(groupId ?? null, slug)
          props.showTrial()
        }}
      >
        {props.t('trialUpgrade')}
        <Glyph name="arrow-up-right" size={13} />
      </button>
      {state.stale && (
        <button onClick={props.refreshTrial} aria-label={props.t('trialStale')}>
          <Glyph name="rotate-cw" size={13} />
        </button>
      )}
    </aside>
  )
}

const conversions = {
  midpoint: ['trialMidpointText', 'trialMidpointAction'],
  low: ['trialLowText', 'trialLowAction'],
  revisited: ['trialRevisitedText', 'trialRevisitedAction'],
  exhausted: ['trialExhaustedText', 'trialExhaustedAction'],
} as const

function TrialConversion({ stage, grant, onPlans, begin, t }: {
  stage: keyof typeof conversions
  grant: string | undefined
  onPlans(this: void): void
  begin: TrialComposerProps['beginTrialComposerCta']
  t: TrialProps['t']
}) {
  const key = grant === undefined ? null : `verboo:trial-conversion:${grant}:${stage}`
  const [dismissed, setDismissed] = useState(() => {
    try { return key !== null && sessionStorage.getItem(key) === 'dismissed' } catch { return false }
  })
  const trackClick = useTrialComposerCta(!dismissed, key ?? stage, begin)
  if (dismissed) return null
  const [title, action] = conversions[stage]
  return <aside className={css.conversion} aria-label={t('plansTitle')} data-trial-conversion={stage}>
    <span>{t(title)}</span>
    {stage === 'exhausted'
      ? <Button variant="primary" className={css.exhaustedCta} onClick={() => { trackClick(); onPlans() }}>
        {t(action)}<Glyph name="arrow-right" size={14} />
      </Button>
      : <button type="button" onClick={() => { trackClick(); onPlans() }}>{t(action)}<Glyph name="arrow-right" size={13} /></button>}
    {stage !== 'exhausted' && <button type="button" className={css.dismissConversion} aria-label={t('trialDismissConversion')}
      onClick={() => {
        setDismissed(true)
        try { if (key !== null) sessionStorage.setItem(key, 'dismissed') } catch { /* The local dismissal remains active. */ }
      }}><Glyph name="x" size={14} /></button>}
  </aside>
}

/** Compare available plans and authorize payment only after reviewing a quote. */
export function TrialModal(props: TrialProps) {
  const state = props.useTrial(s => s)
  const product = props.useProduct(s => s)
  const visible = state.open && !state.paidGroupIds?.length && product.profile !== null
  if (!visible || !product.profile) return null
  return (
    <OpenTrialModal
      key={`${product.profile.id}:${state.notices[0]?.id ?? ''}`}
      {...props}
      state={state}
      product={product}
    />
  )
}

function OpenTrialModal({ state, product, ...props }: TrialProps & {
  state: TrialSnapshot
  product: ProductSnapshot
}) {
  const offer = state.offer?.paymentMethod === 'card' ? state.offer : null
  const locale = props.usePreferences(s => s.locale)
  const pending = state.payment?.status === 'completed' ? null : state.payment
  const recovery = pending !== null || state.paying || state.error === 'unconfirmed' || state.error === 'navigation'
  const exhausted = exhaustedTokens(state.notices[0])
  const hasIntro = exhausted || state.balancePaused === true
  const [choosing, setChoosing] = useState(() => state.openToPlans === true || recovery || !hasIntro)
  const [requestedPlanId, setRequestedPlanId] = useState<PlanId | null>(null)
  const intro = !choosing && !recovery && hasIntro
  const { trackTrialModalShown } = props
  useEffect(() => {
    const observeVisibleModal = () => {
      if (document.visibilityState === 'visible') trackTrialModalShown(intro)
    }
    observeVisibleModal()
    document.addEventListener('visibilitychange', observeVisibleModal)
    return () => {
      document.removeEventListener('visibilitychange', observeVisibleModal)
    }
  }, [intro, trackTrialModalShown])
  const planHeading = useRef<HTMLHeadingElement>(null)
  const plans =
    product.plans?.catalog.filter(
      (plan): plan is typeof plan & { priceCents: number; currency: string } => !plan.unavailable
        && plan.interval === 'month' && plan.priceCents !== null && plan.priceCents > 0
        && plan.currency?.toUpperCase() === 'USD',
    ) ?? []
  const sorted = [...plans].sort((a, b) => a.priceCents - b.priceCents)
  const recommended = sorted.find(plan => plan.slug === 'max' || plan.name.toLowerCase() === 'max')
  const defaultPlanId = recommended?.id ?? sorted[0]?.id
  const planToQuote = requestedPlanId ?? defaultPlanId
  const selectedPlanId = offer?.planId ?? planToQuote
  const money = (amount: number, currency: string) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'code',
    }).format(amount / 100)
  const ended = state.notices.some(notice => notice.state === 'ended')
  useEffect(() => {
    if (intro) return
    props.loadPlans()
  }, [intro, props.loadPlans])
  useEffect(() => {
    if (
      !intro &&
      planToQuote &&
      !offer &&
      !state.quoting &&
      state.error === null &&
      !pending
    )
      props.quoteTrial(planToQuote)
  }, [
    intro,
    planToQuote,
    offer,
    state.quoting,
    state.error,
    pending,
    props.quoteTrial,
  ])
  const showConfirmation = state.quoting || offer || pending || state.stale || state.error
  const close = (
    <Button variant="ghost" className={css.close} onClick={props.closeTrial} aria-label={props.t('close')}>
      <Glyph name="x" size={18} />
    </Button>
  )
  const focusPlans = useRef(false)
  useEffect(() => {
    if (!intro && focusPlans.current) {
      focusPlans.current = false
      planHeading.current?.focus()
    }
  }, [intro])

  if (intro) return (
    <Modal
      headless
      open
      onClose={props.closeTrial}
      motion={TRIAL_MODAL_MOTION}
      title={props.t('trialExhaustedTitle')}
      className={`${css.modal} ${css.exhaustedModal}`}
    >
      {close}
      <div className={css.mascotLight} aria-hidden="true">
        <span className={css.mascot} data-verboo-trial-mascot />
      </div>
      <h1 className={css.exhaustedTitle}>{props.t('trialExhaustedTitle')}</h1>
      <p className={css.exhaustedDescription}>{props.t(exhausted ? 'trialExhaustedDescription' : 'trialBalanceIntro')}</p>
      <Button
        variant="primary"
        className={css.choosePlan}
        onClick={() => {
          trackTrialModalShown(true)
          props.trackTrialModalPlansClicked()
          if (state.notices.length === 0) {
            props.closeTrial()
            props.selectPanel('verboo.plan' as MainPanelId)
            return
          }
          focusPlans.current = true
          setChoosing(true)
        }}
      >
        {props.t('trialUpgrade')}
        <Glyph name="arrow-right" size={16} />
      </Button>
      <Button variant="ghost" className={css.later} onClick={props.closeTrial}>
        {props.t('trialLater')}
      </Button>
    </Modal>
  )

  return (
    <Modal
      headless
      open
      onClose={props.closeTrial}
      motion={TRIAL_MODAL_MOTION}
      title={props.t('trialHeadline')}
      className={`${css.modal} ${css.catalogModal}`}
    >
      {close}
      <header className={css.header}>
        <div className={`${css.mascotLight} ${css.catalogMascot}`} aria-hidden="true">
          <span className={css.mascot} />
        </div>
        <div className={css.catalogHeading}>
          <span className={css.eyebrow}>
            {props.t(ended ? 'trialEnded' : state.balancePaused ? 'trialFreeBalance' : 'trialEnding')}
          </span>
          <h1 id="verboo-trial-title" tabIndex={-1} ref={planHeading}>{props.t('trialHeadline')}</h1>
          <p id="verboo-trial-description">{props.t('trialDescription')}</p>
        </div>
      </header>
      <div className={css.plans} aria-label={props.t('plansTitle')}>
        {sorted.map(plan => (
          <button
            type="button"
            key={plan.id}
            className={css.plan}
            data-featured={plan.id === recommended?.id || undefined}
            data-selected={plan.id === selectedPlanId || undefined}
            disabled={state.paying || pending !== null || state.stale}
            onClick={() => {
              setRequestedPlanId(plan.id)
              props.quoteTrial(plan.id)
            }}
            aria-pressed={plan.id === selectedPlanId}
          >
            <div className={css.planHeading}>
              <strong>{plan.name}</strong>
              {plan.id === recommended?.id && (
                <span>{props.t('trialRecommended')}</span>
              )}
              {(plan.slug === 'lite' || plan.name.toLowerCase() === 'lite') && (
                <span className={css.limited}>{props.t('trialLimited')}</span>
              )}
            </div>
            <div className={css.price}>
              {money(plan.priceCents, plan.currency)}
              <small>
                {' '}
                {props.t('monthly')}
              </small>
            </div>
            {plan.description && <p>{plan.description}</p>}
          </button>
        ))}
      </div>
      {plans.length === 0 && !product.loadingPlans && (
        <p role="status">
          {props.t('trialCatalogUnavailable')}{' '}
          <button className={css.textButton} onClick={props.loadPlans}>
            {props.t('retry')}
          </button>
        </p>
      )}
      {showConfirmation && <section className={css.confirmation} aria-live="polite">
        {state.quoting && <p role="status">{props.t('trialQuoting')}</p>}
        {offer && !pending && (
          <>
            <div className={css.total}>
              <strong>{offer.name}</strong>
              <strong>{money(offer.amountMinor, offer.currency)}</strong>
            </div>
            <p>
              {props.t('trialRenewal', {
                price: money(offer.renewalAmountMinor, offer.currency),
                interval: props.t(
                  offer.interval === 'year' ? 'yearly' : 'monthly',
                ),
              })}
            </p>
            {offer.card && (
              <div className={css.card}>
                <Glyph name="credit-card" size={20} />
                <span>
                  {offer.card.brand} ···· {offer.card.last4}
                </span>
              </div>
            )}
            <p>{props.t('trialImmediate')}</p>
            <div className={css.actions}>
              <Button
                variant="primary"
                className={css.primary}
                disabled={
                  state.paying ||
                  state.error === 'unconfirmed' ||
                  state.stale ||
                  state.quoting ||
                  Date.parse(offer.expiresAt) <= Date.now()
                }
                onClick={() => {
                  props.confirmTrial('card')
                }}
              >
                {state.paying
                  ? props.t('trialProcessing')
                  : props.t(
                    offer.card
                      ? 'trialConfirmCard'
                      : 'trialContinueCard',
                    {
                      price: money(offer.amountMinor, offer.currency),
                    },
                  )}
                <Glyph name="arrow-right" size={16} />
              </Button>
            </div>
          </>
        )}
        {pending !== null && (
          <div className={css.pending} role="status">
            <Glyph name="clock-3" size={20} />
            <p>
              {props.t(
                pending.status === 'setup_required'
                  ? 'trialSetupPending'
                  : 'trialPaymentPending',
              )}
            </p>
            <div className={css.actions}>
              {(pending.url || pending.attemptId) && (
                <Button
                  variant="outline"
                  className={css.secondary}
                  onClick={props.reopenTrial}
                >
                  {props.t('trialReopenPayment')}
                </Button>
              )}
              <button className={css.textButton} onClick={props.refreshTrial}>
                {props.t('trialCheckPayment')}
              </button>
            </div>
          </div>
        )}
        {state.stale && (
          <p role="status">
            {props.t('trialStale')}{' '}
            <button className={css.textButton} onClick={props.refreshTrial}>
              {props.t('retry')}
            </button>
          </p>
        )}
        {state.error && (
          <p role="alert">
            {props.t(
              state.error === 'quote'
                ? 'trialQuoteFailed'
                : state.error === 'navigation'
                  ? 'trialNavigationFailed'
                  : state.error === 'payment'
                    ? 'trialPaymentFailed'
                    : 'trialPaymentUnconfirmed',
            )}{' '}
            <button
              className={css.textButton}
              onClick={
                (state.error === 'quote' || state.error === 'payment') && planToQuote
                  ? () => { props.quoteTrial(planToQuote) }
                  : props.refreshTrial
              }
            >
              {props.t('retry')}
            </button>
          </p>
        )}
      </section>}
      <footer className={css.footer}>
        <Button variant="ghost" className={css.later} onClick={props.closeTrial}>
          {props.t('trialLater')}
        </Button>
      </footer>
    </Modal>
  )
}
