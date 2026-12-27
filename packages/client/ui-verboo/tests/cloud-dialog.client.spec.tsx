// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CloudFilesState, CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { CloudQuestion, CloudSnapshot } from '../src/client/cloud.ts'
import { CloudDialog } from '../src/client/CloudDialog.tsx'
import { en, type Key } from '../src/client/locales.ts'
import { filesOf, lab, placeOf, shop, site, snapshotOf, t } from './cloud-fixture.client.ts'

afterEach(cleanup)

const both = [{ id: shop, name: 'Shop', status: 'running' }, { id: lab, name: 'Lab', status: 'stopped' }] as const

function show(question: CloudQuestion | null, change: Partial<CloudSnapshot> = {}) {
  const cloud = snapshotOf({ ...change, asked: question === null ? null : { project: site, question } })
  const actions = {
    dismissCloud: vi.fn(), decideCloud: vi.fn(), abandonCloud: vi.fn(), resolveCloudConflict: vi.fn(async () => {}),
    restoreCloudFiles: vi.fn(async () => {}), allowCloudSecrets: vi.fn(async () => {}),
  }
  const view = render(<CloudDialog t={t} useCloud={select => select(cloud)} usePreferences={select => select({ locale: 'en' })} {...actions} />)
  return { ...actions, ...view }
}
const details = (files: CloudFilesState | null, change: Partial<CloudSnapshot> = {}) =>
  show({ kind: 'details' }, { place: placeOf({ files }), ...change })
const press = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }
const answers = () => screen.getAllByRole('button').map(one => one.textContent).filter(Boolean)
const lines = (name: string) => [...screen.getByRole('dialog', { name }).querySelectorAll('p')].map(one => one.textContent)

it('stays closed without a question and leaves an open one with Escape, the close button or the page behind', () => {
  show(null).unmount()
  expect(screen.queryByRole('dialog')).toBeNull()
  const view = show({ kind: 'details' })
  fireEvent.keyDown(document, { key: 'Escape' })
  press(en.close)
  fireEvent.click(screen.getByRole('presentation').firstElementChild!)
  expect(view.dismissCloud).toHaveBeenCalledTimes(3)
})

it('tells on which side the work in progress is and asks what to do with it', () => {
  for (const [server, place, hint] of [
    [shop, null, en.cloudWorkingHere],
    [shop, placeOf(), en.cloudWorkingHere],
    [null, placeOf({ away: true }), en.cloudWorkingThere],
    [lab, placeOf({ away: true }), en.cloudWorkingMove],
  ] as const) {
    const view = show({ kind: 'change', server }, { place, change: { server, waiting: true, copied: 0, started: false } })
    expect(lines(en.cloudWorkingTitle)).toEqual([hint, site.title])
    expect(answers()).toEqual([en.cloudCancel, en.cloudTake])
    press(en.cloudCancel)
    expect(view.abandonCloud).toHaveBeenCalledOnce()
    expect(view.decideCloud).not.toHaveBeenCalled()
    press(en.cloudTake)
    expect(view.decideCloud).toHaveBeenCalledExactlyOnceWith(server, { take: true })
    view.unmount()
  }
})

it('shows what a change is doing with the whole project, and gives it up only when asked', () => {
  const working = (change: Partial<CloudFilesState>) => placeOf({ files: filesOf({ state: 'working', ...change }) })
  const copying = { files: 36_214, allFiles: 101_284, size: 1_804_000_000, copied: 640_400_000 }
  const facts = [
    [en.cloudFactFiles, '36,214 of 101,284'], [en.cloudFactSize, '1.8 GB'], [en.cloudFactCopied, '640 MB'],
  ]
  const cases: [CloudServerId | null, Partial<CloudSnapshot>, string, (string | null)[], (string | null)[][]][] = [
    [shop, { state: 'starting' }, en.cloudGoing, [en.cloudStarting, en.cloudKeepWorking], []],
    [shop, { place: working({ step: 'checking' }) }, en.cloudGoing, [en.cloudChecking, en.cloudKeepWorking], []],
    [shop, { place: working({ step: 'saving' }) }, en.cloudGoing, [en.cloudSaving, en.cloudKeepWorking], []],
    [shop, { place: working({ step: 'sending' }) }, en.cloudGoing, [en.cloudChanging, en.cloudKeepWorking], []],
    [shop, { place: working({ step: 'sending', ...copying, path: 'video.mp4', received: 12_000_000, expected: 511_000_000, more: 2 }) },
      en.cloudGoing, [t('cloudSending', { percent: 35 }), t('cloudAttention', { count: 2 }), en.cloudKeepWorking],
      [...facts, [en.cloudFactFile, 'video.mp412 MB of 511 MB']]],
    [null, { place: { ...working({ step: 'receiving', ...copying }), away: true } }, en.cloudComing, [t('cloudReceiving', { percent: 35 })], facts],
    [lab, { place: placeOf({ away: true, files: filesOf() }) }, en.cloudMoving, [en.cloudChanging], []],
  ]
  for (const [server, change, title, told, rows] of cases) {
    const view = show({ kind: 'change', server }, { change: { server, waiting: false, copied: 0, started: false }, ...change })
    expect(lines(title)).toEqual([site.title, ...told])
    expect([...view.baseElement.querySelectorAll('dl > div')].map(row => [...row.children].map(one => one.textContent))).toEqual(rows)
    expect(screen.queryByRole('progressbar')?.getAttribute('value')).toBe(rows.length > 0 ? '35' : undefined)
    expect(answers()).toEqual([en.cloudCancel])
    press(en.close)
    expect([view.dismissCloud.mock.calls.length, view.abandonCloud.mock.calls.length]).toEqual([1, 0])
    press(en.cloudCancel)
    expect(view.abandonCloud).toHaveBeenCalledOnce()
    view.unmount()
  }
})

