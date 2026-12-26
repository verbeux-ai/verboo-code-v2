import type { ReactNode } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CloudFilesState, CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { CloudMode, CloudQuestion, CloudSnapshot } from './cloud.ts'
import { attentionOf, copiedPercent, copyingLabel, serverWait } from './CloudToggle.tsx'
import type { Key } from './locales.ts'
import product from './Product.module.css'
import css from './Cloud.module.css'

/** The open question about a project, with every answer. */
export interface CloudDialogInjected {
  hooks: { cloud: HostObservable<CloudSnapshot>; preferences: HostObservable<{ locale: string }> }
  dismissCloud: CloudMode['dismiss']
  decideCloud: CloudMode['decide']
  abandonCloud: CloudMode['abandon']
  resolveCloudConflict: CloudMode['resolve']
  restoreCloudFiles: CloudMode['restore']
  allowCloudSecrets: CloudMode['allowSecrets']
}

type Props = InjectFace<CloudDialogInjected> & PropsLocale<'verboo'>
type Body = Omit<Props, 'useCloud' | 'usePreferences'> & { cloud: CloudSnapshot; locale: string }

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

function filesLine(files: CloudFilesState, cloud: CloudSnapshot, t: Props['t']): string {
  switch (files.state) {
    case 'same': return t(files.conflicts.length + files.problems.length + files.more > 0 ? 'cloudFilesRest' : 'cloudFilesSame')
    case 'connecting': return t('cloudFilesOffline')
    case 'emptied': return t('cloudFilesEmptied')
    case 'missing': return t('cloudFilesMissing')
    case 'working': return copyingLabel(cloud, t) ?? t('cloudFilesCopying')
  }
}

function ServerSelect({ cloud, t, choose }: { cloud: CloudSnapshot; t: Props['t']; choose(this: void, id: CloudServerId): void }) {
  const used = cloud.servers.find(one => one.id === cloud.place?.server)
  return <label className={css.field}><span>{t('cloudServer')}</span>
    <select value={used?.id ?? ''} onChange={(event) => { choose(event.target.value as CloudServerId) }}>
      {used === undefined && <option value="" disabled>{t('cloudChooseServer')}</option>}
      {cloud.servers.map(one => <option key={one.id} value={one.id}>{one.name}</option>)}
    </select>
  </label>
}

function Details(
  { cloud, t, failed, decideCloud, resolveCloudConflict, restoreCloudFiles, allowCloudSecrets }: Body & { failed: boolean },
) {
  const { place } = cloud
  const files = place?.files ?? null
  const name = cloud.servers.find(one => one.id === place?.server)?.name
  return <div className={css.details}>
    {place !== null && <p>{place.away && name !== undefined ? t('cloudThere', { name }) : t(place.away ? 'cloudMode' : 'cloudHere')}</p>}
    {cloud.servers.length > 1 && <ServerSelect cloud={cloud} t={t} choose={(id) => { decideCloud(id) }} />}
    {files !== null && <p role="status" className={css.muted}>{filesLine(files, cloud, t)}</p>}
    {(files?.state === 'emptied' || files?.state === 'missing') && <button type="button" className={product.secondary}
      onClick={() => { void restoreCloudFiles() }}>{t('cloudRestore')}</button>}
    {files !== null && files.conflicts.length > 0 && <section>
      <h2>{t('cloudConflicts')}</h2>
      <ul className={css.files}>{files.conflicts.map(({ path, computer, server }) => <li key={path}>
        <code>{path}</code>
        {computer !== server && <span className={css.muted}>{t(computer === 'deleted' ? 'cloudDeletedHere' : 'cloudDeletedThere')}</span>}
        <div role="group" aria-label={path} className={css.actions}>
          <button type="button" className={product.secondary} onClick={() => { void resolveCloudConflict(path, 'computer') }}>{t('cloudKeepComputer')}</button>
          <button type="button" className={product.secondary} onClick={() => { void resolveCloudConflict(path, 'server') }}>{t('cloudKeepServer')}</button>
          {computer === 'changed' && server === 'changed' && <button type="button" className={product.secondary}
            onClick={() => { void resolveCloudConflict(path, 'both') }}>{t('cloudJoin')}</button>}
        </div>
      </li>)}</ul>
    </section>}
    {files !== null && files.problems.length > 0 && <section>
      <h2>{t('cloudProblems')}</h2>
      <ul className={css.files}>{files.problems.map(({ path, side, reason }) => <li key={`${side}:${path}`}>
        <code>{path}</code><span className={css.muted}>{t(reasons[reason])}</span>
      </li>)}</ul>
    </section>}
    {files !== null && files.more > 0 && <p className={css.muted}>{t('cloudMore', { count: files.more })}</p>}
    {place !== null && <label className={css.check}>
      <input type="checkbox" checked={place.secrets} onChange={(event) => { void allowCloudSecrets(event.target.checked) }} />
      <span>{t('cloudSecrets')}</span>
    </label>}
    {failed && <p role="alert">{t('cloudCommandFailed')}</p>}
  </div>
}

/** Names of what is done with the files, besides the copy itself. */
const steps = {
  checking: 'cloudChecking', sending: 'cloudChanging', receiving: 'cloudChanging', saving: 'cloudSaving',
} as const satisfies Record<NonNullable<CloudFilesState['step']>, Key>

const sizes = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const

function bytesOf(bytes: number, locale: string): string {
  const step = Math.min(sizes.length, Math.max(1, Math.floor(Math.log10(Math.max(1, bytes)) / 3)))
  const format = new Intl.NumberFormat(locale, { style: 'unit', unit: sizes[step - 1], maximumFractionDigits: step > 2 ? 1 : 0 })
  return format.format(bytes / 1000 ** step)
}

