/** Verify that native sidebar tool calls respect tab ownership and confirmed results. */
import { afterEach, expect, it, vi } from 'vitest'
import type { TimerOptions } from 'node:timers'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { registerSidebarTools } from '../src/sidebar-tools.ts'

const clock = vi.hoisted(() => ({ elapsed: 0 }))
vi.mock(import('node:timers/promises'), async original => ({
  ...await original(),
  async setTimeout<T = undefined>(milliseconds = 1, value?: T, options?: TimerOptions): Promise<T> {
    options?.signal?.throwIfAborted()
    clock.elapsed += milliseconds
    return await Promise.resolve(value as T)
  },
}))

const tab = 'sidebar-tab-handle'
const page = 'https://fixture.example.invalid/project'
const observation = { status: 'observed', observationRef: 'fixture-observation', url: page }
const click = { observationRef: observation.observationRef, action: { type: 'click', targetRef: 'sample-control' } }
const expectedText = 'Fixture saved successfully'
const text = { ...click, expectedText }
const signal = new AbortController().signal
const roots: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  clock.elapsed = 0
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function fixture(withTransport = true) {
  const ctx = new Context()
  roots.push(ctx)
  vi.spyOn(Date, 'now').mockImplementation(() => 1_000_000 + clock.elapsed)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  const request = vi.fn<Context['desktopSidebarBrowser']['request']>(async (_session, command) => {
    switch (command.type) {
      case 'attach': return { status: 'attached', handle: tab, tabRef: 'fixture-tab' }
      case 'observe': return observation
      case 'listTabs': return { tabs: [{ tabRef: 'fixture-tab', active: true }] }
      case 'listDownloads': return { downloads: [] }
      default: throw new Error(`Unexpected native request for ${JSON.stringify(command.type)}`)
    }
  })
  const saveImage = vi.fn<Context['attachments']['saveImage']>().mockResolvedValue({
    attachmentId: 'fixture-image' as Awaited<ReturnType<Context['attachments']['saveImage']>>['attachmentId'],
    mediaType: 'image/webp', bytes: 1, width: 2, height: 3, name: 'Sidebar screenshot.png',
  })
  const agent = { session: { requestHeader: () => undefined }, options: { provider: 'fixture', model: 'vision' } } as Agent
  ctx.provide('llm', { resolveModelInfo: vi.fn(async () => ({ inputModalities: ['image'] })) })
  ctx.provide('attachments', { saveImage })
  if (withTransport) ctx.provide('desktopSidebarBrowser', { request })
  registerSidebarTools(ctx, ctx, 'fixture-conversation')
  const tool = (name: string) => {
    const registered = ctx.tools.get(`sidebar_browser_${name}`)
    if (registered === undefined) throw new Error(`Missing sidebar tool ${name}`)
    return registered
  }
  const invoke = (name: string, args: JsonValue = {}, lifetime = signal) => {
    const execution = { signal: lifetime, agent } as Parameters<ToolDefinition['execute']>[1]
    return tool(name).execute(args, execution)
  }
  const open = async () => { await invoke('open') }
  const observe = async () => { await invoke('observe') }
  return { request, saveImage, tool, invoke, open, observe }
}

it('lists only the conversation’s tabs and requires an attached tab for downloads', async () => {
  const f = await fixture()
  expect(await f.invoke('tabs')).toEqual({ tabs: [{ tabRef: 'fixture-tab', active: true }] })
  await expect(f.invoke('downloads')).rejects.toThrow('Attach the conversation')
  await expect(f.invoke('observe')).rejects.toThrow('Attach the conversation')
  await expect(f.invoke('open', { url: 'x'.repeat(8193) })).rejects.toThrow('address is too long')
  expect(await f.invoke('open', { url: page, newTab: true, reload: true, tabRef: 'fixture-tab' }))
    .toEqual({ status: 'attached', surface: 'right-sidebar', tabRef: 'fixture-tab' })
  expect(await f.invoke('downloads')).toEqual({ downloads: [] })
  expect(f.request.mock.calls).toEqual([
    ['fixture-conversation', { type: 'listTabs' }, signal],
    ['fixture-conversation', { type: 'attach', url: page, newTab: true, reload: true, tabRef: 'fixture-tab' }, signal],
    ['fixture-conversation', { type: 'listDownloads', handle: tab }, signal],
  ])
})

