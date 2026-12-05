import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { desktopComputerTool } from '../src/desktop.ts'

const window = { pid: 9, window_id: 7, app_name: 'Test app', title: 'Draft' }
const signal = new AbortController().signal
const exec = { signal, agent: {}, callId: ToolCallId('desktop-test') } as ToolRunContext
const action = { action: 'click', pid: 9, window_id: 7, x: 20, y: 25 }
const list = (title = 'Draft') => ({ content: [], structuredContent: { windows: [{ ...window, title }] } })
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

afterEach(() => { Object.defineProperty(process, 'platform', originalPlatform) })

it('requires approval and declines input without dispatching native input', async () => {
  const ctx = new Context()
  const request = vi.fn(async () => 'rejected')
  ctx.provide('approval', { request })
  const call = vi.fn(async () => list())
  const tool = desktopComputerTool(ctx, call, signal)
  await expect(tool.execute(action, exec)).rejects.toThrow('declined')
  expect(call.mock.calls).toHaveLength(1)
  expect(call).toHaveBeenCalledWith('list_windows', { pid: 9, on_screen_only: true }, expect.any(AbortSignal))
  const englishReason: unknown = expect.stringContaining('Test app · Draft · click')
  const displayReason: unknown = expect.objectContaining({ en: englishReason })
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ displayReason }))
})

it('refuses the Verboo Desktop process name on Windows before requesting approval', async () => {
  const call = vi.fn(async () => ({
    structuredContent: { windows: [{ ...window, app_name: 'verboo-code-desktop.exe' }] },
  }))
  const tool = desktopComputerTool(new Context(), call, signal)
  await expect(tool.execute(action, exec)).rejects.toThrow('Use the workspace tools or take control')
  expect(call).toHaveBeenCalledTimes(1)
})

it('rejects a changed approval target and sends input only to an exact, revalidated window', async () => {
  const ctx = new Context()
  ctx.provide('approval', { request: async () => 'allowed-once' })
  const call = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list('Other document')).mockResolvedValue(list())
  const tool = desktopComputerTool(ctx, call, signal)
  await expect(tool.execute(action, exec)).rejects.toThrow('changed during approval')
  expect(call).toHaveBeenCalledTimes(2)
  await tool.execute(action, exec)
  expect(call).toHaveBeenLastCalledWith('click', { pid: 9, window_id: 7, x: 20, y: 25, delivery_mode: 'background' }, expect.any(AbortSignal))
})

it('does not capture a window if the conversation model cannot receive images', async () => {
  const ctx = new Context()
  ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: ['text'] }) })
  const call = vi.fn(async () => list())
  const tool = desktopComputerTool(ctx, call, signal)
  const execution = {
    ...exec,
    agent: { session: { requestHeader: () => undefined }, options: { provider: 'fixture', model: 'text-only' } },
  } as ToolRunContext
  await expect(tool.execute({ action: 'screenshot', pid: 9, window_id: 7 }, execution)).rejects.toThrow('model that accepts images')
  expect(call).not.toHaveBeenCalled()
})

it('reports a missing window capture when the driver returns only text', async () => {
  const ctx = new Context()
  ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) })
  ctx.provide('approval', { request: async () => 'allowed-once' })
  const call = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list())
    .mockResolvedValueOnce({ content: [{ type: 'text', text: 'Capture unavailable' }] })
  const tool = desktopComputerTool(ctx, call, signal, true)
  const execution = {
    ...exec,
    agent: { session: { requestHeader: () => undefined }, options: { provider: 'fixture', model: 'vision' } },
  } as ToolRunContext

  await expect(tool.execute({ action: 'screenshot', pid: 9, window_id: 7 }, execution)).rejects.toThrow('did not return a window screenshot')
  expect(call).toHaveBeenLastCalledWith('get_window_state', expect.objectContaining({
    pid: 9, window_id: 7, include_accessibility_tree: false, include_screenshot: true,
  }), expect.any(AbortSignal))
})

it('drops a pending action if the conversation cancels while the approval is open', async () => {
  const ctx = new Context()
  const opened = Promise.withResolvers<undefined>()
  const answer = Promise.withResolvers<'allowed-once'>()
  ctx.provide('approval', {
    request: () => {
      opened.resolve(undefined)
      return answer.promise
    },
  })
  const call = vi.fn(async () => list())
  const tool = desktopComputerTool(ctx, call, signal)
  const controller = new AbortController()
  const result = tool.execute(action, { ...exec, signal: controller.signal })
  await opened.promise
  controller.abort(new Error('Conversation cancelled'))
  answer.resolve('allowed-once')
  await expect(result).rejects.toThrow('Conversation cancelled')
  expect(call.mock.calls).toHaveLength(1)
})

