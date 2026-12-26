/** Pay-as-you-go credits: the sidebar balance ball, the Plans card and the composer notice share one way to add more. */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CreditTopupAmounts } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { HostObservable, InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { PageProps } from './contracts.ts'
import type { CreditTopupState } from './credit-topup.ts'
import { creditsAddress, creditsReading, shortUsd, topupText, usdText } from './credits-resource.ts'
import { Glyph } from './Glyph.tsx'
import type { StaminaModelProps } from './stamina-selection.ts'
import { UsageBall, UsageLine, UsageNotice, UsageShare } from './UsageBall.tsx'
import css from './Credits.module.css'

/** Top-up progress and commands shared by every place that offers credits. */
export interface CreditsInjected {
  hooks: { creditTopup: HostObservable<CreditTopupState> }
  refreshCredits(this: void): void
  startCreditTopup(this: void, amountUsd: number): void
  /** Present the payment page of the top-up in progress again. */
  reopenCreditTopup(this: void): void
  openCreditTerms(this: void): void
  /** Return to the amounts; a payment already made still reaches the balance. */
  dismissCreditTopup(this: void): void
  /** Clear a finished result after it was shown; a top-up in progress is kept. */
  acknowledgeCreditTopup(this: void): void
}

/** Account observations and commands of a credits view. */
export type CreditsProps = Pick<PageProps, 't' | 'useProduct' | 'usePreferences' | 'useResource'> & InjectFace<CreditsInjected>

function useCredits({ useProduct, usePreferences, useResource }: CreditsProps) {
  const resource = useResource<'verboo-credits'>(useProduct(creditsAddress))
  const locale = usePreferences(state => state.locale)
  const wallet = resource.value
  return { wallet, reading: wallet && creditsReading(wallet), stale: resource.status === 'failed', locale }
}

/**
 * Show the balance beside the account; an account without credits shows nothing.
 * @param props - account observations, top-up commands and the sidebar layout.
 * @returns the ball and its panel, or null at a zero or unknown balance.
 */
export function CreditsMeter(props: CreditsProps & { wide: boolean }) {
  const { t, wide } = props
  const { wallet, reading, stale, locale } = useCredits(props)
  if (wallet === undefined || reading === undefined || reading.balance === 0) return null
  const amount = usdText(reading.balance, locale)
  const summary = t('creditsRemaining', { amount })
  return <UsageBall kind="credits" wide={wide} title={t('creditsTitle')} label={stale ? `${summary} · ${t('creditsStale')}` : summary}
    number={shortUsd(reading.balance)} remaining={reading.remaining} stale={stale}
    mark={<Glyph name="wallet" />} refreshLabel={t('refresh')} onRefresh={props.refreshCredits}>
    {reading.remaining === undefined ? <UsageLine label={t('creditsBalance')} value={amount} />
      : <UsageShare id="credits" name={t('creditsBalance')} detail={amount} remaining={reading.remaining}>
        {reading.used > 0 && <UsageLine muted label={t('creditsUsed')} value={usdText(reading.used, locale)} />}
      </UsageShare>}
    {stale && <UsageNotice>{t('creditsStale')}</UsageNotice>}
    <CreditAdder {...props} amounts={wallet.topup} locale={locale} />
  </UsageBall>
}

/**
 * Offer credits on the Plans page, with or without a balance.
 * @param props - account observations and top-up commands.
 * @returns the card, or null while the account has no readable wallet.
 */
export function CreditsCard(props: CreditsProps) {
  const { t } = props
  const { wallet, reading, stale, locale } = useCredits(props)
  if (wallet === undefined || reading === undefined) return null
  return <section className={css.card} aria-labelledby="verboo-credits-heading" data-verboo-credits>
    <span className={css.icon}><Glyph name="wallet" size={20} /></span>
    <div className={css.copy}>
      <h2 id="verboo-credits-heading">{t('creditsTitle')}</h2>
      <p>{stale ? t('creditsStale') : t('creditsHint')}</p>
    </div>
    <strong className={css.balance}>{usdText(reading.balance, locale)}</strong>
    <CreditAdder {...props} amounts={wallet.topup} locale={locale} />
  </section>
}

/**
 * Offer more credits when the conversation's model is paid with them and none are left.
 * @param props - account observations, top-up commands and the conversation's model.
 * @returns the notice, or null while the conversation can continue.
 */
export function CreditsDock(props: PropsRuntime<'conversation.composer.dock'> & CreditsProps & StaminaModelProps) {
  const paid = props.useStaminaModel(state => state.current?.provider === 'verboo-credits')
  const { wallet, reading, locale } = useCredits(props)
  if (!paid || wallet === undefined || reading === undefined || reading.balance > 0) return null
  return <aside className={css.dock} data-verboo-credits-notice>
    <span role="status">{props.t('creditsEmpty')}</span>
    <CreditAdder {...props} amounts={wallet.topup} locale={locale} />
  </aside>
}

const results = { paid: 'creditsPaid', unpaid: 'creditsUnpaid', failed: 'creditsFailed' } as const

/** Amounts and the button that opens the payment page; the followed payment takes their place. */
function CreditAdder(props: Omit<CreditsProps, 'useResource'> & { amounts: CreditTopupAmounts; locale: string }) {
  const { t, amounts, locale, dismissCreditTopup, acknowledgeCreditTopup } = props
  const phase = props.useCreditTopup(state => state.phase)
  const [amount, setAmount] = useState(amounts.suggestedUsd)
  const result = phase === 'paid' || phase === 'unpaid' || phase === 'failed' ? results[phase] : undefined
  // A result is read once; the next visit starts from the amounts.
  useEffect(() => result === undefined ? undefined : acknowledgeCreditTopup, [result, acknowledgeCreditTopup])
  if (phase === 'waiting' || phase === 'terms') {
    return <div className={css.adder} data-credit-topup={phase}>
      <p className={css.note} role="status">{t(phase === 'waiting' ? 'creditsWaiting' : 'creditsTerms')}</p>
      <div className={css.actions}>
        <Button size="sm" variant="outline" onClick={phase === 'waiting' ? props.reopenCreditTopup : props.openCreditTerms}>
          {t(phase === 'waiting' ? 'billingContinuePayment' : 'billingOpenTerms')}<Glyph name="arrow-up-right" size={13} />
        </Button>
        <Button size="sm" variant="ghost" onClick={dismissCreditTopup}>{t('creditsOther')}</Button>
      </div>
    </div>
  }
  return <div className={css.adder} data-credit-topup={phase}>
    {result !== undefined && <p className={css.note} role="status">{t(result)}</p>}
    <div className={css.amounts} role="group" aria-label={t('creditsAmounts')}>
      {amounts.presetsUsd.map(preset => <button key={preset} type="button" aria-pressed={preset === amount}
        disabled={phase === 'starting'} onClick={() => { setAmount(preset) }}>{topupText(preset, locale, 'narrowSymbol')}</button>)}
    </div>
    <Button size="sm" variant="primary" className={css.add} disabled={phase === 'starting'}
      onClick={() => { props.startCreditTopup(amount) }}>
      {t('creditsAdd', { amount: topupText(amount, locale, 'symbol') })}<Glyph name="arrow-up-right" size={13} />
    </Button>
  </div>
}