it('writes the size of a folder in the unit that fits', () => {
  for (const [size, text] of [[0, '0 kB'], [900, '1 kB'], [12_400, '12 kB'], [3_600_000, '4 MB'], [2_500_000_000_000, '2.5 TB'], [9e15, '9,000 TB']] as const) {
    const view = show({ kind: 'change', server: shop }, {
      change: { server: shop, waiting: false, copied: 0, started: false }, place: placeOf({ files: filesOf({ state: 'working', allFiles: 1, size }) }),
    })
    expect(view.baseElement.querySelectorAll('dd')[1]?.textContent).toBe(text)
    view.unmount()
  }
})

it('lists the files with passwords and keys before they are sent', () => {
  const view = show({ kind: 'secrets', server: shop, files: ['.env', 'keys/id_rsa'] })
  const dialog = within(screen.getByRole('dialog', { name: en.cloudSecretsTitle }))
  expect(lines(en.cloudSecretsTitle)).toEqual([en.cloudSecretsDescription, site.title])
  expect(dialog.getAllByRole('listitem').map(one => one.textContent)).toEqual(['.env', 'keys/id_rsa'])
  press(en.cloudSecretsKeep)
  press(en.cloudSecretsSend)
  expect(view.decideCloud.mock.calls).toEqual([[shop, { secrets: false }], [shop, { secrets: true }]])
})

it('explains a server that does not answer and offers what helps', () => {
  const cases = [
    ['server_suspended', lab, 'cloudSuspendedTitle', null],
    ['server_unverified', lab, 'cloudUnverifiedTitle', 'cloudUnverifiedHint'],
    ['unavailable', lab, 'cloudUnavailableTitle', 'cloudUnavailableHint'],
    ['server_unreachable', lab, 'cloudUnreachableTitle', null],
    ['server_unreachable', null, 'cloudUnreachableTitle', 'cloudContinueHint'],
    ['server_unverified', null, 'cloudUnverifiedTitle', 'cloudContinueHint'],
  ] as const satisfies readonly (readonly [CloudSnapshot['state'], CloudServerId | null, Key, Key | null])[]
  for (const [state, to, title, hint] of cases) {
    const view = show({ kind: 'unreachable', server: shop, state, to })
    expect(lines(en[title])).toEqual([...(hint === null ? [] : [en[hint]]), site.title])
    const answer = to === null ? en.cloudContinueHere : en.retry
    expect(answers()).toEqual([answer])
    press(answer)
    expect(view.decideCloud.mock.calls).toEqual(to === null ? [[null, { copied: true, take: true }]] : [[lab]])
    view.unmount()
  }
})

it('explains why the change stopped and offers what helps', () => {
  const cases = [
    [{ kind: 'files', server: shop, reason: 'folder' }, 'cloudFilesTitle', 'cloudFilesFolder', 'retry'],
    [{ kind: 'files', server: shop, reason: 'full' }, 'cloudFilesTitle', 'cloudFilesFull', 'retry'],
    [{ kind: 'files', server: null, reason: 'emptied' }, 'cloudFilesTitle', 'cloudFilesEmptied', 'cloudRestore'],
    [{ kind: 'files', server: null, reason: 'missing' }, 'cloudFilesTitle', 'cloudFilesMissing', 'cloudRestore'],
    [{ kind: 'files', server: shop, reason: 'failed' }, 'cloudFilesTitle', 'cloudFilesFailed', 'retry'],
    [{ kind: 'failed', server: null }, 'cloudFailedTitle', 'cloudFailedHint', 'retry'],
  ] as const satisfies readonly (readonly [CloudQuestion, Key, Key, Key])[]
  for (const [question, title, hint, answer] of cases) {
    const view = show(question)
    expect(lines(en[title])).toEqual([en[hint], site.title])
    expect(answers()).toEqual([en[answer]])
    press(en[answer])
    expect(view.decideCloud.mock.calls).toEqual(answer === 'retry' ? [[question.server]] : [])
    expect(view.restoreCloudFiles).toHaveBeenCalledTimes(answer === 'retry' ? 0 : 1)
    view.unmount()
  }
})

