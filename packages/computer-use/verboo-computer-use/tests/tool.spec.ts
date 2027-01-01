import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { expect, it, vi } from 'vitest'
import { computerTool } from '../src/tool.ts'

const notes = { id: 7, pid: 42, app: 'Notes', appId: 'com.example.notes', title: 'Private draft', x: 100, y: 50, width: 400, height: 200 }
const mail = { ...notes, id: 8, pid: 43, app: 'Mail', appId: 'com.example.mail', title: 'Salary' }
const terminal = { ...notes, id: 9, pid: 44, app: 'Terminal', appId: 'com.apple.Terminal' }
const view = { window: notes, image: { data: 'AAAA', width: 800, height: 400 } }

type Command = Record<string, JsonValue>

function setup(options: {
  on?: boolean
  modalities?: string[]
  outcome?: string
  native?: (command: Command) => JsonValue | undefined
} = {}) {
  const ctx = new Context()
  const state = { on: options.on ?? true, epoch: 1 }
  const sent: Command[] = []
  const request = vi.fn(async (_session: string, command: Command): Promise<JsonValue> => {
    sent.push(command)
    const custom = options.native?.(command)
    if (custom !== undefined) return custom
    switch (command.type) {
      case 'state': return { on: state.on, supported: true, epoch: state.epoch, shortcut: 'ctrl+space' }
      case 'windows': return { windows: [notes, mail, terminal].map(window => ({ ...window, blocked: window === terminal })) }
      case 'find': return { app: 'Notes', appId: 'com.example.notes', target: '/Applications/Notes.app' }
      case 'open': return notes
      default: return view
    }
  })
  const approve = vi.fn(async () => options.outcome ?? 'allowed-once')
  ctx.provide('desktopComputer', { request })
  ctx.provide('approval', { request: approve })
  ctx.provide('llm', { resolveModelInfo: async () => ({ inputModalities: options.modalities ?? ['text', 'image'] }) })
  const lifetime = new AbortController()
  const tool = computerTool(ctx, lifetime.signal)
  const run = (args: Record<string, unknown>, session = 'one') => tool.execute(args, {
    signal: new AbortController().signal, callId: ToolCallId('computer-test'),
    agent: { session: { id: session, requestHeader: () => undefined }, options: { provider: 'fixture', model: 'vision' } },
  } as ToolRunContext)
  return { approve, lifetime, run, sent, state }
}

const operations = (sent: Command[]) => sent.map(command => command.type).filter(type => type !== 'state')

it('explains how to continue when computer control is off and sends nothing', async () => {
  const { approve, run, sent } = setup({ on: false })
  await expect(run({ action: 'windows' })).rejects.toThrow('Ask the user to turn it on')
  expect(operations(sent)).toEqual([])
  expect(approve).not.toHaveBeenCalled()
})

it('lists applications without the titles of those the user has not allowed', async () => {
  const { run } = setup()
  const before = JSON.stringify(await run({ action: 'windows' }))
  expect(before).toContain('Notes')
  expect(before).not.toContain('Private draft')
  expect(before).not.toContain('Terminal')
  await run({ action: 'screenshot', window_id: 7 })
  const after = JSON.stringify(await run({ action: 'windows' }))
  expect(after).toContain('Private draft')
  expect(after).not.toContain('Salary')
})

it('asks once for each application and conversation until control is turned off', async () => {
  const { approve, run, state } = setup()
  await run({ action: 'screenshot', window_id: 7 })
  await run({ action: 'click', window_id: 7, x: 10, y: 10 })
  expect(approve).toHaveBeenCalledTimes(1)
  const displayReason: unknown = expect.objectContaining({ pt: expect.stringContaining('Notes') as unknown })
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({ displayReason }))
  await run({ action: 'screenshot', window_id: 8 })
  expect(approve).toHaveBeenCalledTimes(2)
  await run({ action: 'screenshot', window_id: 7 }, 'two')
  expect(approve).toHaveBeenCalledTimes(3)
  state.epoch = 2
  await run({ action: 'screenshot', window_id: 7 })
  expect(approve).toHaveBeenCalledTimes(4)
})

it('neither captures nor acts after the user declines', async () => {
  const { run, sent } = setup({ outcome: 'rejected' })
  await expect(run({ action: 'screenshot', window_id: 7 })).rejects.toThrow('did not allow Notes')
  expect(operations(sent)).toEqual(['windows'])
})

