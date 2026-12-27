// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CloudFilesState } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { CloudSnapshot } from '../src/client/cloud.ts'
import { CloudStatus } from '../src/client/CloudStatus.tsx'
import { en } from '../src/client/locales.ts'
import { filesOf, placeOf, projectCloud, shop, site, snapshotOf, t } from './cloud-fixture.client.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function show(change: Partial<CloudSnapshot> = {}) {
  const cloud = snapshotOf(change)
  const openCloud = vi.fn()
  const view = render(<CloudStatus path={site.path} title={site.title} t={t} openCloud={openCloud}
    useProjectCloud={projectCloud(path => path === site.path ? cloud : undefined)} />)
  return { openCloud, ...view }
}
/** The mark names where the project is, or what happens, and its project. */
const button = (label: string) => screen.getByRole('button', { name: `${label}: ${site.title}` })
const spins = (label: string) => button(label).querySelector('svg[class*="spin"]') !== null
const away = (files: CloudFilesState | null = null) => placeOf({ away: true, files })
const going = { server: shop, waiting: false, copied: 0, started: false }

it('is absent where the cloud is not offered, and for a project of this computer', () => {
  for (const change of [{ offered: false, place: away() }, {}, { place: placeOf({ files: filesOf() }) }]) {
    expect(show(change).container.childElementCount).toBe(0)
    cleanup()
  }
  const unknown = render(<CloudStatus path={site.path} title={site.title} t={t} openCloud={vi.fn()}
    useProjectCloud={projectCloud(() => undefined)} />)
  expect(unknown.container.childElementCount).toBe(0)
})

it('marks a project in the cloud and opens its details', () => {
  const view = show({ place: away() })
  const mark = button(en.cloudOn)
  expect(screen.getAllByRole('button')).toEqual([mark])
  expect(['data-verboo-cloud', 'aria-busy'].map(name => mark.getAttribute(name))).toEqual(['on', 'false'])
  expect([spins(en.cloudOn), mark.textContent]).toEqual([false, ''])
  fireEvent.focus(mark)
  expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe(en.cloudOn)
  fireEvent.click(mark)
  expect(view.openCloud).toHaveBeenCalledExactlyOnceWith(site.path)
})

/** A project whose first copy already reached the server. */
const began = (files: Partial<CloudFilesState> = {}) => placeOf({ files: filesOf(files), going: true })

it('does not seem to work while a copy that began waits for a server that stays off', () => {
  for (const [state, label] of [['server_stopped', en.cloudStopped], ['server_unverified', en.cloudUnavailable]] as const) {
    const view = show({ change: going, state, place: began() })
    expect(button(label).getAttribute('aria-busy')).toBe('false')
    expect(spins(label)).toBe(false)
    view.unmount()
  }
})

