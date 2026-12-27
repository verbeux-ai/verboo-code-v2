import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CloudFilesState } from '@deepseek-ai/dsh-api-verboo-product/types'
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

/** Names of what is done with the files, besides the copy itself. */
const steps = {
  checking: 'cloudChecking', sending: 'cloudChanging', receiving: 'cloudChanging', saving: 'cloudSaving',
} as const satisfies Record<NonNullable<CloudFilesState['step']>, Key>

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

/**
 * Name the step of a change, with its percentage while files are copied.
 * @param cloud - what the window knows about the project, which is changing side.
 * @param t - localized copy.
 * @returns the name, whether something is being done, and how much was copied.
 */
export function stageOf(cloud: CloudSnapshot, t: PropsLocale<'verboo'>['t']): { label: string; busy: boolean; percent?: number | undefined } {
  if (cloud.change?.waiting === true) return { label: t('cloudWaiting'), busy: true }
  const wait = serverWait(cloud)
  const copying = copyingLabel(cloud, t)
  // Files go through a connection of their own, so a copy that began may go on without the other one.
  if (copying !== undefined && (wait === undefined || cloud.place?.going === true)) {
    return { label: copying, busy: true, percent: shownPercent(cloud) }
  }
  const step = cloud.place?.files?.state === 'working' ? cloud.place.files.step : undefined
  return { label: t(wait ?? (step === undefined ? 'cloudChanging' : steps[step])), busy: wait !== 'cloudStopped' && wait !== 'cloudUnavailable' }
}

/**
 * Name what keeps a project from its server.
 * @param state - what the server is doing.
 * @returns the copy key, or undefined while it answers.
 */
export function lostKey(state: CloudSnapshot['state']): Key | undefined {
  return state === 'ready' ? undefined : (stills as Partial<Record<CloudSnapshot['state'], Key>>)[state] ?? 'cloudReconnecting'
}

/**
 * Mark a project that works in the cloud, or that is changing side, beside its name.
 * @param props - the project, what the window knows about it and the command that opens its details.
 * @returns nothing for a project of this computer whose files need no attention.
 */
export function CloudStatus({ path, title, useProjectCloud, openCloud, t }:
  Pick<SidebarProps, 'useProjectCloud' | 'openCloud' | 't'> & { path: string; title: string }) {
  const cloud = useProjectCloud(path)
  if (cloud?.offered !== true) return null
  const { place, change, state } = cloud
  const attention = attentionOf(cloud)
  const files = t('cloudAttention', { count: attention })
  const lost = lostKey(state)
  const { label, busy, percent } = change === null ? { label: t(lost ?? 'cloudOn'), busy: false } : stageOf(cloud, t)
  return <>
    {attention > 0 && <Tooltip label={files} portal>
      <button type="button" className={css.side} aria-label={`${files}: ${title}`} data-attention onClick={() => { openCloud(path) }}>
        <Glyph name="triangle-alert" size={14} />
      </button>
    </Tooltip>}
    {(change !== null || place?.away === true) && <Tooltip label={label} portal>
      <button type="button" className={css.side} aria-label={`${label}: ${title}`} aria-busy={busy}
        data-verboo-cloud={change === null ? lost === undefined ? 'on' : 'lost' : 'changing'} onClick={() => { openCloud(path) }}>
        {percent !== undefined && <span>{t('cloudPercent', { percent })}</span>}
        {percent === undefined
          ? <Glyph name={busy ? 'loader-circle' : 'cloud'} size={15} className={busy ? product.spin : undefined} />
          : <svg viewBox="0 0 16 16" width={15} height={15} className={css.ring} aria-hidden="true">
            <circle cx="8" cy="8" r="6.5" pathLength="100" />
            <circle cx="8" cy="8" r="6.5" pathLength="100" strokeDasharray={`${percent} 100`} />
          </svg>}
      </button>
    </Tooltip>}
  </>
}
