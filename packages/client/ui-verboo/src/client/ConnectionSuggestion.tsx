/** Session-scoped offer to open a specific integration in Connections. */
import { useEffect, useRef } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConnectionSuggestion as Suggestion } from './connection-suggestions.ts'
import styles from './Connections.module.css'

/** Values and commands owned by the conversation binding. */
export interface ConnectionSuggestionInjected {
  hooks: { connectionSuggestion: HostObservable<Suggestion | undefined> }
  showConnectionSuggestion(suggestion: Suggestion): void
  openSuggestedConnection(toolkit: string): void
}

/** Render the current verified offer and observe it once it is in view. */
export function ConnectionSuggestion({
  useConnectionSuggestion, showConnectionSuggestion, openSuggestedConnection, t,
}: PropsLocale<'verboo'> & InjectFace<ConnectionSuggestionInjected>) {
  const suggestion = useConnectionSuggestion(value => value)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const element = ref.current
    if (element === null || suggestion === undefined || typeof IntersectionObserver !== 'function') return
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
  if (suggestion === undefined) return null
  return <aside ref={ref} className={styles.contextSuggestion} data-verboo-connection-suggestion>
    <span>{t('connectionSuggestion', { name: suggestion.name })}</span>
    <Button variant="outline" size="sm" onClick={() => openSuggestedConnection(suggestion.toolkit)}>
      {t('openConnectionsSuggestion')}
    </Button>
  </aside>
}
