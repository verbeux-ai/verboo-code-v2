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
const named = (key: Key, name = '') => t(key, { project: site.title, name })
/** Each paragraph outside the lists. The line between the sides is empty while there is nothing to say about it. */
const lines = (name: string) => [...screen.getByRole('dialog', { name }).querySelectorAll('p')].filter(one => one.closest('li') === null)
  .map(one => one.textContent).filter(Boolean)
/** Name of each side, with the one where the project works marked, and what goes between them. */
const sides = () => {
  const drawing = document.querySelector<HTMLElement>('[data-flow]')!
  return [...[...drawing.querySelectorAll('small')].map(one => `${one.textContent}${one.parentElement!.dataset.here === undefined ? '' : ' *'}`),
    `${drawing.dataset.flow}${drawing.dataset.back === undefined ? '' : ' back'}`]
}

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
  for (const [server, place, drawn] of [
    [shop, null, ['This computer *', 'Shop', 'still']],
    [shop, placeOf(), ['This computer *', 'Shop', 'still']],
    [null, placeOf({ away: true }), ['This computer', 'Shop *', 'still back']],
    [lab, placeOf({ away: true }), ['Shop *', 'Lab', 'still']],
  ] as const) {
    const view = show({ kind: 'change', server }, { servers: both, place, change: { server, waiting: true, copied: 0, started: false } })
    expect(lines(named('cloudWorkingTitle'))).toEqual([en.cloudWorkingHint, en.cloudWaiting])
    expect(sides()).toEqual(drawn)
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
  const facts = '36,214 of 101,284 files (1.8 GB)640 MB copied now'
  const here = ['This computer *', 'Shop']
  const cases: [CloudServerId | null, Partial<CloudSnapshot>, string, string[], string[]][] = [
    [shop, { state: 'starting' }, named('cloudGoing'), [en.cloudKeepWorking, en.cloudStarting], [...here, 'moving']],
    [shop, { state: 'server_stopped', place: placeOf({ going: true }) }, named('cloudGoing'), [en.cloudKeepWorking, en.cloudStopped], [...here, 'broken']],
    [shop, { place: working({ step: 'checking' }) }, named('cloudGoing'), [en.cloudKeepWorking, en.cloudChecking], [...here, 'moving']],
    [shop, { place: working({ step: 'sending', ...copying, path: 'media/video.mp4', received: 12_000_000, expected: 511_000_000, more: 2 }) },
      named('cloudGoing'), [en.cloudKeepWorking, t('cloudSending', { percent: 35 }), facts, 'media/video.mp412 MB of 511 MB', t('cloudMore', { count: 2 })],
      [...here, 'moving']],
    [null, { place: { ...working({ step: 'receiving', ...copying }), away: true } }, named('cloudComing'),
      [t('cloudReceiving', { percent: 35 }), facts], ['This computer', 'Shop *', 'moving back']],
    [lab, { place: placeOf({ away: true, files: filesOf() }) }, named('cloudMoving', 'Lab'), [en.cloudChanging], ['Shop *', 'Lab', 'moving']],
    [lab, { servers: [], place: placeOf({ away: true }) }, named('cloudMoving', en.cloudMode), [en.cloudChanging], ['Cloud *', 'Cloud', 'moving']],
  ]
  for (const [server, change, title, told, drawn] of cases) {
    const view = show({ kind: 'change', server }, { servers: both, change: { server, waiting: false, copied: 0, started: false }, ...change })
    expect(lines(title)).toEqual(told)
    expect(sides()).toEqual(drawn)
    expect(screen.queryByRole('progressbar', { name: en.cloudCopied })?.getAttribute('aria-valuenow')).toBe(told.includes(facts) ? '35' : undefined)
    expect(answers()).toEqual([en.cloudCancel])
    press(en.close)
    expect([view.dismissCloud.mock.calls.length, view.abandonCloud.mock.calls.length]).toEqual([1, 0])
    press(en.cloudCancel)
    expect(view.abandonCloud).toHaveBeenCalledOnce()
    view.unmount()
  }
})

it('keeps the files that need attention within reach while the project changes side', () => {
  const change = { server: shop, waiting: false, copied: 0, started: false }
  const files = filesOf({ state: 'working', step: 'sending', conflicts: [{ path: 'src/a.ts', computer: 'changed', server: 'changed' }],
    problems: [{ path: 'media/locked.mp4', side: 'computer', reason: 'permission' }] })
  for (const kind of ['change', 'details'] as const) {
    const view = show({ kind, server: shop, failed: true }, { change, place: placeOf({ files }) })
    expect(screen.getByRole('dialog', { name: named('cloudGoing') })).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 3 }).map(one => one.textContent)).toEqual([en.cloudConflicts, en.cloudProblems])
    press(en.cloudKeepServer)
    expect(view.resolveCloudConflict).toHaveBeenCalledExactlyOnceWith('src/a.ts', 'server')
    expect(screen.getByRole('alert').textContent).toBe(en.cloudCommandFailed)
    expect(answers().at(-1)).toBe(en.cloudCancel)
    view.unmount()
  }
})