it('fails closed without the native transport or a valid reply', async () => {
  const unavailable = await fixture(false)
  await expect(unavailable.invoke('tabs')).rejects.toThrow('requires an open Verboo Code desktop window')
  const f = await fixture()
  for (const result of [null, [], 'unexpected']) {
    f.request.mockResolvedValueOnce(result)
    await expect(f.invoke('open')).rejects.toThrow('invalid result')
  }
  f.request.mockResolvedValueOnce({ status: 'attached', handle: 7 })
  expect(await f.invoke('open')).toMatchObject({ status: 'attached' })
  await expect(f.invoke('observe')).rejects.toThrow('Attach the conversation')
  f.request.mockResolvedValueOnce({})
  expect(await f.invoke('open')).toMatchObject({ status: 'unavailable' })
  f.request.mockResolvedValueOnce({ status: 'unavailable', reason: 'preparing' })
  expect(await f.invoke('open')).toMatchObject({ status: 'unavailable', reason: 'preparing' })
  f.request.mockResolvedValueOnce({ status: 'attached', handle: tab })
  expect(await f.invoke('open')).toMatchObject({ tabRef: null })
})

it('serializes attachment and drops a reply from the tab that was replaced', async () => {
  const f = await fixture()
  const switchTab = Promise.withResolvers<JsonValue>()
  f.request.mockReturnValueOnce(switchTab.promise)
  const attaching = f.invoke('open', { tabRef: 'fixture-tab' })
  expect(await f.invoke('open')).toEqual({ status: 'tab-switch-in-progress' })
  switchTab.resolve({ status: 'attached', handle: tab })
  await attaching
  const observed = Promise.withResolvers<JsonValue>()
  f.request.mockReturnValueOnce(observed.promise).mockResolvedValueOnce({ status: 'attached', handle: 'other-tab' })
  const observing = f.invoke('observe')
  await f.open()
  observed.resolve(observation)
  expect(await observing).toMatchObject({ status: 'tab-changed', dispatched: false })
  expect(await f.invoke('act', click)).toMatchObject({ status: 'stale', dispatched: false })
})

it('observes the exact tab after the user interrupts navigation and after a page settles', async () => {
  const f = await fixture()
  f.request.mockResolvedValueOnce({ status: 'paused', handle: tab })
    .mockResolvedValueOnce({ status: 'paused' }).mockResolvedValueOnce({ status: 'settling' })
    .mockResolvedValueOnce({ status: 'interrupted' })
  expect(await f.invoke('open')).toMatchObject({ status: 'interrupted', dispatched: false, observation })
  expect(clock.elapsed).toBe(1100)
  f.request.mockResolvedValueOnce({ status: 'paused' })
  expect(await f.invoke('open')).toMatchObject({ status: 'paused' })
  await f.open()
  f.request.mockResolvedValueOnce({ status: 'observed', observationRef: 123 })
  expect(await f.invoke('observe')).toMatchObject({ status: 'observed', observationRef: 123 })
  expect(await f.invoke('act', click)).toMatchObject({ status: 'stale' })
  f.request.mockResolvedValue({ status: 'settling' })
  expect(await f.invoke('observe')).toMatchObject({ status: 'page-still-changing' })
})

it('requires a fresh observation and lets the user complete sensitive input', async () => {
  const f = await fixture()
  await f.open()
  expect(await f.invoke('act', click)).toMatchObject({ status: 'stale', dispatched: false })
  f.request.mockResolvedValueOnce({ ...observation, needsHumanInput: true })
  await f.observe()
  expect(await f.invoke('act', click)).toMatchObject({ status: 'human-input-required', dispatched: false })
  expect(await f.invoke('act', { ...click, observationRef: 'old-observation' })).toMatchObject({ status: 'stale', dispatched: false })
  expect(f.request.mock.calls.some(([, command]) => command.type === 'act')).toBe(false)
  await f.observe()
  f.request.mockResolvedValueOnce({ status: 'applied', dispatched: true })
  expect(await f.invoke('act', click)).toEqual({ status: 'applied', dispatched: true })
  expect(await f.invoke('act', click)).toMatchObject({ status: 'stale', dispatched: false })
})

