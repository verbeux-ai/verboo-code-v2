/** Trial offers live beside the composer and in one dismissible, accessible app modal. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal, Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  HostObservable,
  InjectFace,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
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
type TrialComposerProps = TrialProps & StaminaModelProps

export interface TrialPromptInjected {
  setTrialPromptBlock(this: void, owner: symbol, reason?: string): void
}

const SEGMENT_COUNT = 10
const TRIAL_MODAL_MOTION = { durationMs: 360, closing: false }

function exhaustedTokens(notice: TrialNotice | undefined): boolean {
  return notice?.source === 'free_tokens' && notice.state === 'ended' && notice.tokensRemaining === 0
}

function useComposerTrial(props: TrialComposerProps) {
  const state = props.useTrial(s => s)
  const plans = props.useProduct(s => s.plans)
  const model = props.useStaminaModel(s => s.current)
  const { group } = selectStaminaForModel(plans, model, undefined)
  const groupId = group?.id ?? undefined
  const paid = groupId !== undefined && state.paidGroupIds?.includes(groupId)
  const block = paid ? undefined : state.inferenceBlocks?.find(item => item.slug === group?.slug)
  const notice = paid ? undefined : groupId !== undefined
    ? (state.allNotices ?? state.notices).find(item => item.groupId === groupId)
    : state.notices[0]
  return { state, groupId, slug: group?.slug, notice, block }
}

/** Keep the draft accessible and offer plans above the disabled send control. */
export function TrialPromptNotice(props: PropsRuntime<'conversation.input.notice'> &
  TrialComposerProps & InjectFace<TrialPromptInjected>) {
  const { groupId, slug, notice, block } = useComposerTrial(props)
  const [owner] = useState(() => Symbol('Verboo trial prompt block'))
  const reason = block?.reason === 'balance' ? props.t('trialBalancePaused')
    : block?.reason === 'exhausted' || (groupId !== undefined && exhaustedTokens(notice))
      ? props.t('trialExhaustedDescription') : undefined
  const { setTrialPromptBlock } = props
  useEffect(() => {
    if (reason === undefined) return
    setTrialPromptBlock(owner, reason)
    return () => { setTrialPromptBlock(owner) }
  }, [owner, reason, setTrialPromptBlock])
  const openTrial = useCallback(() => {
    if (notice === undefined) {
      props.selectPanel('verboo.plan' as MainPanelId)
      return
    }
    props.selectTrialGroup(notice.groupId, slug)
    props.showTrial(true)
  }, [notice, props.selectPanel, props.selectTrialGroup, slug, props.showTrial])
  if (block?.reason !== 'balance') return null
  return (
    <aside className={css.promptNotice} data-verboo-trial-prompt-notice>
      <span role="status">{props.t('trialBalancePaused')}</span>
      <Button variant="primary" onClick={openTrial}>{props.t('trialUpgrade')}</Button>
    </aside>
  )
}

function TrialMeter({ remaining, limit, label }: {
  remaining: number
  limit: number
  label: string
}) {
  const ratio = Math.min(remaining / limit, 1)
  // Keep a visible sliver for a positive balance on the compact composer row.
  const percent = ratio * 100
  const fill = percent > 0 ? Math.max(percent, 0.8) : 0
  return (
    <span className={css.meter} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      {Array.from({ length: SEGMENT_COUNT }, (_, index) => (
        <span key={index} className={css.segment} aria-hidden="true" />
      ))}
      <span
        className={css.fill}
        aria-hidden="true"
        data-verboo-trial-fill
        style={{ clipPath: `inset(0 ${100 - fill}% 0 0)` }}
      >
        {Array.from({ length: SEGMENT_COUNT }, (_, index) => (
          <span key={index} className={css.segment} />
        ))}
      </span>
    </span>
  )
}

/** Quiet, actionable balance notice without a blocking modal while the trial is still valid. */
export function TrialDock(
  props: PropsRuntime<'conversation.composer.dock'> &
    TrialProps &
    StaminaModelProps,
) {
  const { state, groupId, slug, notice, block } = useComposerTrial(props)
  if (!notice && !block) return null
  const balance = block ? { remaining: 0, limit: notice?.tokenLimit || 1 }
    : notice?.source === 'free_tokens' && notice.tokensRemaining !== undefined && notice.tokenLimit !== undefined && notice.tokenLimit > 0
      ? { remaining: notice.state === 'ended' ? 0 : notice.tokensRemaining, limit: notice.tokenLimit }
      : null
  return (
    <aside className={css.dock} data-verboo-trial-notice>
      <Glyph name="sparkles" size={14} />
      <span>
        {props.t(exhaustedTokens(notice) ? 'trialFreeTokensEnded' : notice?.state === 'ended' ? 'trialEnded' : balance ? 'trialFreeBalance' : 'trialEnding')}
      </span>
      {balance && <TrialMeter {...balance} label={props.t('trialFreeBalance')} />}
      {block?.reason !== 'balance' && <button
        onClick={() => {
          props.selectTrialGroup(groupId ?? null, slug)
          props.showTrial()
        }}
      >
        {props.t('trialUpgrade')}
        <Glyph name="arrow-up-right" size={13} />
      </button>}
      {state.stale && (
        <button onClick={props.refreshTrial} aria-label={props.t('trialStale')}>
          <Glyph name="rotate-cw" size={13} />
        </button>
      )}
    </aside>
  )
}

/** Compare available plans and authorize payment only after reviewing a quote. */
export function TrialModal(props: TrialProps) {
  const state = props.useTrial(s => s)
  const product = props.useProduct(s => s)
  const visible = state.open && product.profile !== null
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

  const viewPlans = useCallback(() => {
    trackTrialModalShown(true)
    props.trackTrialModalPlansClicked()
    if (state.notices.length === 0) {
      props.closeTrial()
      props.selectPanel('verboo.plan' as MainPanelId)
      return
    }
    focusPlans.current = true
    setChoosing(true)
  }, [trackTrialModalShown, props.trackTrialModalPlansClicked, state, props.closeTrial, props.selectPanel])
  const confirmCard = useCallback(() => {
    props.confirmTrial('card')
  }, [props.confirmTrial])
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
        onClick={viewPlans}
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
                onClick={confirmCard}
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
