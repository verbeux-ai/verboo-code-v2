// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CloudFilesState } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { CloudSnapshot } from '../src/client/cloud.ts'
import { CloudToggle } from '../src/client/CloudToggle.tsx'
import { en } from '../src/client/locales.ts'
import { filesOf, lab, placeOf, shop, snapshotOf, t } from './cloud-fixture.client.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function show(change: Partial<CloudSnapshot> = {}) {
  const cloud = snapshotOf(change)
  const actions = { toggleCloud: vi.fn(), openCloud: vi.fn() }
  const view = render(<CloudToggle t={t} useCloud={select => select(cloud)} {...actions} />)
  return { ...actions, ...view }
}
const button = (name: string) => screen.getByRole('button', { name })
const spins = (name: string) => button(name).querySelector('svg')?.hasAttribute('class') === true
const away = (files: CloudFilesState | null = null) => placeOf({ away: true, files })
const going = { server: shop, waiting: false, copied: 0 }

it('is absent without the cloud, a project or a server to go to', () => {
  for (const change of [{ available: false }, { project: null }, { servers: [] }, { servers: [], place: placeOf() }]) {
    const view = show(change)
    expect(view.container.childElementCount).toBe(0)
    view.unmount()
  }
  show({ servers: [], place: away() })
  expect(button(en.cloudMode).getAttribute('aria-pressed')).toBe('true')
})

it('tells the side of the project and what a click does', () => {
  for (const [change, side, pressed, hint] of [
    [{}, 'computer', 'false', en.cloudTurnOn],
    [{ place: placeOf() }, 'computer', 'false', en.cloudTurnOn],
    [{ place: away() }, 'server', 'true', en.cloudTurnOff],
  ] as const) {
    const view = show(change)
    expect(view.container.querySelector('[data-verboo-cloud]')?.getAttribute('data-verboo-cloud')).toBe(side)
    const toggle = button(en.cloudMode)
    expect(toggle.getAttribute('aria-pressed')).toBe(pressed)
    expect(toggle.getAttribute('aria-busy')).toBe('false')
    expect(spins(en.cloudMode)).toBe(false)
    fireEvent.focus(toggle)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe(hint)
    fireEvent.click(toggle)
    expect(view.toggleCloud).toHaveBeenCalledOnce()
    view.unmount()
  }
})

it('names the step of a change and what a click does meanwhile', () => {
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
    [{ change: { server: null, waiting: true, copied: 0 }, place: away() }, en.cloudWaiting],
    [{}, en.cloudChanging],
    [{ place: placeOf({ files: filesOf() }) }, en.cloudChanging],
    [{ place: copying(0, 0) }, en.cloudChanging],
    [{ place: copying(1, 3) }, t('cloudSending', { percent: 33 })],
    [{ change: { ...going, copied: 99 }, place: copying(1, 3) }, t('cloudSending', { percent: 99 })],
    [{ change: { ...going, copied: 99 }, place: placeOf({ files: filesOf() }) }, en.cloudChanging],
    [{ place: copying(1, 3, { received: 5, expected: 10 }) }, t('cloudSending', { percent: 50 })],
    [{ place: copying(3, 3, { step: 'receiving', received: 1, expected: 1 }) }, t('cloudReceiving', { percent: 100 })],
    [{ change: { server: null, waiting: false, copied: 0 }, state: 'connecting', place: away() }, en.cloudChanging],
  ]
  for (const [change, label] of steps) {
    const view = show({ change: going, ...change })
    const toggle = button(label)
    expect(toggle.getAttribute('aria-busy')).toBe('true')
    expect(spins(label)).toBe(true)
    expect(toggle.getAttribute('aria-pressed')).toBe(String(change.change?.server !== null))
    fireEvent.focus(toggle)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe(en.cloudProgress)
    fireEvent.click(toggle)
    expect(view.toggleCloud).toHaveBeenCalledOnce()
    view.unmount()
  }
})

it.each([
  ['server_stopped', en.cloudStopped, false],
  ['server_suspended', en.cloudStopped, false],
  ['server_unverified', en.cloudUnavailable, false],
  ['unavailable', en.cloudUnavailable, false],
  ['connecting', en.cloudReconnecting, true],
  ['server_unreachable', en.cloudReconnecting, true],
] as const)('tells when the server of a project in the cloud is %s', (state, label, busy) => {
  show({ place: away(), state })
  expect(spins(label)).toBe(busy)
  expect(button(label).getAttribute('aria-busy')).toBe(String(busy))
})

it('opens the details once there is something to see and counts the files that need attention', () => {
  const plain = show()
  expect(screen.getAllByRole('button')).toHaveLength(1)
  plain.unmount()
  show({ servers: [{ id: shop, name: 'Shop', status: 'running' }, { id: lab, name: 'Lab', status: 'running' }] })
  expect(button(en.cloudDetails)).toBeTruthy()
  cleanup()
  const conflict = { path: 'a.ts', computer: 'changed', server: 'changed' } as const
  const problem = { path: 'b.ts', side: 'server', reason: 'link' } as const
  for (const [files, count] of [
    [null, 0], [filesOf(), 0], [filesOf({ state: 'emptied' }), 1], [filesOf({ state: 'missing' }), 1],
    [filesOf({ conflicts: [conflict], problems: [problem], more: 3 }), 5],
  ] as const) {
    const view = show({ place: placeOf({ files }) })
    const more = button(count === 0 ? en.cloudDetails : t('cloudAttention', { count }))
    expect(more.hasAttribute('data-attention')).toBe(count > 0)
    fireEvent.click(more)
    expect(view.openCloud).toHaveBeenCalledOnce()
    expect(view.toggleCloud).not.toHaveBeenCalled()
    view.unmount()
  }
})
