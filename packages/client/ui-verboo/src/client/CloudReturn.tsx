import { useId } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidebarProps } from './contracts.ts'
import { ago } from './ago.ts'
import { Glyph } from './Glyph.tsx'
import product from './Product.module.css'
import css from './Cloud.module.css'

/** Lines that fit without pushing the projects away. */
const LINES = 4

/**
 * List what conversations on servers did while no application was open, what needs an answer first.
 * @param props - what was missed, the conversations of the sidebar, and the commands to open one and to close the list.
 * @returns nothing once everything was seen.
 */
export function CloudReturn({ opened, ...props }: Pick<
  SidebarProps, 'useCloudAbsence' | 'useSessions' | 'useSessionStatus' | 'usePreferences' | 'openSession' | 'seenInCloud' | 't'
> & {
  /** Close the navigation where it covers the conversation. */
  opened: () => void
}) {
  const { t } = props
  const titleId = useId()
  const missed = props.useCloudAbsence(absence => absence)?.conversations ?? []
  const sessions = props.useSessions(state => state.byId)
  const pending = props.useSessionStatus(state => state)
  const locale = props.usePreferences(value => value.locale)
  // A question answered meanwhile asks for nothing, and a deleted conversation has nothing to open.
  const known = missed.flatMap(({ id, state, at }) => {
    const session = sessions[id]
    return session === undefined || state === 'waiting' && pending.get(id)?.pendingInteraction === undefined
      ? [] : [{ id, state, at, title: session.blank ? t('newTask') : session.displayTitle }]
  })
  if (known.length === 0) return null
  const ordered = [...known.filter(one => one.state === 'waiting'), ...known.filter(one => one.state !== 'waiting')]
  const open = (id: SessionId) => {
    props.seenInCloud(id)
    props.openSession(id)
    opened()
  }
  return <section className={css.back} aria-labelledby={titleId} data-verboo-cloud-return>
    <header>
      <h3 id={titleId}>{t('cloudAway')}</h3>
      <button type="button" className={product.iconButton} aria-label={t('close')} onClick={() => { props.seenInCloud(null) }}>
        <Glyph name="x" size={14} />
      </button>
    </header>
    <ul>
      {ordered.slice(0, LINES).map(({ id, state, at, title }) => <li key={id}>
        <button type="button" title={title} data-state={state} onClick={() => { open(id) }}>
          {state === 'waiting' ? <span className={product.sessionWaiting} /> : <Glyph name={state === 'failed' ? 'circle-alert' : 'check'} size={12} />}
          <span className={css.backTitle}>{title}</span>
          <span className={css.backState}>{state === 'finished'
            ? <time dateTime={at}>{ago(at, locale, 'short')}</time> : t(state === 'failed' ? 'cloudAwayFailed' : 'cloudAwayWaiting')}</span>
        </button>
      </li>)}
    </ul>
    {ordered.length > LINES && <p>{t('cloudAwayMore', { count: String(ordered.length - LINES) })}</p>}
  </section>
}