/** What a change in progress is doing, for as long as it takes. */
function Change({ cloud, t, locale }: Pick<Body, 'cloud' | 't' | 'locale'>) {
  const files = cloud.place?.files
  const step = files?.state === 'working' ? files.step : undefined
  const percent = copiedPercent(cloud)
  const number = new Intl.NumberFormat(locale)
  const attention = attentionOf(cloud)
  const stage = copyingLabel(cloud, t) ?? t(serverWait(cloud) ?? (step === undefined ? 'cloudChanging' : steps[step]))
  const facts: [Key, ReactNode][] = files == null || percent === undefined ? [] : [
    ['cloudFactFiles', t('cloudFactOf', { done: number.format(files.files), all: number.format(files.allFiles) })],
    ['cloudFactSize', bytesOf(files.size, locale)],
    ['cloudFactCopied', bytesOf(files.copied, locale)],
    ...files.path === undefined ? [] : [['cloudFactFile', <>
      <code>{files.path}</code>
      <span>{t('cloudFactOf', { done: bytesOf(files.received, locale), all: bytesOf(files.expected, locale) })}</span>
    </>] satisfies [Key, ReactNode]],
  ]
  return <div className={css.details}>
    <p role="status">{stage}</p>
    {percent !== undefined && <progress className={css.bar} max={100} value={percent} aria-label={t('cloudFactFiles')} />}
    {facts.length > 0 && <dl className={css.facts}>
      {facts.map(([name, value]) => <div key={name}><dt>{t(name)}</dt><dd>{value}</dd></div>)}
    </dl>}
    {attention > 0 && <p className={css.muted}>{t('cloudAttention', { count: attention })}</p>}
    {cloud.change?.server != null && cloud.place?.away !== true && <p className={css.muted}>{t('cloudKeepWorking')}</p>}
  </div>
}

interface View { title: string; description?: string; body?: ReactNode; answers?: ReactNode }

function viewOf(question: CloudQuestion, props: Body): View {
  const { cloud, t, locale, decideCloud, abandonCloud, restoreCloudFiles } = props
  const again = (server: CloudServerId | null) => <button type="button" className={product.primary}
    onClick={() => { decideCloud(server) }}>{t('retry')}</button>
  switch (question.kind) {
    case 'details': return { title: t('cloudMode'), body: <Details {...props} failed={question.failed === true} /> }
    case 'change': {
      const { server } = question
      const away = cloud.place?.away === true
      const cancel = <button type="button" className={product.secondary} onClick={abandonCloud}>{t('cloudCancel')}</button>
      if (cloud.change?.waiting !== true) return {
        title: t(server === null ? 'cloudComing' : away ? 'cloudMoving' : 'cloudGoing'),
        body: <Change cloud={cloud} t={t} locale={locale} />, answers: cancel,
      }
      return {
        title: t('cloudWorkingTitle'), description: t(server === null ? 'cloudWorkingThere' : away ? 'cloudWorkingMove' : 'cloudWorkingHere'),
        answers: <>
          {cancel}
          <button type="button" className={product.primary} onClick={() => { decideCloud(server, { take: true }) }}>{t('cloudTake')}</button>
        </>,
      }
    }
    case 'secrets': return {
      title: t('cloudSecretsTitle'), description: t('cloudSecretsDescription'),
      body: <ul className={css.files}>{question.files.map(path => <li key={path}><code>{path}</code></li>)}</ul>,
      answers: <>
        <button type="button" className={product.secondary} onClick={() => { decideCloud(question.server, { secrets: false }) }}>{t('cloudSecretsKeep')}</button>
        <button type="button" className={product.primary} onClick={() => { decideCloud(question.server, { secrets: true }) }}>{t('cloudSecretsSend')}</button>
      </>,
    }
    case 'unreachable': {
      const { titleKey, hintKey } = silent[question.state] ?? { titleKey: 'cloudUnreachableTitle' }
      const returning = question.to === null
      return {
        title: t(titleKey), ...(returning ? { description: t('cloudContinueHint') } : hintKey === undefined ? {} : { description: t(hintKey) }),
        answers: returning ? <button type="button" className={product.primary}
          onClick={() => { decideCloud(null, { copied: true, take: true }) }}>{t('cloudContinueHere')}</button> : again(question.to),
      }
    }
    case 'files': return {
      title: t('cloudFilesTitle'), description: t(stops[question.reason]),
      answers: question.reason === 'emptied' || question.reason === 'missing' ? <button type="button" className={product.primary}
        onClick={() => { void restoreCloudFiles() }}>{t('cloudRestore')}</button> : again(question.server),
    }
    case 'failed': return { title: t('cloudFailedTitle'), description: t('cloudFailedHint'), answers: again(question.server) }
  }
}

/**
 * Ask what only the user can decide about the side of a project.
 * @param props - the open question and its answers.
 * @returns nothing while there is no question.
 */
export function CloudDialog({ useCloud, usePreferences, ...props }: Props) {
  const cloud = useCloud(value => value)
  const locale = usePreferences(value => value.locale)
  if (cloud.asked === null) return null
  const { project, question } = cloud.asked
  const { title, description, body, answers } = viewOf(question, { ...props, cloud, locale })
  return <Modal open onClose={props.dismissCloud} title={title} closeLabel={props.t('close')} className={product.confirmDialog as string}
    {...(description === undefined ? {} : { description })}
    {...(answers === undefined ? {} : { footer: answers })}>
    {question.kind !== 'details' && <p className={css.muted}>{project.title}</p>}
    {body}
  </Modal>
}
