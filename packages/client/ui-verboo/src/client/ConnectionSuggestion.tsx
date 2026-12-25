/** An integration offer anchored to the assistant turn that requested it. */
import { useEffect, useId, useRef } from 'react'
import type { Connections } from '@deepseek-ai/dsh-api-verboo-product/types'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConnectionSuggestion as Suggestion } from './connection-suggestions.ts'
import { Glyph } from './Glyph.tsx'
import { ServiceIcon } from './ServiceIcon.tsx'
import styles from './ConnectionSuggestion.module.css'

/** Values and commands owned by the conversation binding. */
export interface ConnectionSuggestionInjected {
  hooks: {
    connectionSuggestion: HostObservable<Suggestion | undefined>
    connectionCatalog: HostObservable<{ connections: Connections | null }>
  }
  loadConnectionCatalog(): void
  showConnectionSuggestion(suggestion: Suggestion): void
  openSuggestedConnection(toolkit: string): void
}

type SuggestionView = InjectFace<ConnectionSuggestionInjected> & PropsLocale<'verboo'>
type SuggestionTurn = Pick<PropsRuntime<'conversation.chat.turnTail'>['turn'], 'turn'>

/** Render the current verified offer and observe it once it is in view. */
export function ConnectionSuggestion({ turn, useConnectionSuggestion, ...view }: SuggestionView & { turn: SuggestionTurn }) {
  const suggestion = useConnectionSuggestion(value => value?.turn === turn.turn ? value : undefined)
  return suggestion === undefined ? null : <SuggestionCard suggestion={suggestion} {...view} />
}

function SuggestionCard({
  suggestion, useConnectionCatalog, loadConnectionCatalog, showConnectionSuggestion, openSuggestedConnection, t,
}: Omit<SuggestionView, 'useConnectionSuggestion'> & { suggestion: Suggestion }) {
  const logo = useConnectionCatalog(state => state.connections?.toolkits.find(toolkit => toolkit.slug === suggestion.toolkit)?.logo)
  const descriptionId = useId()
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    loadConnectionCatalog()
  }, [loadConnectionCatalog])
  useEffect(() => {
    const element = ref.current
    if (element === null || typeof IntersectionObserver !== 'function') return
    let visible = false
    const report = () => {
      if (visible && element.isConnected && document.visibilityState === 'visible') showConnectionSuggestion(suggestion)
    }
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some(entry => entry.target === element && entry.isIntersecting && entry.intersectionRatio > 0)
      report()
    })
    observer.observe(element)
    document.addEventListener('visibilitychange', report)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', report)
    }
  }, [showConnectionSuggestion, suggestion])
  const title = t('connectionSuggestion', { name: suggestion.name })
  return (
    <button
      ref={ref}
      type="button"
      className={styles.card}
      data-verboo-connection-suggestion
      aria-label={title}
      aria-describedby={descriptionId}
      onClick={() => { openSuggestedConnection(suggestion.toolkit) }}
    >
      <ServiceIcon slug={suggestion.toolkit} logo={logo} className={styles.icon} />
      <span className={styles.copy}>
        <span className={styles.title}>{title}</span>
        <span id={descriptionId} className={styles.description}>{t('connectionSuggestionDescription')}</span>
      </span>
      <Glyph name="chevron-right" className={styles.chevron} size={16} />
    </button>
  )
}
