import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { MutableSessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import { PendingApproval, type ApprovalPresentationRequest } from '@deepseek-ai/dsh-client-ui-approval/src/client/contract/slots.ts'
import type { ComputerBarView, ComputerUseEvent, NativeComputerUse } from '@deepseek-ai/dsh-client-external-links/client'
import { SessionSeq, type SessionId } from '@deepseek-ai/dsh-session/types'
import { createAssistantMessage, LlmAttemptId, ToolCallId } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installComputerUse } from '../src/client/computer-use-host.ts'
import { en, type Key } from '../src/client/locales.ts'
import type { PaneSnapshot } from '../src/client/panes/controller.ts'

const alpha = 'alpha' as SessionId
const beta = 'beta' as SessionId
const created = 'created' as SessionId
type Status = { running: boolean; pendingInteraction: object | undefined; completionUnread: boolean }
const layoutOf = (sessionId: SessionId | null): PaneSnapshot => ({
  layout: { version: 1, root: { kind: 'pane', id: 'pane', sessionId }, focused: 'pane' },
  references: new Map(), restoring: false, choosing: null, busy: null, failure: null, focusRequest: null,
})
const settled = () => new Promise(resolve => setTimeout(resolve))

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const events = new MutableSessionEventSource()
  let seq = 0
  const entry = (type: string, data: object) => {
    seq += 1
    return { seq: SessionSeq(seq), event: { type, data, seq: SessionSeq(seq), time: 0 } } as never
  }
  const says = (content: Parameters<typeof createAssistantMessage>[0]['content']) => {
    events.append(entry('assistant/message', { turn: 1, message: createAssistantMessage({ content, attemptId: LlmAttemptId('attempt') } as never) }))
  }
  const prompt = vi.fn().mockResolvedValue({ ok: true })
  const bindings = new Map<SessionId, object>([[alpha, { sessionId: alpha, eventSource: events, session: { prompt } }]])
  const statuses = createSnapshotStore<ReadonlyMap<SessionId, Status>>(new Map())
  const status = (id: SessionId, running: boolean, pendingInteraction?: object) => {
    statuses.set(new Map([...statuses.getSnapshot(), [id, { running, pendingInteraction, completionUnread: false }]]))
  }
  const panes = createSnapshotStore(layoutOf(alpha))
  const projects = createSnapshotStore<{ items: { workspaceId: string }[] }>({ items: [] })
  const blocks = new Map<SessionId, { reason: string }>()
  const release = vi.fn()
  const retain = vi.fn((id: SessionId) => ({
    ready: Promise.resolve({ sessionId: id, session: { prompt } }), release, [Symbol.dispose]: release,
  }))
  const cancel = vi.fn().mockResolvedValue({ ok: true })
  const connectWorkspace = vi.fn().mockResolvedValue(created)
  const openSession = vi.fn()
  const theme = { colorScheme: 'dark' }
  const parents = new Map<SessionId, SessionId>()
  const provided = {
    sessions: {
      binding: (id: SessionId) => bindings.get(id), retain,
      subagentAddress: (id: SessionId) => parents.has(id) ? { parentSessionId: parents.get(id) } : undefined,
    },
    uiSession: { sessionStatus: statuses },
    workspaces: { list: projects },
    uiWorkspace: { connectWorkspace, openSession },
    conversation: { blocks: { storeFor: (id: SessionId) => ({ getSnapshot: () => blocks.get(id) }) } },
    remote: { session: { cancel } },
    locale: {
      bind: () => (key: Key) => en[key], getLocale: () => ({ active: 'en' }),
      resolveText: (text: NonNullable<ApprovalPresentationRequest['displayReason']>) => text.en,
    },
    theme: { getTheme: () => ({ active: theme }) },
  }
  for (const [name, service] of Object.entries(provided)) ctx.provide(name as never, service as never)
  let tell: (event: ComputerUseEvent) => void = () => {}
  const views: ComputerBarView[] = []
  const failing = new Error('gone')
  const native: NativeComputerUse = {
    read: () => Promise.reject(failing), set: () => Promise.reject(failing), setShortcut: () => Promise.reject(failing),
    requestPermission: () => Promise.resolve(), finished: () => Promise.resolve(), toggleBar: () => Promise.resolve(),
    present: (view) => { views.push(view); return Promise.resolve() },
    subscribe: (listener) => { tell = listener; return () => { tell = () => {} } },
  }
  let computer: ReturnType<typeof installComputerUse> | undefined
  const plugin = ctx.plugin({
    inject: Object.keys(provided),
    apply(scope: Context) { computer = installComputerUse(scope, panes, native) },
  })
  await plugin.await()
  return {
    ctx, plugin, computer: computer!, events, entry, says, prompt, bindings, status, panes, projects, blocks, retain, release, cancel,
    connectWorkspace, openSession, theme, parents, views, tell: (event: ComputerUseEvent) => { tell(event) },
  }
}

