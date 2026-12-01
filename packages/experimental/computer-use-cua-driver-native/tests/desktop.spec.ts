import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import { desktopComputerTool } from '../src/desktop.ts'

const window = { pid: 9, window_id: 7, app_name: 'Test app', title: 'Draft' }
const signal = new AbortController().signal
const exec = { signal, agent: {}, callId: ToolCallId('desktop-test') } as ToolRunContext
const action = { action: 'click', pid: 9, window_id: 7, x: 20, y: 25 }
const list = (title = 'Draft') => ({ content: [], structuredContent: { windows: [{ ...window, title }] } })

it('requires approval and declines input without dispatching native input', async () => {
  const ctx = new Context()
  const request = vi.fn(async () => 'rejected')
  ctx.provide('approval', { request } as unknown as Context['approval'])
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
  ctx.provide('approval', { request: async () => 'allowed-once' } as unknown as Context['approval'])
  const call = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list('Other document')).mockResolvedValue(list())
  const tool = desktopComputerTool(ctx, call, signal)
  await expect(tool.execute(action, exec)).rejects.toThrow('changed during approval')
  expect(call).toHaveBeenCalledTimes(2)
  await tool.execute(action, exec)
  expect(call).toHaveBeenLastCalledWith('click', { pid: 9, window_id: 7, x: 20, y: 25, delivery_mode: 'background' }, expect.any(AbortSignal))
})

it('does not capture a window if the conversation model cannot receive images', async () => {
  const ctx = new Context()
  ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: ['text'] }) } as unknown as Context['llm'])
  const call = vi.fn(async () => list())
  const tool = desktopComputerTool(ctx, call, signal)
  const execution = {
    ...exec,
    agent: { session: { requestHeader: () => undefined }, options: { provider: 'fixture', model: 'text-only' } },
  } as unknown as ToolRunContext
  await expect(tool.execute({ action: 'screenshot', pid: 9, window_id: 7 }, execution)).rejects.toThrow('model that accepts images')
  expect(call).not.toHaveBeenCalled()
})

it('reports a missing window capture when the driver returns only text', async () => {
  const ctx = new Context()
  ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) } as unknown as Context['llm'])
  ctx.provide('approval', { request: async () => 'allowed-once' } as unknown as Context['approval'])
  const call = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list())
    .mockResolvedValueOnce({ content: [{ type: 'text', text: 'Capture unavailable' }] })
  const tool = desktopComputerTool(ctx, call, signal, true)
  const execution = {
    ...exec,
    agent: { session: { requestHeader: () => undefined }, options: { provider: 'fixture', model: 'vision' } },
  } as unknown as ToolRunContext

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
  } as unknown as Context['approval'])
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
  ctx.provide('approval', { request } as unknown as Context['approval'])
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
  ctx.provide('approval', { request: async () => 'allowed-once' } as unknown as Context['approval'])
  const call = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list())
    .mockResolvedValueOnce({ content: [{ type: 'text', text: 'Window' }], structuredContent: { degraded: true } })
  const tool = desktopComputerTool(ctx, call, signal, true)
  await expect(tool.execute({ action: 'observe', pid: 9, window_id: 7 }, exec))
    .rejects.toThrow('could not read the window accessibility tree reliably')
})