it('rejects ambiguous or unsafe confirmation labels without dispatching', async () => {
  const f = await fixture()
  await f.open()
  await f.observe()
  for (const expectedText of ['', ' short ', 'é'.repeat(257)]) {
    expect(await f.invoke('act', { ...click, expectedText })).toMatchObject({ status: 'invalid-evidence', dispatched: false })
  }
  const typed = { ...text, action: { type: 'type', targetRef: 'fixture-field', text: 'sample note' } }
  expect(await f.invoke('act', typed)).toMatchObject({ status: 'invalid-evidence' })
  for (const url of [null, 'invalid']) {
    f.request.mockResolvedValueOnce({ ...observation, url })
    await f.observe()
    expect(await f.invoke('act', text)).toMatchObject({ status: 'invalid-evidence' })
  }
  expect(f.request.mock.calls.some(([, command]) => command.type === 'act')).toBe(false)
})

it('retains a single pending receipt and verifies it against its original page', async () => {
  const f = await fixture()
  await f.open()
  await f.observe()
  const pending = Promise.withResolvers<JsonValue>()
  f.request.mockReturnValueOnce(pending.promise)
  const action = f.invoke('act', { ...click, expectedText: '   Fixture   saved successfully   ' })
  expect(await f.invoke('open', { tabRef: 'another-tab' })).toMatchObject({ status: 'action-in-progress' })
  expect(await f.invoke('act', click)).toMatchObject({ status: 'action-in-progress', dispatched: false })
  f.request.mockResolvedValueOnce({ status: 'paused' }).mockResolvedValueOnce({ status: 'evidence-missing' })
    .mockResolvedValueOnce({ status: 'settling' }).mockResolvedValueOnce({ status: 'interrupted' })
    .mockResolvedValueOnce({ status: 'stale' }).mockResolvedValueOnce({ status: 'verified', expectedText })
  pending.resolve({ status: 'applied', dispatched: true })
  expect(await action).toMatchObject({ status: 'verified', dispatched: true, expectedText })
  expect(f.request.mock.calls[2]?.[1]).toMatchObject({ type: 'act', handle: tab, expectedText })
  expect(f.request.mock.calls.slice(3).map(([, command]) => command)).toEqual(Array.from({ length: 6 }, () => ({
    type: 'verify', handle: tab, origin: new URL(page).origin, expectedText,
  })))
  expect(await f.invoke('open')).toMatchObject({ status: 'attached' })
})

it('locks further writes until an uncertain receipt is recovered by read-only observation', async () => {
  const f = await fixture()
  await f.open()
  await f.observe()
  f.request.mockRejectedValueOnce(new Error('Fixture native response lost')).mockRejectedValueOnce(new Error('Temporarily offline'))
  expect(await f.invoke('act', text)).toMatchObject({ status: 'unverified', expectedText })
  f.request.mockResolvedValueOnce({ status: 'evidence-missing' })
  expect(await f.invoke('act', click)).toMatchObject({ status: 'unverified', dispatched: false })
  f.request.mockResolvedValueOnce({ status: 'verified', expectedText })
  expect(await f.invoke('observe')).toMatchObject({ ...observation, verification: { status: 'verified' } })
  expect(f.request.mock.calls.filter(([, command]) => command.type === 'act')).toHaveLength(1)
  await f.open()
})

it('keeps an unknown receipt through the deadline or a cancelled verification', async () => {
  const f = await fixture()
  await f.open()
  await f.observe()
  f.request.mockResolvedValue({ status: 'evidence-missing' }).mockResolvedValueOnce({ status: 'applied', dispatched: true })
  expect(await f.invoke('act', text)).toMatchObject({ status: 'unverified', dispatched: true })
  expect(clock.elapsed).toBe(7_000)
  const stopped = new AbortController()
  f.request.mockImplementationOnce(async () => {
    const error = new Error('Fixture verification cancelled')
    stopped.abort(error)
    return Promise.reject(error)
  })
  await expect(f.invoke('open', {}, stopped.signal)).rejects.toThrow('Fixture verification cancelled')
  f.request.mockResolvedValueOnce({ status: 'verified', expectedText })
  expect(await f.invoke('open')).toMatchObject({ status: 'verified' })
})