it('uses window-scoped accessibility input on Wayland and refuses raw input before approval', async () => {
  const ctx = new Context()
  const request = vi.fn(async () => 'allowed-once')
  ctx.provide('approval', { request })
  const call = vi.fn(async () => list())
  const tool = desktopComputerTool(ctx, call, signal, true)

  await expect(tool.execute({ ...action, delivery_mode: 'foreground' }, exec)).rejects.toThrow('Wayland input requires')
  expect(call).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()

  const scoped = { pid: 9, window_id: 7, element_token: 's00000001:0' }
  await tool.execute({ action: 'click', ...scoped }, exec)
  expect(call).toHaveBeenLastCalledWith('click', { ...scoped, delivery_mode: 'background' }, expect.any(AbortSignal))
  await tool.execute({ action: 'type_text', ...scoped, text: 'Test value' }, exec)
  expect(call).toHaveBeenLastCalledWith('type_text', { ...scoped, text: 'Test value', delivery_mode: 'background' }, expect.any(AbortSignal))
  expect(request).toHaveBeenCalledTimes(2)
})

it('rejects a degraded Wayland tree as proof of a window state', async () => {
  const ctx = new Context()
  ctx.provide('approval', { request: async () => 'allowed-once' })
  const call = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list())
    .mockResolvedValueOnce({ content: [{ type: 'text', text: 'Window' }], structuredContent: { degraded: true } })
  const tool = desktopComputerTool(ctx, call, signal, true)
  await expect(tool.execute({ action: 'observe', pid: 9, window_id: 7 }, exec))
    .rejects.toThrow('could not read the window accessibility tree reliably')
})

it.each([
  [{ action: 'click', x: 20 }, 'Supply both coordinates'],
  [{ action: 'click', y: 25 }, 'Supply both coordinates'],
  [{ action: 'right_click' }, 'Select a target'],
  [{ action: 'drag', x: 1, y: 2, to_x: 4 }, 'requires start and end coordinates'],
  [{ action: 'type_text' }, 'Provide the text'],
  [{ action: 'press_key' }, 'Provide one key'],
  [{ action: 'scroll' }, 'Provide a scroll direction'],
] as const)('refuses incomplete native input %j without requesting approval', async (input, reason) => {
  const ctx = new Context()
  const request = vi.fn()
  const call = vi.fn()
  ctx.provide('approval', { request })
  const tool = desktopComputerTool(ctx, call, signal)
  await expect(tool.execute({ pid: 9, window_id: 7, ...input }, exec)).rejects.toThrow(reason)
  expect(request).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
})

it.each([
  ['drag', { x: 1, y: 2, to_x: 3, to_y: 4 }, { from_x: 1, from_y: 2, to_x: 3, to_y: 4 }],
  ['press_key', { key: 'escape' }, { key: 'escape' }],
  ['scroll', { direction: 'down', x: 2, y: 3 }, { direction: 'down', x: 2, y: 3 }],
] as const)('dispatches the approved %s to only the selected window', async (action, input, projected) => {
  const ctx = new Context()
  ctx.provide('approval', { request: async () => 'allowed-once' })
  const call = vi.fn(async () => list())
  const tool = desktopComputerTool(ctx, call, signal)
  await tool.execute({ action, pid: 9, window_id: 7, ...input }, exec)
  expect(call).toHaveBeenLastCalledWith(action, {
    pid: 9, window_id: 7, ...projected, delivery_mode: 'background',
  }, expect.any(AbortSignal))
})

it('requires a conversation approval even for window discovery', async () => {
  const ctx = new Context()
  const call = vi.fn()
  await expect(desktopComputerTool(ctx, call, signal).execute({ action: 'windows' }, exec)).rejects.toThrow('conversation approval')
  expect(call).not.toHaveBeenCalled()
  const request = vi.fn(async () => 'allowed-once')
  ctx.provide('approval', { request })
  call.mockResolvedValue(list())
  const tool = desktopComputerTool(ctx, call, signal)
  await tool.execute({ action: 'windows' }, exec)
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ reason: 'Allow Computer Use to list open windows?' }))
  expect(call).toHaveBeenCalledExactlyOnceWith('list_windows', { on_screen_only: true }, expect.any(AbortSignal))
})

