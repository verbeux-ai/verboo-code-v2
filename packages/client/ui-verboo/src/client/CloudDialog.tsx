import { useState, type ReactNode } from 'react'
import { Modal, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CloudFilesState, CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { CloudChange, CloudMode, CloudQuestion, CloudQuestioned, CloudSnapshot } from './cloud.ts'
import { attentionOf, copyingLabel, lostKey, shownPercent, stageOf } from './CloudStatus.tsx'
import { Glyph } from './Glyph.tsx'
import type { Key } from './locales.ts'
import product from './Product.module.css'
import css from './Cloud.module.css'

/** The open question about a project, with every answer. */
export interface CloudDialogInjected {
  hooks: { cloud: HostObservable<CloudQuestioned>; preferences: HostObservable<{ locale: string }> }
  dismissCloud: CloudMode['dismiss']
  decideCloud: CloudMode['decide']
  abandonCloud: CloudMode['abandon']
  resolveCloudConflict: CloudMode['resolve']
  restoreCloudFiles: CloudMode['restore']
  allowCloudSecrets: CloudMode['allowSecrets']
}

type Asked = NonNullable<CloudQuestioned['asked']>
type Props = InjectFace<CloudDialogInjected> & PropsLocale<'verboo'>
type Body = Omit<Props, 'useCloud' | 'usePreferences'> & { cloud: CloudSnapshot; locale: string; project: string }

const reasons = {
  full: 'cloudProblemFull', permission: 'cloudProblemPermission', link: 'cloudProblemLink',
  unsupported: 'cloudProblemUnsupported', failed: 'cloudProblemFailed',
} as const satisfies Record<CloudFilesState['problems'][number]['reason'], Key>

const stops = {
  folder: 'cloudFilesFolder', full: 'cloudFilesFull', emptied: 'cloudFilesEmptied', missing: 'cloudFilesMissing', failed: 'cloudFilesFailed',
} as const satisfies Record<Extract<CloudQuestion, { kind: 'files' }>['reason'], Key>

const silent: Partial<Record<CloudSnapshot['state'], { titleKey: Key; hintKey?: Key }>> = {
  server_suspended: { titleKey: 'cloudSuspendedTitle' },
  server_unverified: { titleKey: 'cloudUnverifiedTitle', hintKey: 'cloudUnverifiedHint' },
  unavailable: { titleKey: 'cloudUnavailableTitle', hintKey: 'cloudUnavailableHint' },
}

const sizes = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const

function bytesOf(bytes: number, locale: string): string {
  const step = Math.min(sizes.length, Math.max(1, Math.floor(Math.log10(Math.max(1, bytes)) / 3)))
  const format = new Intl.NumberFormat(locale, { style: 'unit', unit: sizes[step - 1], maximumFractionDigits: step > 2 ? 1 : 0 })
  return format.format(bytes / 1000 ** step)
}

interface Line {
  readonly label?: string
  /** What goes between the sides, or why nothing does. */
  readonly flow: 'still' | 'moving' | 'broken'
  readonly percent?: number | undefined
  /** Whether it goes to this computer. */
  readonly back?: boolean
}

/** Draw both sides of a project, with the one where it works in the accent color. */
function Sides({ cloud, t, server, line }: Pick<Body, 'cloud' | 't'> & { server: CloudServerId | null; line: Line }) {
  const { place } = cloud
  const away = place?.away === true
  const nameOf = (id: CloudServerId | null | undefined) => cloud.servers.find(one => one.id === id)?.name ?? t('cloudMode')
  const between = away && server !== null && server !== place.server
  const ends = [
    between ? { glyph: 'cloud', name: nameOf(place.server), here: true } as const
      : { glyph: 'monitor', name: t('cloudThisComputer'), here: !away } as const,
    { glyph: 'cloud', name: nameOf(server ?? place?.server), here: away && !between } as const,
  ] as const
  const { label, flow, percent, back } = line
  return <div className={css.sides} data-flow={flow} data-back={back === true || undefined}>
    {ends.map(({ glyph, name, here }, index) => <div key={index} className={css.end} data-here={here || undefined}>
      <span><Glyph name={glyph} size={18} /></span><small>{name}</small>
    </div>)}
    <div className={css.between}>
      <p role="status">{label}</p>
      {percent === undefined ? <div className={css.line}><i />{flow === 'broken' && label === undefined && <Glyph name="circle-x" size={16} />}</div>
        : <div className={css.line} role="progressbar" aria-label={t('cloudCopied')} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></div>}
    </div>
  </div>
}

function FilePath({ path }: { path: string }) {
  const name = path.lastIndexOf('/') + 1
  return <code className={css.path} title={path}><span>{path.slice(0, name)}</span><b>{path.slice(name)}</b></code>
}

/** What a copy in progress has done. The space stays reserved between its steps. */
function Copied({ cloud, t, locale }: Pick<Body, 'cloud' | 't' | 'locale'>) {
  const files = cloud.place?.files
  const number = new Intl.NumberFormat(locale)
  return <div className={css.copied}>
    {files != null && stageOf(cloud, t).percent !== undefined && <>
      <p><span>{t('cloudFactFiles', { done: number.format(files.files), all: number.format(files.allFiles), size: bytesOf(files.size, locale) })}</span>
        <span>{t('cloudFactCopied', { size: bytesOf(files.copied, locale) })}</span></p>
      {files.path !== undefined && <p><FilePath path={files.path} />
        <span>{t('cloudFactOf', { done: bytesOf(files.received, locale), all: bytesOf(files.expected, locale) })}</span></p>}
    </>}
  </div>
}

/** Files that need the user, first those with a choice. */
function Attention({ cloud, t, resolveCloudConflict }: Pick<Body, 'cloud' | 't' | 'resolveCloudConflict'>) {
  const files = cloud.place?.files
  if (files == null) return null
  const { conflicts, problems, more } = files
  return <>
    {conflicts.length > 0 && <section className={css.files}>
      <h3>{t('cloudConflicts')}</h3>
      <ul>{conflicts.map(({ path, computer, server }) => <li key={path}>
        <FilePath path={path} />
        {computer !== server && <p>{t(computer === 'deleted' ? 'cloudDeletedHere' : 'cloudDeletedThere')}</p>}
        <div role="group" aria-label={path}>
          <button type="button" onClick={() => { void resolveCloudConflict(path, 'computer') }}>{t('cloudKeepComputer')}</button>
          <button type="button" onClick={() => { void resolveCloudConflict(path, 'server') }}>{t('cloudKeepServer')}</button>
          {computer === 'changed' && server === 'changed'
            && <button type="button" onClick={() => { void resolveCloudConflict(path, 'both') }}>{t('cloudJoin')}</button>}
        </div>
      </li>)}</ul>
    </section>}
    {problems.length > 0 && <section className={css.files}>
      <h3>{t('cloudProblems')}</h3>
      <ul>{problems.map(({ path, side, reason }) => <li key={`${side}:${path}`}><FilePath path={path} /><p>{t(reasons[reason])}</p></li>)}</ul>
    </section>}
    {more > 0 && <p className={css.note}>{t('cloudMore', { count: more })}</p>}
  </>
}

interface View {
  readonly title: string
  readonly description?: string
  readonly body?: ReactNode
  readonly answers?: ReactNode
}

function Answer({ primary = false, onClick, children }: { primary?: boolean; onClick(this: void): void; children: ReactNode }) {
  return <button type="button" className={primary ? product.primary : product.secondary} onClick={onClick}>{children}</button>
}

function Refused({ t }: Pick<Body, 't'>) {
  return <p className={product.error} role="alert">{t('cloudCommandFailed')}</p>
}

function restingLine(cloud: CloudSnapshot, t: Props['t']): Line {
  const { place, state } = cloud
  const files = place?.files
  const lost = place?.away === true ? lostKey(state) : undefined
  if (lost !== undefined) return { label: t(lost), flow: 'broken' }
  if (files == null) return { flow: 'still' }
  switch (files.state) {
    case 'same': return { label: t(attentionOf(cloud) > 0 ? 'cloudFilesRest' : 'cloudFilesSame'), flow: 'still' }
    case 'connecting': return { label: t('cloudReconnecting'), flow: 'broken' }
    case 'emptied':
    case 'missing': return { label: t('cloudFilesPaused'), flow: 'broken' }
    case 'working': return {
      label: copyingLabel(cloud, t) ?? t('cloudFilesCopying'), percent: shownPercent(cloud), flow: 'moving', back: files.step === 'receiving',
    }
  }
}

function detailsView(props: Body, failed: boolean, chosen: CloudServerId | null, choose: (server: CloudServerId) => void): View {
  const { cloud, t, project, decideCloud, restoreCloudFiles, allowCloudSecrets } = props
  const { place, servers, next } = cloud
  const away = place?.away === true
  const files = place?.files
  const stopped = files?.state === 'emptied' ? 'cloudFilesEmptied' : files?.state === 'missing' ? 'cloudFilesMissing' : undefined
  const line = restingLine(cloud, t)
  const server = chosen ?? (away ? place.server : next)
  return {
    title: t(away ? 'cloudThere' : 'cloudHere', { project }),
    description: t(stopped ?? (away ? line.flow === 'broken' ? 'cloudFilesOffline' : 'cloudThereHint' : 'cloudHereHint')),
    body: <>
      <Sides cloud={cloud} t={t} server={away ? null : server} line={line} />
      <Attention {...props} />
      {(servers.length > 1 || place !== null) && <div className={css.settings}>
        {servers.length > 1 && server !== null && <label><span>{t('cloudServer')}</span>
          <select value={server} onChange={(event) => { choose(event.target.value as CloudServerId) }}>
            {servers.map(one => <option key={one.id} value={one.id}>{one.name}</option>)}
          </select>
        </label>}
        {place !== null && <label className={product.settingsSwitch}><span>{t('cloudSecrets')}<small>{t('cloudSecretsHint')}</small></span>
          <Switch className={product.settingsSwitchControl} label={t('cloudSecrets')} checked={place.secrets}
            onChange={(secrets) => { void allowCloudSecrets(secrets) }} />
        </label>}
      </div>}
      {failed && <Refused t={t} />}
    </>,
    answers: <>
      {away && <Answer onClick={() => { decideCloud(null) }}>{t('cloudTurnOff')}</Answer>}
      {stopped !== undefined && <Answer primary onClick={() => { void restoreCloudFiles() }}>{t('cloudRestore')}</Answer>}
      {stopped === undefined && server !== null && (!away || server !== place.server)
        && <Answer primary onClick={() => { decideCloud(server) }}>{t(away ? 'cloudMove' : 'cloudTurnOn')}</Answer>}
    </>,
  }
}

function changeView(props: Body, failed: boolean, { server, waiting }: CloudChange): View {
  const { cloud, t, locale, project, decideCloud, abandonCloud } = props
  const away = cloud.place?.away === true
  const { label, busy, percent } = stageOf(cloud, t)
  const name = cloud.servers.find(one => one.id === server)?.name ?? t('cloudMode')
  return {
    title: waiting ? t('cloudWorkingTitle', { project })
      : t(server === null ? 'cloudComing' : away ? 'cloudMoving' : 'cloudGoing', { project, name }),
    ...waiting ? { description: t('cloudWorkingHint') } : away ? {} : { description: t('cloudKeepWorking') },
    body: <>
      <Sides cloud={cloud} t={t} server={server} line={{ label, percent, flow: waiting ? 'still' : busy ? 'moving' : 'broken', back: server === null }} />
      {!waiting && <Copied cloud={cloud} t={t} locale={locale} />}
      <Attention {...props} />
      {failed && <Refused t={t} />}
    </>,
    answers: <>
      <Answer onClick={abandonCloud}>{t('cloudCancel')}</Answer>
      {waiting && <Answer primary onClick={() => { decideCloud(server, { take: true }) }}>{t('cloudTake')}</Answer>}
    </>,
  }
}

function viewOf(question: Exclude<CloudQuestion, { kind: 'details' | 'change' }>, props: Body): View {
  const { cloud, t, project, decideCloud, restoreCloudFiles } = props
  const name = <p className={css.project}><Glyph name="folder" size={14} />{project}</p>
  const again = (server: CloudServerId | null) => <Answer primary onClick={() => { decideCloud(server) }}>{t('retry')}</Answer>
  const broken = (server: CloudServerId | null) => <>{name}<Sides cloud={cloud} t={t} server={server} line={{ flow: 'broken' }} /></>
  switch (question.kind) {
    case 'secrets': return {
      title: t('cloudSecretsTitle'), description: t('cloudSecretsDescription'),
      body: <>
        {name}
        <section className={css.files}><ul>{question.files.map(path => <li key={path}><FilePath path={path} /></li>)}</ul></section>
      </>,
      answers: <>
        <Answer onClick={() => { decideCloud(question.server, { secrets: false }) }}>{t('cloudSecretsKeep')}</Answer>
        <Answer primary onClick={() => { decideCloud(question.server, { secrets: true }) }}>{t('cloudSecretsSend')}</Answer>
      </>,
    }
    case 'unreachable': {
      const { titleKey, hintKey } = silent[question.state] ?? { titleKey: 'cloudUnreachableTitle' }
      const returning = question.to === null
      return {
        title: t(titleKey), ...(returning ? { description: t('cloudContinueHint') } : hintKey === undefined ? {} : { description: t(hintKey) }),
        body: broken(question.server),
        answers: returning
          ? <Answer primary onClick={() => { decideCloud(null, { copied: true, take: true }) }}>{t('cloudContinueHere')}</Answer>
          : again(question.to),
      }
    }
    case 'files': return {
      title: t('cloudFilesTitle'), description: t(stops[question.reason]), body: broken(question.server),
      answers: question.reason === 'emptied' || question.reason === 'missing'
        ? <Answer primary onClick={() => { void restoreCloudFiles() }}>{t('cloudRestore')}</Answer> : again(question.server),
    }
    case 'failed': return {
      title: t('cloudFailedTitle'), description: t('cloudFailedHint'), body: broken(question.server), answers: again(question.server),
    }
  }
}

function Window({ asked: { project, question }, ...props }: Omit<Body, 'project'> & { asked: Asked }) {
  const [chosen, choose] = useState<CloudServerId | null>(null)
  const body = { ...props, project: project.title }
  const { change } = props.cloud
  const { title, description, body: content, answers } = question.kind !== 'details' && question.kind !== 'change' ? viewOf(question, body)
    : change === null ? detailsView(body, question.failed === true, chosen, choose) : changeView(body, question.failed === true, change)
  return <Modal open onClose={props.dismissCloud} title={title} closeLabel={props.t('close')} className={`${product.confirmDialog} ${css.window}`}
    contentClassName={css.scroll as string} footer={answers} {...(description === undefined ? {} : { description })}>
    <div className={css.body}>{content}</div>
  </Modal>
}

/**
 * Show where a project works, what a change of side is doing and what only the user can decide about it.
 * @param props - the open question and its answers.
 * @returns nothing while there is no question.
 */
export function CloudDialog({ useCloud, usePreferences, ...props }: Props) {
  const cloud = useCloud(value => value)
  const locale = usePreferences(value => value.locale)
  const { asked } = cloud
  return asked === null ? null : <Window key={asked.project.path} asked={asked} cloud={cloud} locale={locale} {...props} />
}
