// @vitest-environment jsdom
/** The web address of a task: shown, copied, replaced and closed. */
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ScheduleCatalogEntry, ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ScheduleAddress, ScheduleAddresses } from '../src/client/addresses.ts'
import { TaskAddress } from '../src/client/TaskAddress.tsx'
import { en } from '../src/client/task-manager-locales.ts'

const t = makeTranslate(en)
const base = {
  id: 'task-1' as ScheduleId, title: 'Orders', prompt: 'Check the order', scheduledAt: '2027-01-01T09:00:00.000Z', status: 'active',
  target: { kind: 'session', sessionId: 'talk' as SessionId }, involvedSessionIds: [], createdAt: '2027-01-01T09:00:00.000Z',
} satisfies Partial<ScheduleCatalogEntry>
const hook: ScheduleCatalogEntry = { ...base, kind: 'hook' }
const daily: ScheduleCatalogEntry = { ...base, kind: 'daily', time: '09:00:00', timeZone: 'UTC' }
const open = (url = 'https://code.verboo.ai/api/hooks/one', lastAt: string | null = null): ScheduleAddress => ({ state: 'open', url, lastAt })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

async function show(task: ScheduleCatalogEntry, ...answers: ScheduleAddress[]) {
  const request = vi.fn<ScheduleAddresses['request']>(async () => answers.length > 1 ? answers.shift()! : answers[0]!)
  const addresses = { offered: () => true, request }
  const view = render(<TaskAddress task={task} addresses={addresses} t={t} />)
  const pass = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
  await pass()
  return { ...view, request, pass, actions: () => request.mock.calls.map(([, action]) => action), again: (next: ScheduleCatalogEntry) => {
    view.rerender(<TaskAddress task={next} addresses={addresses} t={t} />)
  } }
}
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: en['address.title'] })
const toggle = () => screen.getByRole<HTMLButtonElement>('switch', { name: en['address.also'] })

it('opens the address of a task without a schedule, and follows its latest request', async () => {
  const view = await show(hook, { state: 'waiting' }, { state: 'closed' }, open(), open(undefined, '2027-01-01T12:00:00Z'))
  expect(screen.getByRole('status').textContent).toBe(en['address.preparing'])
  await view.pass(3_000)
  expect(view.actions()).toEqual(['read', 'read', 'open'])
  expect(field().value).toBe('https://code.verboo.ai/api/hooks/one')
  expect(screen.getByText(en['address.never'])).toBeTruthy()
  await view.pass(15_000)
  expect(screen.getByText(/^Last request: Jan 1/)).toBeTruthy()
  expect(screen.queryByRole('switch')).toBeNull()
  view.again({ ...hook, status: 'paused' })
  expect(screen.getByRole('status').textContent).toBe(en['address.paused'])
  view.unmount()
  await view.pass(60_000)
  expect(view.request).toHaveBeenCalledTimes(4)
  expect(view.request.mock.calls.at(-1)?.[2].aborted).toBe(true)
})

it('leaves an answer that arrives after the task is no longer shown', async () => {
  let answer: ((address: ScheduleAddress) => void) | undefined
  const request = vi.fn<ScheduleAddresses['request']>(() => new Promise((resolve) => { answer = resolve }))
  const view = render(<TaskAddress task={hook} addresses={{ offered: () => true, request }} t={t} />)
  view.unmount()
  answer?.({ state: 'closed' })
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(request).toHaveBeenCalledOnce()
})

it('copies the address', async () => {
  const write = vi.fn(async () => undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText: write } })
  const view = await show(hook, open())
  fireEvent.focus(field())
  expect(field().selectionEnd).toBe(field().value.length)
  fireEvent.click(screen.getByRole('button', { name: en['address.copy'] }))
  await view.pass()
  expect(write).toHaveBeenCalledExactlyOnceWith(field().value)
  expect(screen.getByRole('button', { name: en['address.copied'] })).toBeTruthy()
  vi.unstubAllGlobals()
})

it('replaces the address only after the user confirms', async () => {
  const view = await show(hook, open(), open('https://code.verboo.ai/api/hooks/two'))
  const ask = () => {
    fireEvent.click(screen.getByRole('button', { name: en['address.renew'] }))
    return within(screen.getByRole('dialog', { name: en['address.renewTitle'] }))
  }
  fireEvent.click(ask().getByRole('button', { name: en['delete.cancel'] }))
  ask()
  fireEvent.keyDown(document, { key: 'Escape' })
  await view.pass()
  expect(view.actions()).toEqual(['read'])
  fireEvent.click(ask().getByRole('button', { name: en['address.renew'] }))
  await view.pass()
  expect(view.actions().slice(0, 2)).toEqual(['read', 'renew'])
  expect(field().value).toBe('https://code.verboo.ai/api/hooks/two')
})

it('adds an address to a task with a schedule, and takes it away', async () => {
  const view = await show(daily, { state: 'closed' }, open(), open(), { state: 'closed' })
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(toggle())
  expect([toggle().getAttribute('aria-checked'), toggle().disabled, screen.getByRole('status').textContent])
    .toEqual(['true', true, en['address.preparing']])
  await view.pass()
  expect(field().value).toBe('https://code.verboo.ai/api/hooks/one')
  fireEvent.click(toggle())
  fireEvent.click(within(screen.getByRole('dialog', { name: en['address.closeTitle'] })).getByRole('button', { name: en['address.close'] }))
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  await view.pass()
  expect(view.actions().slice(0, 4)).toEqual(['read', 'open', 'read', 'close'])
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(toggle().disabled).toBe(false)
})

it.each([
  ['here', en['address.here']], ['unavailable', en['address.unavailable']],
] as const)('says why there is no address: %s', async (state, text) => {
  const { unmount } = await show(hook, { state })
  expect(screen.getByRole('status').textContent).toBe(text)
  unmount()
  await show(daily, { state })
  expect(toggle().disabled).toBe(true)
  expect(screen.getByText(text)).toBeTruthy()
})

it('keeps the known address while the server does not answer, and tries again', async () => {
  const view = await show(hook, open(), { state: 'failed' }, open())
  await view.pass(15_000)
  expect(screen.getByRole('alert').textContent).toBe(en['address.failed'])
  expect(field().value).toBe('https://code.verboo.ai/api/hooks/one')
  await view.pass(3_000)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('is not offered to a task that runs once, and waits for the first answer of the others', async () => {
  const all: ScheduleCatalogEntry[] = [
    { ...base, kind: 'at' }, { ...base, kind: 'after', afterSeconds: 60 },
    { ...base, kind: 'rrule', rrule: 'DTSTART:20270101T090000Z\nRRULE:FREQ=DAILY;COUNT=1' },
  ]
  for (const once of all) {
    const view = await show(once, { state: 'closed' })
    expect([view.request.mock.calls.length, view.container.childElementCount]).toEqual([0, 0])
    view.unmount()
  }
  const addresses = { offered: () => true, request: () => new Promise<ScheduleAddress>(() => undefined) }
  expect(render(<TaskAddress task={daily} addresses={addresses} t={t} />).container.childElementCount).toBe(0)
})
