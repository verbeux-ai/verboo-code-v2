import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { UseSessions } from '@deepseek-ai/dsh-client-ui-session/client'
import type { HeroProps, ProductProps } from './contracts.ts'
import css from './Product.module.css'

/** Introduce a blank conversation. */
export function Hero({ t }: Pick<HeroProps, 't'>) {
  return <div className={css.hero}><h1>{t('homeTitle')}</h1></div>
}

type FirstMessageProps = Pick<PropsRuntime<'conversation.input.dock'>, 'session' | 'input'> & PropsLocale<'verboo'>
  & Pick<ProductProps, 'useProduct'>
  & { useSessionList: UseSessions; fillFirstMessage(this: void, text: string): void }

/** Give a new installation an editable first message. */
export function FirstMessageSuggestion({ session, input, t, useProduct, useSessionList, fillFirstMessage }: FirstMessageProps) {
  const accountReady = useProduct(state => state.profile !== null)
  const newInstallation = useSessionList(list => list.phase === 'ready' && list.ids.every(id => list.byId[id]?.blank))
  if (!accountReady || !newInstallation || !session.blank || input.phase !== 'plain'
    || input.draft.trim() || input.attachmentIds.length > 0) return null
  return <button type="button" className={css.firstMessageSuggestion}
    onClick={() => { fillFirstMessage(t('firstReplySuggestionPrompt')) }}>
    {t('firstReplySuggestionLabel')}
  </button>
}

/** A neutral pulse keeps attention on the answer while it is being prepared. */
export function RunningIndicator() {
  return <span aria-hidden="true" data-verboo-running className={css.runningDot} />
}