it('rejects a missing target or a window which closed before approval', async () => {
  const ctx = new Context()
  const request = vi.fn()
  ctx.provide('approval', { request })
  const call = vi.fn(async () => ({ content: [], structuredContent: { windows: [] } }))
  const tool = desktopComputerTool(ctx, call, signal)
  await expect(tool.execute({ action: 'observe', pid: 9 }, exec)).rejects.toThrow('select one exact window')
  expect(call).not.toHaveBeenCalled()
  await expect(tool.execute({ action: 'observe', pid: 9, window_id: 7 }, exec)).rejects.toThrow('no longer available')
  expect(request).not.toHaveBeenCalled()
})

it('serializes native requests until the approved operation settles', async () => {
  const ctx = new Context()
  const requested = Promise.withResolvers<undefined>()
  const approval = Promise.withResolvers<'allowed-once'>()
  ctx.provide('approval', {
    request: () => {
      requested.resolve(undefined)
      return approval.promise
    },
  })
  const call = vi.fn(async () => list())
  const tool = desktopComputerTool(ctx, call, signal)
  const first = tool.execute({ action: 'windows' }, exec)
  try {
    await requested.promise
    await expect(tool.execute({ action: 'windows' }, exec)).rejects.toThrow('operation is in progress')
    expect(call).not.toHaveBeenCalled()
  } finally {
    approval.resolve('allowed-once')
    await first
  }
  await tool.execute({ action: 'windows' }, exec)
  expect(call).toHaveBeenCalledTimes(2)
})

it('applies the Windows accessibility deadline and omits an absent title from the prompt', async () => {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' })
  const ctx = new Context()
  const request = vi.fn(async () => 'allowed-once')
  ctx.provide('approval', { request })
  const unnamed = { content: [], structuredContent: { windows: [{ pid: 9, window_id: 7, app_name: 'Test app' }] } }
  const observed = { content: [{ type: 'text', text: 'Verified fixture window' }] }
  const call = vi.fn().mockResolvedValueOnce(unnamed).mockResolvedValueOnce(unnamed).mockResolvedValueOnce(observed)
  const tool = desktopComputerTool(ctx, call, signal)
  await tool.execute({ action: 'observe', pid: 9, window_id: 7 }, exec)
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    reason: 'Allow Computer Use to inspect this window?',
    displayReason: {
      en: 'Allow Computer Use to inspect this window? (Test app · observe)',
      pt: 'Permitir que o Computer Use inspecione esta janela? (Test app · observe)',
    },
  }))
  expect(call).toHaveBeenLastCalledWith('get_window_state', {
    pid: 9, window_id: 7, include_accessibility_tree: true, include_screenshot: false,
    max_elements: 500, max_dimension: 1600, timeout_ms: 5000,
  }, expect.any(AbortSignal))
})

it('reports a native capture error and returns the image from a later verified window', async () => {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'darwin' })
  const ctx = new Context()
  ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: ['image'] }) })
  ctx.provide('approval', { request: async () => 'allowed-once' })
  const error = { isError: true, content: [{ type: 'text', text: 'Capture unavailable' }] }
  const call = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list()).mockResolvedValueOnce(error)
  const tool = desktopComputerTool(ctx, call, signal)
  const execution = {
    ...exec,
    agent: { session: { requestHeader: () => undefined }, options: { provider: 'fixture', model: 'vision' } },
  } as ToolRunContext
  expect(tool.description).toContain('If macOS denies input or capture')
  await expect(tool.execute({ action: 'screenshot', pid: 9, window_id: 7 }, execution)).rejects.toThrow('Capture unavailable')
  expect(call).toHaveBeenLastCalledWith('get_window_state', expect.objectContaining({
    pid: 9, window_id: 7, include_accessibility_tree: false, include_screenshot: true,
  }), expect.any(AbortSignal))
  const image = { content: [{ type: 'image', mimeType: 'image/png', data: 'AQ==' }] }
  call.mockResolvedValueOnce(list()).mockResolvedValueOnce(list()).mockResolvedValueOnce(image)
  await expect(tool.execute({ action: 'screenshot', pid: 9, window_id: 7 }, execution)).resolves.toEqual(image)
})