it('writes the size of a folder in the unit that fits', () => {
  for (const [size, text] of [[0, '0 kB'], [900, '1 kB'], [12_400, '12 kB'], [3_600_000, '4 MB'], [2_500_000_000_000, '2.5 TB'], [9e15, '9,000 TB']] as const) {
    const view = show({ kind: 'change', server: shop }, {
      change: { server: shop, waiting: false, copied: 0, started: false }, place: placeOf({ files: filesOf({ state: 'working', allFiles: 1, size }) }),
    })
    expect(lines(named('cloudGoing'))[2]).toBe(`0 of 1 files (${text})0 kB copied now`)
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
    expect(sides()).toEqual(['This computer *', 'Shop', 'broken'])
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

it('says where the project works and offers the other side', () => {
  for (const [change, title, hint, drawn, answer, destination] of [
    [{ next: shop }, 'cloudHere', en.cloudHereHint, ['This computer *', 'Shop', 'still'], en.cloudTurnOn, shop],
    [{ place: placeOf(), next: shop }, 'cloudHere', en.cloudHereHint, ['This computer *', 'Shop', 'still'], en.cloudTurnOn, shop],
    [{ place: placeOf({ away: true }), next: shop }, 'cloudThere', en.cloudThereHint, ['This computer', 'Shop *', 'still'], en.cloudTurnOff, null],
    [{ place: placeOf({ away: true }), servers: [] }, 'cloudThere', en.cloudThereHint, ['This computer', 'Cloud *', 'still'], en.cloudTurnOff, null],
  ] as const) {
    const view = show({ kind: 'details' }, change)
    expect(lines(named(title))).toEqual([hint])
    expect(sides()).toEqual(drawn)
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(answers()).toEqual([answer])
    press(answer)
    expect(view.decideCloud).toHaveBeenCalledExactlyOnceWith(destination)
    view.unmount()
  }
  show({ kind: 'details' }, { servers: both })
  expect([answers(), screen.queryByRole('combobox')]).toEqual([[], null])
})

it('moves the project to another server only when asked', () => {
  for (const [place, next, before, after] of [
    [null, shop, [en.cloudTurnOn], [en.cloudTurnOn]],
    [placeOf({ away: true }), shop, [en.cloudTurnOff], [en.cloudTurnOff, en.cloudMove]],
    [placeOf({ server: 'erased' as CloudServerId }), shop, [en.cloudTurnOn], [en.cloudTurnOn]],
  ] as const) {
    const view = show({ kind: 'details' }, { servers: both, place, next })
    const choice = screen.getByRole<HTMLSelectElement>('combobox', { name: en.cloudServer })
    expect([choice.value, [...choice.options].map(one => one.text), answers().slice(-before.length)]).toEqual([shop, ['Shop', 'Lab'], before])
    fireEvent.change(choice, { target: { value: lab } })
    expect(view.decideCloud).not.toHaveBeenCalled()
    expect(answers().slice(-after.length)).toEqual(after)
    press(after.at(-1)!)
    expect(view.decideCloud).toHaveBeenCalledExactlyOnceWith(lab)
    view.unmount()
  }
})

it('keeps the decision about passwords and keys within reach', () => {
  const view = details(null)
  const secrets = screen.getByRole('switch', { name: en.cloudSecrets })
  expect(secrets.getAttribute('aria-checked')).toBe('false')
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
  const sending = { state: 'working', files: 1, allFiles: 4 } as const
  const cases = [
    [filesOf(), en.cloudFilesSame, 'still', en.cloudHereHint],
    [filesOf({ more: 1 }), en.cloudFilesRest, 'still', en.cloudHereHint],
    [filesOf({ state: 'connecting' }), en.cloudReconnecting, 'broken', en.cloudHereHint],
    [filesOf({ state: 'working' }), en.cloudFilesCopying, 'moving', en.cloudHereHint],
    [filesOf(sending), t('cloudSending', { percent: 25 }), 'moving', en.cloudHereHint],
    [filesOf({ ...sending, step: 'receiving' }), t('cloudReceiving', { percent: 25 }), 'moving back', en.cloudHereHint],
    [filesOf({ state: 'emptied' }), en.cloudFilesPaused, 'broken', en.cloudFilesEmptied],
    [filesOf({ state: 'missing' }), en.cloudFilesPaused, 'broken', en.cloudFilesMissing],
  ] as const
  for (const [files, line, flow, hint] of cases) {
    const lost = hint !== en.cloudHereHint
    const view = details(files, { next: shop })
    expect([screen.getByRole('status').textContent, sides()[2], lines(named('cloudHere'))[0]]).toEqual([line, flow, hint])
    expect(answers()).toEqual([lost ? en.cloudRestore : en.cloudTurnOn])
    if (lost) press(en.cloudRestore)
    expect(view.restoreCloudFiles).toHaveBeenCalledTimes(lost ? 1 : 0)
    view.unmount()
  }
  details(filesOf({ state: 'missing' }), { place: placeOf({ away: true, files: filesOf({ state: 'missing' }) }) })
  expect(answers()).toEqual([en.cloudTurnOff, en.cloudRestore])
})

it('tells when the server of a project in the cloud does not answer', () => {
  for (const [state, line] of [['server_unreachable', en.cloudReconnecting], ['server_stopped', en.cloudStopped]] as const) {
    const view = details(filesOf(), { state, place: placeOf({ away: true, files: filesOf() }) })
    expect(lines(named('cloudThere'))).toEqual([en.cloudFilesOffline, line])
    expect(sides()).toEqual(['This computer', 'Shop *', 'broken'])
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
  expect(rows.map(row => [row.querySelector('code')?.textContent, row.querySelector('p')?.textContent,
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
  expect(screen.getAllByRole('listitem').map(row => [row.querySelector('code')?.textContent, row.querySelector('p')?.textContent]))
    .toEqual(problems.map(({ path, reason }) => [path, en[reasons[reason]]]))
  expect(screen.getByText(t('cloudMore', { count: 7 }))).toBeTruthy()
})