it('refuses an application that is never controlled without asking the user', async () => {
  const { approve, run, sent } = setup()
  await expect(run({ action: 'screenshot', window_id: 9 })).rejects.toThrow('never controlled')
  expect(approve).not.toHaveBeenCalled()
  expect(operations(sent)).toEqual(['windows'])
})

it('explains that the system has no computer control', async () => {
  const { run } = setup({ native: () => ({ on: false, supported: false, epoch: 0, shortcut: '' }) })
  await expect(run({ action: 'windows' })).rejects.toThrow('not available on this system')
})

it('identifies an application without an identifier by its name', async () => {
  const windows = [{ ...notes, appId: '', blocked: false }, { ...mail, appId: '', blocked: false }]
  const { approve, run } = setup({ native: command => command.type === 'windows' ? { windows } : undefined })
  await run({ action: 'screenshot', window_id: 7 })
  await run({ action: 'screenshot', window_id: 7 })
  expect(approve).toHaveBeenCalledTimes(1)
  await run({ action: 'screenshot', window_id: 8 })
  expect(approve).toHaveBeenCalledTimes(2)
})

it('asks for a new picture of a window seen long ago', async () => {
  const windows = Array.from({ length: 13 }, (_, index) => ({ ...notes, id: index + 1, blocked: false }))
  const { run } = setup({ native: (command) => {
    if (command.type === 'windows') return { windows }
    if (command.type === 'capture') return { ...view, window: command.window ?? null }
    return undefined
  } })
  for (const { id } of windows) await run({ action: 'screenshot', window_id: id })
  await expect(run({ action: 'click', window_id: 1, x: 1, y: 1 })).rejects.toThrow('Take a screenshot')
  await run({ action: 'click', window_id: 2, x: 1, y: 1 })
})

it('refuses a conversation whose model is unknown', async () => {
  const { lifetime } = setup()
  const ctx = new Context()
  ctx.provide('desktopComputer', { request: async (_session: string, command: Command) => command.type === 'state' ? { on: true, supported: true, epoch: 1, shortcut: '' } : {} })
  const agent = { session: { id: 'one', requestHeader: () => undefined }, options: {} }
  await expect(computerTool(ctx, lifetime.signal).execute({ action: 'screenshot', window_id: 7 }, {
    signal: new AbortController().signal, callId: ToolCallId('computer-test'), agent,
  } as ToolRunContext)).rejects.toThrow('accepts images')
})

it('acts on the window and picture the model saw last', async () => {
  const { run, sent } = setup()
  await expect(run({ action: 'click', window_id: 7, x: 1, y: 1 })).rejects.toThrow('Take a screenshot')
  await run({ action: 'screenshot', window_id: 7 })
  await run({ action: 'double_click', window_id: 7, x: 400, y: 200 })
  expect(sent.at(-1)).toEqual({
    type: 'act', epoch: 1, window: notes,
    action: { kind: 'click', at: { size: { width: 800, height: 400 }, x: 400, y: 200 }, button: 'left', count: 2 },
  })
})

it.each([
  [{ action: 'right_click', x: 1, y: 2 }, { kind: 'click', button: 'right', count: 1 }],
  [{ action: 'move', x: 1, y: 2 }, { kind: 'move' }],
  [{ action: 'drag', x: 1, y: 2, to_x: 3, to_y: 4 }, { kind: 'drag', to: { size: { width: 800, height: 400 }, x: 3, y: 4 } }],
  [{ action: 'type_text', text: 'Olá' }, { kind: 'text', text: 'Olá' }],
  [{ action: 'press_keys', keys: 'Command+Shift+Return' }, { kind: 'keys', keys: ['cmd', 'shift', 'enter'] }],
  [{ action: 'press_keys', keys: 'cmd++' }, { kind: 'keys', keys: ['cmd', '='] }],
  [{ action: 'scroll', x: 1, y: 2, direction: 'down' }, { kind: 'scroll', dx: 0, dy: 360 }],
  [{ action: 'scroll', x: 1, y: 2, direction: 'up' }, { kind: 'scroll', dx: 0, dy: -360 }],
  [{ action: 'scroll', x: 1, y: 2, direction: 'left', amount: 1 }, { kind: 'scroll', dx: -120, dy: 0 }],
  [{ action: 'scroll', x: 1, y: 2, direction: 'right', amount: 1 }, { kind: 'scroll', dx: 120, dy: 0 }],
])('translates %j', async (args, action) => {
  const { run, sent } = setup()
  await run({ action: 'screenshot', window_id: 7 })
  await run({ ...args, window_id: 7 })
  expect(sent.at(-1)).toMatchObject({ type: 'act', action })
})