it('names the step of a change and shows how much was copied', () => {
  const copying = (files: number, allFiles: number, change: Partial<CloudFilesState> = {}) =>
    placeOf({ files: filesOf({ state: 'working', files, allFiles, ...change }) })
  const steps: [Partial<CloudSnapshot>, string][] = [
    [{ state: 'connecting' }, en.cloudConnecting],
    [{ state: 'server_unreachable' }, en.cloudConnecting],
    [{ state: 'preparing' }, en.cloudPreparing],
    [{ state: 'starting' }, en.cloudStarting],
    [{ state: 'server_stopped' }, en.cloudStarting],
    [{ state: 'reinstalling' }, en.cloudReinstalling],
    [{ change: { ...going, waiting: true }, state: 'preparing' }, en.cloudWaiting],
    [{ change: { server: null, waiting: true, copied: 0, started: false }, place: away() }, en.cloudWaiting],
    [{}, en.cloudChanging],
    [{ place: placeOf({ files: filesOf() }) }, en.cloudChanging],
    [{ place: copying(0, 0) }, en.cloudChanging],
    [{ place: copying(0, 0, { step: 'checking' }) }, en.cloudChecking],
    [{ place: copying(0, 0, { step: 'sending' }) }, en.cloudChanging],
    [{ place: copying(0, 0, { step: 'saving' }) }, en.cloudSaving],
    [{ place: copying(1, 3) }, t('cloudSending', { percent: 33 })],
    [{ change: { ...going, copied: 99, started: false }, place: copying(1, 3) }, t('cloudSending', { percent: 99 })],
    [{ change: { ...going, copied: 99, started: false }, place: placeOf({ files: filesOf() }) }, en.cloudChanging],
    [{ place: copying(1, 3, { received: 5, expected: 10 }) }, t('cloudSending', { percent: 50 })],
    [{ place: copying(3, 3, { step: 'receiving', received: 1, expected: 1 }) }, t('cloudReceiving', { percent: 100 })],
    [{ change: { server: null, waiting: false, copied: 0, started: false }, state: 'connecting', place: away() }, en.cloudChanging],
    [{ state: 'connecting', place: began() }, en.cloudReconnecting],
    [{ state: 'server_unreachable', place: began() }, en.cloudReconnecting],
    [{ place: began({ state: 'connecting' }) }, en.cloudReconnecting],
    [{ place: began() }, en.cloudChanging],
    [{ state: 'connecting', place: began({ state: 'working', files: 1, allFiles: 4 }) }, t('cloudSending', { percent: 25 })],
    [{ state: 'preparing', place: { ...began({ state: 'working', files: 1, allFiles: 4 }), going: false } }, en.cloudPreparing],
    [{ state: 'server_stopped', place: began(), change: { ...going, started: true } }, en.cloudStarting],
  ]
  for (const [change, label] of steps) {
    const view = show({ change: going, ...change })
    const mark = button(label)
    const percent = /\d+(?=%)/.exec(label)?.[0]
    expect(['data-verboo-cloud', 'aria-busy'].map(name => mark.getAttribute(name))).toEqual(['changing', 'true'])
    expect(mark.textContent).toBe(percent === undefined ? '' : `${percent}%`)
    // The ring that fills takes the place of the spinner.
    expect([spins(label), mark.querySelector('circle + circle')?.getAttribute('stroke-dasharray')])
      .toEqual([percent === undefined, percent === undefined ? undefined : `${percent} 100`])
    fireEvent.focus(mark)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe(label)
    fireEvent.click(mark)
    expect(view.openCloud).toHaveBeenCalledOnce()
    view.unmount()
  }
})

it.each([
  ['server_stopped', en.cloudStopped],
  ['server_suspended', en.cloudStopped],
  ['server_unverified', en.cloudUnavailable],
  ['unavailable', en.cloudUnavailable],
  ['connecting', en.cloudReconnecting],
  ['server_unreachable', en.cloudReconnecting],
] as const)('keeps a quiet mark when the server of a project in the cloud is %s', (state, label) => {
  show({ place: away(), state })
  expect(spins(label)).toBe(false)
  expect(['data-verboo-cloud', 'aria-busy'].map(name => button(label).getAttribute(name))).toEqual(['lost', 'false'])
})

it('shows files that need attention wherever the project works, which open the details', () => {
  const conflict = { path: 'a.ts', computer: 'changed', server: 'changed' } as const
  const problem = { path: 'b.ts', side: 'server', reason: 'link' } as const
  for (const [files, count] of [
    [null, 0], [filesOf(), 0], [filesOf({ state: 'emptied' }), 1], [filesOf({ state: 'missing' }), 1],
    [filesOf({ conflicts: [conflict], problems: [problem], more: 3 }), 5],
  ] as const) {
    const there = show({ place: away(files) })
    expect(screen.getAllByRole('button')).toHaveLength(count === 0 ? 1 : 2)
    there.unmount()
    const view = show({ place: placeOf({ files }) })
    expect(screen.queryAllByRole('button')).toHaveLength(count === 0 ? 0 : 1)
    if (count > 0) {
      fireEvent.click(button(t('cloudAttention', { count })))
      expect(view.openCloud).toHaveBeenCalledExactlyOnceWith(site.path)
    }
    view.unmount()
  }
})