it('does not clear a new receipt when a parallel read verifies an earlier action', async () => {
  const f = await fixture()
  await f.open()
  await f.observe()
  f.request.mockResolvedValueOnce({ status: 'outcome-unknown' }).mockResolvedValueOnce({ status: 'evidence-unavailable' })
  expect(await f.invoke('act', text)).toMatchObject({ status: 'unverified' })
  const previous = Promise.withResolvers<JsonValue>()
  f.request.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({ status: 'verified', expectedText })
  const verifying = f.invoke('open')
  expect(await f.invoke('open')).toMatchObject({ status: 'verified' })
  await f.observe()
  const current = Promise.withResolvers<JsonValue>()
  const secondText = 'Second fixture saved'
  f.request.mockReturnValueOnce(current.promise)
  const acting = f.invoke('act', { ...click, expectedText: secondText })
  previous.resolve({ status: 'verified', expectedText })
  await verifying
  expect(await f.invoke('act', click)).toMatchObject({ status: 'action-in-progress', dispatched: false })
  f.request.mockResolvedValueOnce({ status: 'verified', expectedText: secondText })
  current.resolve({ status: 'applied', dispatched: true })
  expect(await acting).toMatchObject({ status: 'verified', expectedText: secondText })
})

it.each([
  ['interrupted', 'interrupted'], ['paused', 'interrupted'], ['stale', 'stale'], ['settling', 'settling'],
] as const)('reconciles %s when the native tab did not dispatch', async (reported, status) => {
  const f = await fixture()
  await f.open()
  await f.observe()
  f.request.mockResolvedValueOnce({ status: reported, dispatched: false })
  expect(await f.invoke('act', text)).toMatchObject({ status, dispatched: false, reconciliationRequired: true, observation })
  expect(f.request.mock.calls.some(([, command]) => command.type === 'verify')).toBe(false)
  expect(await f.invoke('open')).toMatchObject({ status: 'attached' })
})

it.each(['outcome-unknown', 'evidence-required', 'evidence-already-visible'] as const)('reports the %s result associated with the requested action', async (status) => {
  const f = await fixture()
  await f.open()
  await f.observe()
  f.request.mockResolvedValueOnce({ status })
  const result = await f.invoke('act', click)
  expect(result).toMatchObject({ status })
  expect(result).toHaveProperty('note')
  await f.observe()
  f.request.mockRejectedValueOnce(new Error('Fixture action did not receive a reply'))
  await expect(f.invoke('act', click)).rejects.toThrow('did not receive a reply')
})

it('checks only validated read-only style targets and retries unsettled presentation', async () => {
  const f = await fixture()
  const check = { url: page, selector: '.fixture', styles: { width: '10px' } }
  for (const url of ['invalid', 'file:///fixture', 'https://user@fixture.example.invalid', 'https://:pass@fixture.example.invalid',
    `${page}?filter=x`, `${page}#fragment`, `${page}/${'x'.repeat(8192)}`]) {
    expect(await f.invoke('check_styles', { ...check, url })).toEqual({ status: 'invalid-style-request' })
  }
  for (const selector of ['', 'x'.repeat(513)]) {
    expect(await f.invoke('check_styles', { ...check, selector })).toEqual({ status: 'invalid-style-request' })
  }
  expect(await f.invoke('check_styles', { ...check, styles: {} })).toEqual({ status: 'invalid-style-request' })
  expect(f.request).not.toHaveBeenCalled()
  await f.open()
  f.request.mockResolvedValueOnce({ status: 'settling' }).mockResolvedValueOnce({ status: 'stale' })
    .mockResolvedValueOnce({ status: 'target-unavailable' }).mockResolvedValueOnce({ status: 'style-mismatch' })
    .mockResolvedValueOnce({ status: 'verified' })
  expect(await f.invoke('check_styles', check)).toEqual({ status: 'verified' })
  expect(f.request.mock.calls.slice(1).every(([, command]) => command.type === 'checkStyles' && command.handle === tab)).toBe(true)
  f.request.mockResolvedValue({ status: 'style-mismatch' })
  expect(await f.invoke('check_styles', check)).toEqual({ status: 'style-mismatch' })
  expect(clock.elapsed).toBe(4_400)
})

