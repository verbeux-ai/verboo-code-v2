// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ISessions, SessionListState, SessionReference, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Shortcuts, ShortcutContext, ShortcutGesture } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Config } from '../src/config.ts'
import type { PanesInjected } from '../src/client/panes/Panes.tsx'
import type { ConversationSwitch } from '../src/client/panes/ConversationSwitcher.tsx'
import { installPanes } from '../src/client/panes/install.ts'
import { leaves } from '../src/client/panes/layout.ts'
import type { WindowHeaderInjected } from '../src/client/WindowHeader.tsx'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import { snapshotOf } from './cloud-fixture.client.ts'

const alpha = 'alpha' as SessionId
const beta = 'beta' as SessionId
const newer = 'newer' as SessionId
const workspace = 'work' as WorkspaceId
const panel = 'fixture-panel' as MainPanelId
const current = 'current'
const saved = JSON.stringify({ version: 1, root: { kind: 'pane', id: current, sessionId: alpha }, focused: current })

async function fixture(platform: Shortcuts['platform'] = 'windows', runtime: Shortcuts['runtime'] = 'desktop', width = 1280,
  titlebar?: WindowHeaderInjected['titlebar']) {
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('__VERBOO_DESKTOP__', titlebar === undefined ? undefined : { titlebar })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    main: { kind: 'single', scope: 'root' },
    'shell.header': { kind: 'single', scope: 'root' },
    'conversation.session.header.utilities': { kind: 'list', scope: 'session-maybe' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  const form = stubConfigForm<Pick<Config, 'paneLayout' | 'conversationWidth'>>()
  const list = createSnapshotStore<SessionListState>({
    phase: 'ready', ids: [alpha, beta],
    byId: {
      [alpha]: { id: alpha, displayTitle: 'Alpha', retainedBy: {} } as SessionSummary,
      [beta]: { id: beta, displayTitle: 'Beta', retainedBy: {} } as SessionSummary,
    },
    projectionsBySession: {},
  })
  const projects = createSnapshotStore<WorkspaceSnapshot>({
    items: [{ workspaceId: workspace, path: '/project', title: 'Project', sessionIds: [alpha, beta], createdAt: '', updatedAt: '' }],
    archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  const released = vi.fn()
  const create = vi.fn<Pick<ISessions, 'create'>['create']>().mockResolvedValue(newer)
  const retain: ISessions['retain'] = (id) => {
    if (typeof id !== 'string') throw new Error('Expected a direct session id')
    const binding = { sessionId: id, ctx } as SessionReference['binding']
    const release = () => { released(id) }
    return { sessionId: id, binding, release, ready: Promise.resolve(binding), [Symbol.dispose]: release }
  }
  const activePanel = createSnapshotStore<{ activePanelId: MainPanelId | null }>({ activePanelId: null })
  const beginNavigation = vi.fn()
  const toggleSidebar = vi.fn()
  const setConversationMinimumWidth = vi.fn()
  const openSession = vi.fn()
  const startSession = vi.fn()
  const focus = vi.fn()
  const fixed: Parameters<Shortcuts['registerFixed']>[0][] = []
  const listeners = new Set<Parameters<Shortcuts['observeFixedInput']>[0]>()
  const shortcuts: Pick<Shortcuts, 'platform' | 'runtime' | 'registerFixed' | 'observeFixedInput'> = {
    platform, runtime,
    registerFixed: (command) => { fixed.push(command); return () => {} },
    observeFixedInput: (receive) => { listeners.add(receive); return () => { listeners.delete(receive) } },
  }
  ctx.provide('configForms', { get: () => form.scope } as never)
  ctx.provide('sessions', { list, retain, create } as never)
  ctx.provide('workspaces', { list: projects } as never)
  ctx.provide('uiWorkspace', { openSession, startSession } as never)
  ctx.provide('layout', { panelInfo: activePanel, beginNavigation, toggleSidebar, setConversationMinimumWidth } as never)
  ctx.provide('conversation', { input: { for: () => ({ focus }) } } as never)
  ctx.provide('locale', { bind: () => (name: string) => name } as never)
  ctx.provide('shortcuts', shortcuts)
  const splitClick = vi.fn()
  const cloud = { hooks: { cloud: createSnapshotStore(snapshotOf()) }, toggleCloud: vi.fn(), openCloud: vi.fn() }
  let state: ReturnType<typeof installPanes> | undefined
  await ctx.plugin({
    inject: ['configForms', 'sessions', 'workspaces', 'uiWorkspace', 'layout', 'conversation', 'locale', 'shortcuts', 'slots'],
    apply(scope) { state = installPanes(scope, Config({}), splitClick, vi.fn(), cloud) },
  }).await()
  if (state === undefined) throw new Error('Pane installation did not run')
  const seat = slots.entries('main').find(entry => entry.options.key === 'conversation')?.inject?.() as PanesInjected | undefined
  if (seat === undefined) throw new Error('The pane slot is missing its injected actions')
  const overlay = slots.entries('shell.overlay').find(entry => entry.options.id === 'verboo.conversation-switcher')?.inject?.() as
    { hooks: { conversationSwitch: HostObservable<ConversationSwitch | null> } } | undefined
  const header = slots.entries('shell.header')[0]?.inject?.() as WindowHeaderInjected | undefined
  const host = (paneLayout = saved) => { form.publish({ status: 'ready', value: { paneLayout, conversationWidth: 'standard' } }) }
  const keyboard = (gesture: Partial<ShortcutGesture>, context: Partial<ShortcutContext> = {}) => {
    const consume = vi.fn()
    for (const listener of listeners) listener({
      type: 'keydown', consume,
      gesture: { code: '', control: platform !== 'macos', meta: platform === 'macos',
        alt: false, shift: false, repeat: false, composing: false, defaultPrevented: false, ...gesture },
      context: { region: 'page', modal: null, target: null, ...context },
    })
    return consume
  }
  const reset = () => { for (const listener of listeners) listener({ type: 'reset' }) }
  const keyup = (key: string, ctrlKey = false) => { window.dispatchEvent(new KeyboardEvent('keyup', { key, ctrlKey })) }
  return { ctx, state, form, seat, host, list, projects, overlay, header, activePanel, toggleSidebar, openSession, startSession,
    splitClick, cloud, focus, released, create, beginNavigation, fixed, listeners, keyboard, reset, keyup }
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function pane(id: string, width = 1_000, height = 800) {
  const root = document.createElement('div')
  root.dataset.paneId = id
  Object.defineProperties(root, { clientWidth: { value: width }, clientHeight: { value: height } })
  document.body.append(root)
  return root
}

it('restores from host settings and queues the newest layout until the form is ready to write again', async () => {
  const f = await fixture('windows', 'web', 900)
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(f.state.getSnapshot().restoring).toBe(true)
  expect(f.form.set).not.toHaveBeenCalled()
  f.seat.savePanes()
  expect(f.form.set).not.toHaveBeenCalled()
  const firstSave = Promise.withResolvers<boolean>()
  f.form.set.mockReturnValueOnce(firstSave.promise).mockResolvedValueOnce(false).mockResolvedValue(true)
  f.host('invalid saved layout')
  expect(f.state.getSnapshot().restoring).toBe(false)
  await vi.waitFor(() => { expect(f.form.set).toHaveBeenCalledTimes(1) })
  f.form.publish({ status: 'loading' })
  const firstPane = f.state.getSnapshot().layout.focused
  f.seat.selectConversation(firstPane, alpha)
  f.seat.selectConversation(firstPane, beta)
  firstSave.resolve(true)
  await firstSave.promise
  expect(f.form.set).toHaveBeenCalledTimes(1)
  f.host()
  await vi.waitFor(() => { expect(f.seat.hooks.paneSaveError.getSnapshot()).toBe(true) })
  expect(f.form.set.mock.calls[1]?.[0]).toBe('paneLayout')
  expect(JSON.parse(String(f.form.set.mock.calls[1]?.[1]))).toMatchObject({ root: { sessionId: beta } })
  expect(report).toHaveBeenCalledWith('Verboo: invalid saved pane layout', expect.any(SyntaxError))
  expect(report).toHaveBeenCalledWith('Verboo: pane layout could not be saved', expect.any(Error))
  f.seat.savePanes()
  await vi.waitFor(() => { expect(f.seat.hooks.paneSaveError.getSnapshot()).toBe(false) })
  expect(f.toggleSidebar).not.toHaveBeenCalled()
  expect(f.overlay).toBeUndefined()
  await f.ctx.fiber.dispose()
  expect(f.form.listenerCount()).toBe(0)
  expect(f.released).toHaveBeenCalledWith(beta)
  expect(f.listeners.size).toBe(0)
})

it('binds split, focus, create and close controls to a sized visible pane', async () => {
  const f = await fixture()
  f.host()
  expect(f.toggleSidebar).toHaveBeenCalledOnce()
  expect(f.openSession).toHaveBeenCalledWith(alpha)
  expect(f.beginNavigation).toHaveBeenCalledOnce()
  f.seat.focusComposer('unmounted')
  expect(f.focus).not.toHaveBeenCalled()
  f.seat.focusComposer(current)
  expect(f.focus).toHaveBeenCalledOnce()
  expect(f.seat.paneFocusTarget('other')).toBeNull()
  f.seat.splitPane(current, 'x')
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(1)
  const small = pane(current, 400, 400)
  f.seat.splitPane(current, 'x')
  f.seat.splitPane(current, 'y')
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(1)
  small.remove()
  const owner = pane(current)
  const input = document.createElement('input')
  const selector = document.createElement('button')
  selector.dataset.conversationSelector = ''
  owner.append(input, selector)
  expect(f.seat.paneFocusTarget('other')).toBe(input)
  expect(f.seat.paneFocusTarget(current)).toBe(selector)
  input.remove()
  expect(f.seat.paneFocusTarget('other')).toBe(selector)
  f.splitClick.mockImplementationOnce(() => { throw new Error('Fixture analytics unavailable') })
  f.seat.splitPane(current, 'y')
  const right = f.state.getSnapshot().layout.focused
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(2)
  f.seat.choosePane(right)
  await f.seat.createConversation(right, workspace)
  expect(f.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: workspace })
  expect(f.openSession).toHaveBeenLastCalledWith(newer)
  f.seat.focusPane(current)
  f.seat.focusPaneInput(right)
  expect(f.state.getSnapshot().focusRequest).toMatchObject({ pane: right })
  const root = f.state.getSnapshot().layout.root
  f.seat.resizePane(root.id, 0.6, false)
  expect(f.state.getSnapshot().layout.root).toMatchObject({ ratio: 0.6 })
  f.activePanel.set({ activePanelId: panel })
  window.dispatchEvent(new Event('verboo-close-pane'))
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(2)
  f.activePanel.set({ activePanelId: null })
  window.dispatchEvent(new Event('verboo-close-pane'))
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(1)
  f.seat.closePane(current)
  expect(f.state.getSnapshot().layout.root).toMatchObject({ sessionId: null })
})

it('routes desktop toolbar commands and restores focus to the portal when the selector moves out of the pane', async () => {
  const f = await fixture('macos', 'desktop', 1280, 'overlay')
  f.host()
  const header = f.header
  if (header === undefined) throw new Error('The native toolbar was not registered')
  expect(header.titlebar).toBe('overlay')
  expect(header).toMatchObject(f.cloud)
  f.toggleSidebar.mockClear()
  header.toggleSidebar()
  header.startSession()
  expect(f.toggleSidebar).toHaveBeenCalledOnce()
  expect(f.startSession).toHaveBeenCalledOnce()
  pane(current)
  const outlet = document.createElement('div')
  const selector = document.createElement('button')
  selector.dataset.conversationSelector = ''
  outlet.append(selector)
  document.body.append(outlet)
  header.setConversationHeader(outlet)
  expect(f.seat.hooks.windowHeaderTarget.getSnapshot()).toBe(outlet)
  expect(f.seat.paneFocusTarget(current)).toBe(selector)
  header.setConversationHeader(null)
  expect(f.seat.paneFocusTarget(current)).toBeNull()
})

it.each(['windows', 'macos'] as const)('matches pane keyboard shortcuts against the %s modifier and visible layout', async (platform) => {
  const f = await fixture(platform, 'web')
  f.host()
  pane(current)
  expect(f.fixed).toHaveLength(7)
  expect(f.fixed.find(command => command.id === 'verboo.panes.split-right')?.keys).toEqual([platform === 'macos' ? '⌘' : 'Ctrl', 'D'])
  expect(f.fixed.find(command => command.id === 'verboo.panes.split-right')?.label()).toBe('paneSplitRight')
  for (const gesture of [{ composing: true }, { defaultPrevented: true }, { control: false, meta: false }, { control: true, meta: true }]) {
    expect(f.keyboard({ code: 'KeyD', ...gesture })).not.toHaveBeenCalled()
  }
  expect(f.keyboard({ code: 'KeyD', alt: true })).not.toHaveBeenCalled()
  expect(f.keyboard({ code: 'KeyD' }, { modal: 'modal' })).not.toHaveBeenCalled()
  f.activePanel.set({ activePanelId: panel })
  expect(f.keyboard({ code: 'KeyD' })).not.toHaveBeenCalled()
  f.activePanel.set({ activePanelId: null })
  expect(f.keyboard({ code: 'KeyD', repeat: true })).toHaveBeenCalledOnce()
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(1)
  expect(f.keyboard({ code: 'KeyD' })).toHaveBeenCalledOnce()
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(2)
  pane(f.state.getSnapshot().layout.focused)
  expect(f.keyboard({ code: 'KeyD', shift: true })).toHaveBeenCalledOnce()
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(3)
  for (const direction of ['Left', 'Right', 'Up', 'Down']) {
    expect(f.keyboard({ code: `Arrow${direction}`, alt: true })).toHaveBeenCalledOnce()
  }
  expect(f.state.getSnapshot().focusRequest?.sequence).toBe(4)
  expect(f.keyboard({ code: 'KeyW' })).toHaveBeenCalledOnce()
  expect(leaves(f.state.getSnapshot().layout.root)).toHaveLength(2)
  f.reset()
})

it('uses Control+Tab only for an eligible conversation and commits when Control is released', async () => {
  const f = await fixture()
  const preview = f.overlay?.hooks.conversationSwitch
  if (preview === undefined) throw new Error('Desktop switcher was not registered')
  expect(f.fixed[0]?.label()).toBe('switchConversation')
  const tab = (gesture: Partial<ShortcutGesture> = {}, context: Partial<ShortcutContext> = {}) =>
    f.keyboard({ code: 'Tab', ...gesture }, context)
  expect(tab()).not.toHaveBeenCalled()
  f.host()
  f.openSession.mockClear()
  for (const gesture of [{ code: 'Enter' }, { control: false }, { alt: true }, { meta: true }, { composing: true }, { defaultPrevented: true }]) {
    expect(tab(gesture)).not.toHaveBeenCalled()
  }
  expect(tab({}, { modal: 'dialog' })).not.toHaveBeenCalled()
  expect(tab({}, { region: 'terminal' })).not.toHaveBeenCalled()
  expect(tab({}, { region: 'editable' })).not.toHaveBeenCalled()
  expect(tab({}, { region: 'editable', target: document.createElement('input') })).not.toHaveBeenCalled()
  const composer = document.createElement('div')
  composer.dataset.composerCard = ''
  const editor = document.createElement('input')
  composer.append(editor)
  expect(tab({ repeat: true })).toHaveBeenCalledOnce()
  expect(preview.getSnapshot()).toBeNull()
  expect(tab({}, { region: 'editable', target: editor })).toHaveBeenCalledOnce()
  expect(preview.getSnapshot()?.selected).toBe(1)
  expect(tab({ shift: true })).toHaveBeenCalledOnce()
  expect(preview.getSnapshot()?.selected).toBe(0)
  expect(tab()).toHaveBeenCalledOnce()
  f.keyup('Alt')
  f.keyup('Control', true)
  expect(preview.getSnapshot()?.selected).toBe(1)
  expect(f.openSession).not.toHaveBeenCalled()
  f.keyup('Control')
  expect(preview.getSnapshot()).toBeNull()
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(beta)
  expect(f.state.getSnapshot().focusRequest?.pane).toBe(current)
})

it('cancels a frozen switch on Escape, reset, panel activation or changed eligibility', async () => {
  const f = await fixture()
  f.host()
  f.openSession.mockClear()
  const peek = () => f.overlay?.hooks.conversationSwitch.getSnapshot()
  const tab = () => f.keyboard({ code: 'Tab' })
  expect(tab()).toHaveBeenCalledOnce()
  expect(f.keyboard({ code: 'Escape' })).toHaveBeenCalledOnce()
  expect(peek()).toBeNull()
  tab()
  f.reset()
  expect(peek()).toBeNull()
  tab()
  f.activePanel.set({ activePanelId: panel })
  f.keyup('Control')
  expect(peek()).toBeNull()
  f.activePanel.set({ activePanelId: null })
  tab()
  f.projects.set({ ...f.projects.getSnapshot(), archivedSessionIds: [beta] })
  f.keyup('Control')
  expect(peek()).toBeNull()
  expect(f.openSession).not.toHaveBeenCalled()
  expect(tab()).not.toHaveBeenCalled()
})

it('opens an empty chooser when no layout arrived and switches from it without a current session', async () => {
  const f = await fixture()
  f.form.publish({ status: 'ready' })
  expect(f.state.getSnapshot()).toMatchObject({ restoring: false, layout: { root: { sessionId: null } } })
  f.keyup('Control')
  expect(f.openSession).not.toHaveBeenCalled()
  expect(f.keyboard({ code: 'Tab' })).toHaveBeenCalledOnce()
  expect(f.overlay?.hooks.conversationSwitch.getSnapshot()?.selected).toBe(0)
  f.keyup('Control')
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(alpha)
})