it.each([
  [{ action: 'click', window_id: 7, x: 1 }, 'Give x and y'],
  [{ action: 'drag', window_id: 7, x: 1, y: 1 }, 'to_x and to_y'],
  [{ action: 'type_text', window_id: 7 }, 'text to type'],
  [{ action: 'press_keys', window_id: 7 }, 'Give the keys'],
  [{ action: 'scroll', window_id: 7, x: 1, y: 1 }, 'scroll direction'],
  [{ action: 'click', x: 1, y: 1 }, 'Give the window_id'],
  [{ action: 'click', window_id: 99, x: 1, y: 1 }, 'not on screen'],
  [{ action: 'open_app' }, 'name of the application'],
])('reports what is missing in %j', async (args, message) => {
  const { run, sent } = setup()
  await run({ action: 'screenshot', window_id: 7 })
  await expect(run(args)).rejects.toThrow(message)
  expect(operations(sent)).not.toContain('act')
})

it('opens an application under the same permission as its window', async () => {
  const { approve, run, sent } = setup()
  await run({ action: 'open_app', app: 'notes' })
  await run({ action: 'type_text', window_id: 7, text: 'a' })
  expect(approve).toHaveBeenCalledTimes(1)
  expect(operations(sent)).toEqual(['find', 'open', 'capture', 'windows', 'act'])
})

it('asks for a model that sees pictures before it asks the user for anything', async () => {
  const { approve, run, sent } = setup({ modalities: ['text'] })
  await run({ action: 'windows' })
  await expect(run({ action: 'screenshot', window_id: 7 })).rejects.toThrow('accepts images')
  expect(approve).not.toHaveBeenCalled()
  expect(operations(sent)).toEqual(['windows'])
})

it('explains native refusals and reports a window that the action closed', async () => {
  let reply: JsonValue = { error: 'window_covered' }
  const { run } = setup({ native: command => command.type === 'act' ? reply : undefined })
  await run({ action: 'screenshot', window_id: 7 })
  const click = { action: 'click', window_id: 7, x: 1, y: 1 }
  await expect(run(click)).rejects.toThrow('Another application covers')
  reply = { error: 'something_new' }
  await expect(run(click)).rejects.toThrow('refused this operation')
  reply = { window: null, image: null }
  expect(JSON.stringify(await run(click))).toContain('the window closed')
})

it('runs one operation at a time and stops with the provider', async () => {
  const gate = Promise.withResolvers<undefined>()
  const ctx = new Context()
  ctx.provide('desktopComputer', { request: async () => { await gate.promise; return {} } })
  ctx.provide('llm', { resolveModelInfo: async () => ({}) })
  const lifetime = new AbortController()
  const tool = computerTool(ctx, lifetime.signal)
  const exec = {
    signal: new AbortController().signal, callId: ToolCallId('computer-test'),
    agent: { session: { id: 'one', requestHeader: () => undefined }, options: {} },
  } as ToolRunContext
  const first = tool.execute({ action: 'windows' }, exec)
  await expect(tool.execute({ action: 'windows' }, exec)).rejects.toThrow('Another computer operation')
  lifetime.abort(new Error('unloaded'))
  gate.resolve(undefined)
  await expect(first).rejects.toThrow('unloaded')
})

it('is unavailable outside a conversation and outside the desktop application', async () => {
  const tool = computerTool(new Context(), new AbortController().signal)
  const exec = { signal: new AbortController().signal, callId: ToolCallId('computer-test') } as ToolRunContext
  await expect(tool.execute({ action: 'windows' }, exec)).rejects.toThrow('needs a conversation')
  const agent = { session: { id: 'one' } }
  await expect(tool.execute({ action: 'windows' }, { ...exec, agent } as ToolRunContext)).rejects.toThrow('desktop application')
})