it('preserves protected pages and respects the visible-tab screenshot boundary', async () => {
  const f = await fixture()
  await f.open()
  for (const result of [{}, { status: 'page-unavailable' }, { status: 'observed', observationRef: 7 }]) {
    f.request.mockResolvedValueOnce(result)
    expect(await f.invoke('screenshot')).toEqual({ status: result.status ?? 'unavailable' })
  }
  f.request.mockResolvedValueOnce({ ...observation, needsHumanInput: true })
  expect(await f.invoke('screenshot')).toEqual({ status: 'needs-human-input' })
  const pending = Promise.withResolvers<JsonValue>()
  f.request.mockResolvedValueOnce(observation).mockReturnValueOnce(pending.promise)
  const capturing = f.invoke('screenshot')
  await vi.waitFor(() => { expect(f.request.mock.lastCall?.[1].type).toBe('screenshot') })
  f.request.mockResolvedValueOnce({ status: 'attached', handle: 'different-tab' })
  await f.open()
  pending.resolve({ status: 'viewport-captured', image: 'eA==' })
  expect(await capturing).toEqual({ status: 'tab-changed' })
  expect(f.saveImage).not.toHaveBeenCalled()
})

it('sanitizes screenshot bytes and projects accepted images through the attachment service', async () => {
  const f = await fixture()
  await f.open()
  for (const reply of [{}, { status: 'viewport-unavailable' }]) {
    f.request.mockResolvedValueOnce(observation).mockResolvedValueOnce(reply)
    expect(await f.invoke('screenshot')).toEqual({ status: reply.status ?? 'unavailable' })
  }
  for (const image of [null, '', 'x'.repeat(3 * 1024 * 1024 + 1), 'eA']) {
    f.request.mockResolvedValueOnce(observation).mockResolvedValueOnce({ status: 'viewport-captured', image })
    expect(await f.invoke('screenshot')).toEqual({ status: 'image-invalid' })
  }
  const aborted = new AbortController()
  f.request.mockResolvedValueOnce(observation).mockImplementationOnce(async () => {
    aborted.abort(new Error('Fixture viewport closed'))
    return Promise.resolve({ status: 'viewport-captured', image: 'eA==' })
  })
  await expect(f.invoke('screenshot', {}, aborted.signal)).rejects.toThrow('Fixture viewport closed')
  expect(f.saveImage).not.toHaveBeenCalled()
  f.request.mockResolvedValueOnce(observation).mockResolvedValueOnce({ status: 'viewport-captured', image: 'eA==' })
  const value = { status: 'viewport-captured',
    attachment: { attachmentId: 'fixture-image', mediaType: 'image/webp', bytes: 1, width: 2, height: 3 } }
  expect(await f.invoke('screenshot')).toEqual(value)
  expect(f.saveImage).toHaveBeenCalledExactlyOnceWith({ data: Buffer.from('x'), mediaType: 'image/png', name: 'Sidebar screenshot.png' })
  f.request.mockResolvedValueOnce(observation).mockResolvedValueOnce({ status: 'viewport-captured', image: 'eA==', mediaType: 'image/jpeg' })
  expect(await f.invoke('screenshot')).toEqual(value)
  expect(f.saveImage).toHaveBeenLastCalledWith({ data: Buffer.from('x'), mediaType: 'image/jpeg', name: 'Sidebar screenshot.png' })
  f.request.mockResolvedValueOnce(observation).mockResolvedValueOnce({ status: 'viewport-captured', image: 'eA==', mediaType: 'image/svg+xml' })
  expect(await f.invoke('screenshot')).toEqual({ status: 'image-invalid' })
  const output = f.tool('screenshot').output
  expect(output.render({}, value)).toEqual([
    { type: 'text', text: JSON.stringify({ status: value.status }, null, 2) },
    { type: 'image', attachment: { ...value.attachment, name: 'Sidebar screenshot.png' } },
  ])
  for (const attachment of [undefined, null, [], 'invalid', { bytes: 1 }, { attachmentId: 'a' },
    { attachmentId: 'a', bytes: 1 }, { attachmentId: 'a', bytes: 1, width: 2 },
    { ...value.attachment, mediaType: 'application/pdf' }]) {
    const incomplete = { status: value.status, ...(attachment === undefined ? {} : { attachment }) }
    expect(output.render({}, incomplete)).toEqual([{ type: 'text', text: JSON.stringify(incomplete, null, 2) }])
  }
})