it('shows the answer of the running turn as it arrives', async () => {
  const f = await fixture()
  f.says([{ type: 'text', text: 'Yesterday' }])
  f.status(alpha, true)
  f.tell({ type: 'opened' })
  expect(f.views.at(-1)).toMatchObject({ language: 'en', dark: true, status: 'working', text: 'Yesterday' })
  expect(f.views.at(-1)?.labels.placeholder).toBe(en.computerBarPlaceholder)
  f.events.append(f.entry('turn/start', { turn: 2 }))
  expect(f.views.at(-1)?.text).toBe('')
  const shown = f.views.length
  f.events.append(f.entry('tool/start', {}))
  expect(f.views).toHaveLength(shown)
  f.says([{ type: 'text', text: ' Opening Notes ' }])
  f.events.append(f.entry('step/end', { turn: 2, step: 1 }))
  f.says([{ type: 'tool-call', id: ToolCallId('call'), name: 'desktop_computer_use', arguments: '{}' } as never])
  expect(f.views.at(-1)?.text).toBe('Opening Notes')
  f.events.replace([], false)
  expect(f.views.at(-1)?.text).toBe('')
  f.theme.colorScheme = 'light'
  f.ctx.emit('theme/change' as never)
  expect(f.views.at(-1)?.dark).toBe(false)
  await f.plugin.dispose()
  const last = f.views.length
  f.says([{ type: 'text', text: 'Later' }])
  expect(f.views).toHaveLength(last)
})

it('answers a permission of computer control and leaves every other question to the conversation', async () => {
  const f = await fixture()
  f.tell({ type: 'opened' })
  const named = new PendingApproval(alpha, {
    toolName: 'desktop_computer_use', reason: 'audit', displayReason: { en: 'Control Notes?' },
  })
  f.status(alpha, true, named)
  expect(f.views.at(-1)?.question).toEqual({ key: named.key, title: 'Control Notes?' })
  f.tell({ type: 'answer', key: named.key, allowed: true })
  f.tell({ type: 'answer', key: named.key, allowed: false })
  await expect(named.result).resolves.toBe('allowed-once')
  for (const [request, title] of [[{ reason: 'audit' }, 'audit'], [{}, en.computerTitle]] as const) {
    const plain = new PendingApproval(alpha, { toolName: 'desktop_computer_use', ...request })
    f.status(alpha, true, plain)
    expect(f.views.at(-1)?.question?.title).toBe(title)
    f.tell({ type: 'answer', key: plain.key, allowed: false })
    await expect(plain.result).resolves.toBe('rejected')
  }
  for (const other of [new PendingApproval(alpha, { toolName: 'bash' }), { kind: 'question', key: 'q' }]) {
    f.status(alpha, true, other)
    expect(f.views.at(-1)).toMatchObject({ text: en.computerBarWaiting })
    expect(f.views.at(-1)).not.toHaveProperty('question')
  }
})

it('sends to the focused conversation and keeps it open until it received the message', async () => {
  const f = await fixture()
  f.tell({ type: 'opened' })
  f.tell({ type: 'submit', text: 'Write a note' })
  await settled()
  expect(f.retain).toHaveBeenCalledExactlyOnceWith(alpha, { source: 'verbooComputer' })
  expect(f.prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: 'Write a note' }], 'queue')
  expect(f.release).toHaveBeenCalledOnce()
  expect(f.connectWorkspace).not.toHaveBeenCalled()
})

it('starts a conversation in the first project when none is open', async () => {
  const f = await fixture()
  f.panes.set(layoutOf(null))
  f.tell({ type: 'opened' })
  f.tell({ type: 'submit', text: 'Write a note' })
  await settled()
  expect(f.views.at(-1)).toMatchObject({ text: en.computerSendFailed, unsent: 'Write a note' })
  f.projects.set({ items: [{ workspaceId: 'project' }] })
  f.tell({ type: 'submit', text: 'Write a note' })
  await settled()
  expect(f.connectWorkspace).toHaveBeenCalledExactlyOnceWith('project')
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(created)
  expect(f.retain).toHaveBeenCalledExactlyOnceWith(created, { source: 'verbooComputer' })
})

it('explains why a message was not sent', async () => {
  const f = await fixture()
  f.tell({ type: 'opened' })
  f.blocks.set(alpha, { reason: 'Choose a plan' })
  f.tell({ type: 'submit', text: 'Write a note' })
  await settled()
  expect(f.views.at(-1)?.text).toBe('Choose a plan')
  expect(f.prompt).not.toHaveBeenCalled()
  f.blocks.clear()
  f.prompt.mockResolvedValueOnce({ ok: false })
  f.tell({ type: 'submit', text: 'Write a note' })
  await settled()
  expect(f.views.at(-1)?.text).toBe(en.computerSendFailed)
  f.prompt.mockRejectedValueOnce(new Error('gone'))
  f.tell({ type: 'submit', text: 'Again' })
  await settled()
  expect(f.views.at(-1)).toMatchObject({ text: en.computerSendFailed, unsent: 'Again' })
})

it('stops a subagent together with the conversation that started it', async () => {
  const f = await fixture()
  const child = 'child' as SessionId
  f.parents.set(child, beta)
  f.status(child, true)
  f.tell({ type: 'active', sessionId: child })
  f.tell({ type: 'stop' })
  await settled()
  expect(f.cancel).toHaveBeenCalledExactlyOnceWith({ sessionId: beta })
  f.computer.toggleBar()
  f.cancel.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/internal' } })
  f.tell({ type: 'stop' })
  await settled()
  expect(f.computer.state.getSnapshot().failed).toBe(true)
})
