import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { copiedPercent, type CloudSnapshot } from './cloud.ts'
import type { SidebarProps } from './contracts.ts'
import type { Key } from './locales.ts'
import { Glyph } from './Glyph.tsx'
import product from './Product.module.css'
import css from './Cloud.module.css'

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
  if (place?.going !== true) return (waits as Partial<Record<CloudSnapshot['state'], Key>>)[state]
  if (lost.has(state) || state === 'ready' && place.files?.state === 'connecting') return 'cloudReconnecting'
  return ({ ...waits, ...change.started ? {} : stills } as Partial<Record<CloudSnapshot['state'], Key>>)[state]
}

function stageOf(cloud: CloudSnapshot, t: PropsLocale<'verboo'>['t']): { label: string; busy: boolean; percent?: number | undefined } {
  const { change, state } = cloud
  if (change !== null) {
    if (change.waiting) return { label: t('cloudWaiting'), busy: true }
    const wait = serverWait(cloud)
    const copying = copyingLabel(cloud, t)
    // Files go through a connection of their own, so a copy that began may go on without the other one.
    if (copying !== undefined && (wait === undefined || cloud.place?.going === true)) {
      return { label: copying, busy: true, percent: shownPercent(cloud) }
    }
    return { label: t(wait ?? 'cloudChanging'), busy: wait !== 'cloudStopped' && wait !== 'cloudUnavailable' }
  }
  if (cloud.place?.away !== true) return { label: t('cloudTurnOn'), busy: false }
  if (state === 'ready') return { label: t('cloudTurnOff'), busy: false }
  const still = (stills as Partial<Record<CloudSnapshot['state'], Key>>)[state]
  return { label: t(still ?? 'cloudReconnecting'), busy: still === undefined }
}

/**
 * Turn the cloud on or off for one project, beside its name.
 * @param props - the project, what the window knows about it and its commands.
 * @returns nothing for accounts without an active server.
 */
export function CloudToggle({ path, title, useProjectCloud, toggleCloud, openCloud, t }:
  Pick<SidebarProps, 'useProjectCloud' | 'toggleCloud' | 'openCloud' | 't'> & { path: string; title: string }) {
  const cloud = useProjectCloud(path)
  if (cloud?.offered !== true) return null
  const { place, change } = cloud
  const { label, busy, percent } = stageOf(cloud, t)
  const attention = attentionOf(cloud)
  const files = t('cloudAttention', { count: attention })
  return <>
    {attention > 0 && <Tooltip label={files} portal>
      <button type="button" className={css.side} aria-label={`${files}: ${title}`} data-attention onClick={() => { openCloud(path) }}>
        <Glyph name="triangle-alert" size={14} />
      </button>
    </Tooltip>}
    <Tooltip label={label} portal>
      <button type="button" className={css.side} aria-label={`${label}: ${title}`} aria-busy={busy}
        aria-pressed={change === null ? place?.away === true : change.server !== null}
        data-verboo-cloud={place?.away === true ? 'server' : 'computer'} onClick={() => { toggleCloud(path) }}>
        <Glyph name={busy ? 'loader-circle' : 'cloud'} size={15} className={busy ? product.spin : undefined} />
        {percent !== undefined && <span>{t('cloudPercent', { percent })}</span>}
      </button>
    </Tooltip>
  </>
}