it('says where the project works and lets another server be chosen', () => {
  for (const [change, text] of [
    [{ place: placeOf() }, en.cloudHere],
    [{ place: placeOf({ away: true }) }, t('cloudThere', { name: 'Shop' })],
    [{ place: placeOf({ away: true }), servers: [] }, en.cloudMode],
  ] as const) {
    const view = show({ kind: 'details' }, change)
    expect(lines(en.cloudMode)).toEqual(['Site', text])
    expect(screen.queryByRole('combobox')).toBeNull()
    view.unmount()
  }
  const erased = 'erased' as CloudServerId
  for (const [place, value] of [[null, ''], [placeOf({ server: erased }), ''], [placeOf(), shop]] as const) {
    const view = show({ kind: 'details' }, { servers: both, place })
    const choice = screen.getByRole<HTMLSelectElement>('combobox', { name: en.cloudServer })
    expect(choice.value).toBe(value)
    expect([...choice.options].map(one => one.text)).toEqual([...(value === '' ? [en.cloudChooseServer] : []), 'Shop', 'Lab'])
    fireEvent.change(choice, { target: { value: lab } })
    expect(view.decideCloud).toHaveBeenCalledExactlyOnceWith(lab)
    view.unmount()
  }
})

it('keeps the decision about passwords and keys within reach', () => {
  const view = details(null)
  const secrets = screen.getByRole<HTMLInputElement>('checkbox', { name: en.cloudSecrets })
  expect(secrets.checked).toBe(false)
  fireEvent.click(secrets)
  expect(view.allowCloudSecrets).toHaveBeenCalledExactlyOnceWith(true)
})

it('announces in the details a command that could not be carried out', () => {
  details(null).unmount()
  expect(screen.queryByRole('alert')).toBeNull()
  show({ kind: 'details', failed: true })
  expect(screen.getByRole('alert').textContent).toBe(en.cloudCommandFailed)
})

it('reports the copies and refills a side that lost its files', () => {
  const cases = [
    [filesOf(), en.cloudFilesSame, false],
    [filesOf({ more: 1 }), en.cloudFilesRest, false],
    [filesOf({ state: 'connecting' }), en.cloudFilesOffline, false],
    [filesOf({ state: 'working' }), en.cloudFilesCopying, false],
    [filesOf({ state: 'working', files: 1, allFiles: 4 }), t('cloudSending', { percent: 25 }), false],
    [filesOf({ state: 'working', step: 'receiving', files: 1, allFiles: 4 }), t('cloudReceiving', { percent: 25 }), false],
    [filesOf({ state: 'emptied' }), en.cloudFilesEmptied, true],
    [filesOf({ state: 'missing' }), en.cloudFilesMissing, true],
  ] as const
  for (const [files, line, lost] of cases) {
    const view = details(files)
    expect(screen.getByRole('status').textContent).toBe(line)
    expect(answers()).toEqual(lost ? [en.cloudRestore] : [])
    if (lost) press(en.cloudRestore)
    expect(view.restoreCloudFiles).toHaveBeenCalledTimes(lost ? 1 : 0)
    view.unmount()
  }
})

it('decides each conflict and joins only files that both sides still have', () => {
  const view = details(filesOf({ conflicts: [
    { path: 'both.ts', computer: 'changed', server: 'changed' },
    { path: 'here.ts', computer: 'deleted', server: 'changed' },
    { path: 'there.ts', computer: 'changed', server: 'deleted' },
  ] }))
  expect(screen.getByRole('heading', { name: en.cloudConflicts })).toBeTruthy()
  const rows = screen.getAllByRole('listitem')
  const keep = [en.cloudKeepComputer, en.cloudKeepServer]
  expect(rows.map(row => [row.querySelector('code')?.textContent, row.querySelector('span')?.textContent,
    within(row).getAllByRole('button').map(one => one.textContent)])).toEqual([
    ['both.ts', undefined, [...keep, en.cloudJoin]],
    ['here.ts', en.cloudDeletedHere, keep],
    ['there.ts', en.cloudDeletedThere, keep],
  ])
  for (const button of within(screen.getByRole('group', { name: 'both.ts' })).getAllByRole('button')) fireEvent.click(button)
  expect(view.resolveCloudConflict.mock.calls).toEqual([['both.ts', 'computer'], ['both.ts', 'server'], ['both.ts', 'both']])
})

it('names the files that were not copied, why, and how many are left out', () => {
  const reasons = {
    full: 'cloudProblemFull', permission: 'cloudProblemPermission', link: 'cloudProblemLink',
    unsupported: 'cloudProblemUnsupported', failed: 'cloudProblemFailed',
  } as const satisfies Record<CloudFilesState['problems'][number]['reason'], Key>
  const problems = (Object.keys(reasons) as (keyof typeof reasons)[])
    .map(reason => ({ path: `${reason}.bin`, side: 'server' as const, reason }))
  details(filesOf({ problems, more: 7 }))
  expect(screen.getByRole('heading', { name: en.cloudProblems })).toBeTruthy()
  expect(screen.getAllByRole('listitem').map(row => [row.querySelector('code')?.textContent, row.querySelector('span')?.textContent]))
    .toEqual(problems.map(({ path, reason }) => [path, en[reasons[reason]]]))
  expect(screen.getByText(t('cloudMore', { count: 7 }))).toBeTruthy()
})
