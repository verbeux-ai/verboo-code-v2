import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { copiedPercent, type CloudMode, type CloudSnapshot } from './cloud.ts'
import type { Key } from './locales.ts'
import { Glyph } from './Glyph.tsx'
import product from './Product.module.css'
import css from './Cloud.module.css'

/** Where the focused project works, with the commands that change it. */
export interface CloudToggleInjected {
  hooks: { cloud: HostObservable<CloudSnapshot> }
  toggleCloud: CloudMode['toggle']
  openCloud: CloudMode['details']
}

/** Names of what a server is doing before it can work. */
const waits = {
  connecting: 'cloudConnecting',
  preparing: 'cloudPreparing',
  starting: 'cloudStarting',
  reinstalling: 'cloudReinstalling',
  server_stopped: 'cloudStarting',
  server_unreachable: 'cloudConnecting',
} as const satisfies Partial<Record<CloudSnapshot['state'], Key>>

/** Names of states that do not end by themselves soon. */
const stills = {
  server_stopped: 'cloudStopped',
  server_suspended: 'cloudStopped',
  server_unverified: 'cloudUnavailable',
  unavailable: 'cloudUnavailable',
} as const satisfies Partial<Record<CloudSnapshot['state'], Key>>

/**
 * Tell how much of the project was copied, which never goes back during a change of side.
 * @param cloud - what the window knows about the project.
 * @returns whole percentage, or undefined when nothing is being copied.
 */
export function shownPercent({ place, change }: CloudSnapshot): number | undefined {
  const percent = copiedPercent(place)
  return percent === undefined ? undefined : Math.max(percent, change?.copied ?? 0)
}

/**
 * Name the copy in progress with its percentage.
 * @param cloud - what the window knows about the project.
 * @param t - localized copy.
 * @returns the text, or undefined when nothing is being copied.
 */
export function copyingLabel(cloud: CloudSnapshot, t: PropsLocale<'verboo'>['t']): string | undefined {
  const percent = shownPercent(cloud)
  return percent === undefined ? undefined : t(cloud.place?.files?.step === 'receiving' ? 'cloudReceiving' : 'cloudSending', { percent })
}

/**
 * Count what the user should look at in the files of the project.
 * @param cloud - what the window knows about the project.
 * @returns conflicts, files that were not copied, and a folder that was lost.
 */
export function attentionOf(cloud: CloudSnapshot): number {
  const files = cloud.place?.files
  if (files == null) return 0
  return files.conflicts.length + files.problems.length + files.more + (files.state === 'emptied' || files.state === 'missing' ? 1 : 0)
}

/** States of a server that lost the connection. */
const lost = new Set<CloudSnapshot['state']>(['connecting', 'server_unreachable'])

/**
 * Name what a server is doing before a change can go on. A copy that already began waits for a server that is off, which nobody turns on.
 * @param cloud - what the window knows about the project.
 * @returns the copy key, or undefined when nothing waits for the server.
 */
export function serverWait({ change, state, place }: CloudSnapshot): Key | undefined {
  if (change === null || change.server === null) return undefined
  if (place?.going == null) return (waits as Partial<Record<CloudSnapshot['state'], Key>>)[state]
  if (lost.has(state) || state === 'ready' && place.files?.state === 'connecting') return 'cloudReconnecting'
  return ({ ...waits, ...change.started ? {} : stills } as Partial<Record<CloudSnapshot['state'], Key>>)[state]
}

function labelOf(cloud: CloudSnapshot, t: PropsLocale<'verboo'>['t']): { label: string; busy: boolean } {
  const { change, state } = cloud
  if (change !== null) {
    if (change.waiting) return { label: t('cloudWaiting'), busy: true }
    const wait = serverWait(cloud)
    const copying = copyingLabel(cloud, t)
    // Files go through a connection of their own, so a copy that began may go on without the other one.
    if (copying !== undefined && (wait === undefined || cloud.place?.going != null)) return { label: copying, busy: true }
    return { label: t(wait ?? 'cloudChanging'), busy: wait !== 'cloudStopped' && wait !== 'cloudUnavailable' }
  }
  if (cloud.place?.away !== true || state === 'ready') return { label: t('cloudMode'), busy: false }
  const still = (stills as Partial<Record<CloudSnapshot['state'], Key>>)[state]
  return { label: t(still ?? 'cloudReconnecting'), busy: still === undefined }
}

/**
 * Turn the cloud on or off for the project of the focused conversation.
 * @param props - the project and its commands.
 * @returns nothing for accounts without a server.
 */
export function CloudToggle({ useCloud, toggleCloud, openCloud, t }: InjectFace<CloudToggleInjected> & PropsLocale<'verboo'>) {
  const cloud = useCloud(value => value)
  const { place, change } = cloud
  if (!cloud.available || cloud.project === null || cloud.servers.length === 0 && place?.away !== true) return null
  const { label, busy } = labelOf(cloud, t)
  const attention = attentionOf(cloud)
  const details = attention > 0 ? t('cloudAttention', { count: attention }) : t('cloudDetails')
  return <div className={css.toggle} data-verboo-cloud={place?.away === true ? 'server' : 'computer'}>
    <Tooltip label={t(change !== null ? 'cloudProgress' : place?.away === true ? 'cloudTurnOff' : 'cloudTurnOn')} portal>
      <button type="button" className={css.side} aria-pressed={change === null ? place?.away === true : change.server !== null}
        aria-busy={busy} onClick={toggleCloud}>
        <Glyph name={busy ? 'loader-circle' : 'cloud'} size={16} className={busy ? product.spin : undefined} />
        <span aria-live="polite">{label}</span>
      </button>
    </Tooltip>
    {(place !== null || cloud.servers.length > 1) && <Tooltip label={details} portal>
      <button type="button" className={css.more} aria-label={details} data-attention={attention > 0 || undefined} onClick={openCloud}>
        <Glyph name={attention > 0 ? 'triangle-alert' : 'chevron-down'} size={14} />
      </button>
    </Tooltip>}
  </div>
}
