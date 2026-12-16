/** Verify the extension registration and task isolation with an in-memory bridge. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { projectToolSchema, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { requestedBrowserSurface } from '../src/browser-surface.ts'
import * as extension from '../src/index.ts'
import { BrowserCommandError, BrowserExtensionBridge } from '../src/native-bridge.ts'

const page = 'https://fixture.example.invalid/help'
const tabRef = 'read-only-reference'
const observation = { title: 'Help', url: page }
const signal = new AbortController().signal
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0).reverse()) await context.fiber.dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function conversation(id: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  const agent = { id: id as Agent['id'], ctx, options: { provider: 'fixture', model: 'vision' },
    session: { requestHeader: () => undefined } } as Agent
  return agent
}

async function fixture(options: { sidebar?: boolean; empty?: boolean } = {}) {
  const first = await conversation('fixture-first')
  const second = await conversation('fixture-second')
  const ctx = new Context()
  contexts.push(ctx)
  vi.stubEnv('VERBOO_TAURI_SIDEBAR_AGENT', options.sidebar ? '1' : '')
  const start = vi.spyOn(BrowserExtensionBridge.prototype, 'start').mockResolvedValue(undefined)
  const dispose = vi.spyOn(BrowserExtensionBridge.prototype, 'dispose').mockResolvedValue(undefined)
  vi.spyOn(BrowserExtensionBridge.prototype, 'profiles').mockResolvedValue([{ instanceId: 'fixture-extension-profile' }])
  const startTask = vi.spyOn(BrowserExtensionBridge.prototype, 'startTask').mockImplementation(async taskId => ({ taskId, tabRef }))
  const finishTask = vi.spyOn(BrowserExtensionBridge.prototype, 'finishTask').mockResolvedValue({ status: 'finished' })
  const cleanupTask = vi.spyOn(BrowserExtensionBridge.prototype, 'cleanupTask').mockResolvedValue(undefined)
  const command = vi.spyOn(BrowserExtensionBridge.prototype, 'command').mockResolvedValue({ status: 'ok' })
  const attention = vi.spyOn(BrowserExtensionBridge.prototype, 'raiseAttention').mockResolvedValue({ status: 'ready' })
  const release = vi.fn()
  const register = vi.fn(() => release)
  const saveImage = vi.fn<Context['attachments']['saveImage']>().mockResolvedValue({
    attachmentId: AttachmentId('sample-image'), mediaType: 'image/jpeg', bytes: 1, width: 10, height: 20,
    name: 'Verboo browser screenshot.jpg',
  })
  const resolveModelInfo = vi.fn(async () => ({ inputModalities: ['image'] }))
  ctx.provide('agents', { list: () => options.empty ? [] : [first, second] })
  ctx.provide('browserUse', { register })
  ctx.provide('attachments', { saveImage })
  ctx.provide('llm', { resolveModelInfo })
  const mounted = ctx.plugin(extension, { connectionTimeoutMs: 1000, recoveryRetries: 0 })
  await mounted
  if (!options.empty) await vi.waitFor(() => {
    expect(first.ctx.tools.get('browser_task_start')).toBeDefined()
    expect(second.ctx.tools.get('browser_task_start')).toBeDefined()
  })
  const tool = (name: string, owner = first) => {
    const entry = owner.ctx.tools.get(`browser_${name}`)
    if (entry === undefined) throw new Error(`Fixture tool ${name} was not installed`)
    return entry
  }
  const invoke = (name: string, args: JsonValue, owner = first, lifetime = signal) => {
    const exec = { agent: owner, signal: lifetime } as Parameters<ToolDefinition['execute']>[1]
    return tool(name, owner).execute(args, exec)
  }
  const begin = async (args: Record<string, JsonValue> = { objective: 'Read fixture help' }, owner = first) => {
    const started = await invoke('task_start', args, owner)
    if (started === null || typeof started !== 'object' || !('taskId' in started) || typeof started.taskId !== 'string') {
      throw new Error('Expected a fixture task ID returned by the native bridge')
    }
    return { taskId: started.taskId, started }
  }
  return { ctx, first, second, mount: mounted, tool, invoke, begin, start, dispose, startTask, finishTask, cleanupTask,
    command, attention, saveImage, resolveModelInfo, register, release }
}

it('registers the provider and scopes native and sidebar tools to each live conversation', async () => {
  const f = await fixture({ sidebar: true, empty: true })
  expect(f.start).toHaveBeenCalledTimes(1)
  expect(f.register).toHaveBeenCalledExactlyOnceWith(extension.name)
  expect(f.first.ctx.tools.get('browser_task_start')).toBeUndefined()
  await f.ctx.serial('agent/created', { agent: f.first, source: 'startup' })
  await f.ctx.serial('agent/created', { agent: f.first, source: 'resume' })
  expect(f.first.ctx.tools.get('sidebar_browser_observe')).toBeDefined()
  expect(f.second.ctx.tools.get('browser_task_start')).toBeUndefined()
  const { taskId } = await f.begin()
  f.ctx.emit('agent/disposed', { agent: f.second })
  f.ctx.emit('agent/disposed', { agent: f.first })
  await vi.waitFor(() => { expect(f.first.ctx.tools.get('browser_task_start')).toBeUndefined() })
  expect(f.cleanupTask).toHaveBeenCalledExactlyOnceWith(taskId)
  await f.mount.dispose()
  expect(f.release).toHaveBeenCalledTimes(1)
  expect(f.dispose).toHaveBeenCalledTimes(1)
})

it.each([
  ['Abra o pedido na extensão do Chrome.', 'chrome'],
  ['Usa a extensão pra conferir o comprovante.', 'chrome'],
  ['Usa meu Chrome já logado para abrir o pedido.', 'chrome'],
  ['Use the Chrome extension for this site.', 'chrome'],
  ['Abra no navegador integrado.', 'sidebar'],
  ['Não use a extensão do Chrome. Abra na barra lateral.', 'sidebar'],
  ['Do not use the Chrome extension.', undefined],
  ['Compare a extensão do Chrome com a sidebar.', undefined],
  ['Abra o endereço https://fixture.invalid/sidebar.', undefined],
  ['Confira a prévia do site.', undefined],
] as const)('recognizes an explicit browser choice in %s', (text, expected) => {
  expect(requestedBrowserSurface(text)).toBe(expected)
})

it('offers only the requested browser tools for the active turn, including recovery steps', async () => {
  const f = await fixture({ sidebar: true })
  for (const agent of [f.first, f.second]) {
    agent.ctx.tools.setExecutor({
      describe: tools => ({ schemas: tools.map(definition => projectToolSchema(definition, false)) }),
      async execute() { throw new Error('This test assembles tool schemas without dispatching a call') },
    })
  }
  const claim = (agent: Agent, turn: number, text: string, kind: 'user' | 'system-prompt' = 'user', context = agent.ctx) => {
    const image = { attachmentId: AttachmentId('request-image'), mediaType: 'image/png' as const, width: 1, height: 1, bytes: 1,
      name: 'Request image.png' }
    type Message = Parameters<Agent['send']>[0]
    const message: Message = { id: 'browser-input' as Message['id'], role: 'user',
      source: kind === 'user' ? { kind: 'user' } : { kind: 'system-prompt' },
      content: [{ type: 'text', text }, { type: 'image', attachment: image }] }
    agentEvents(context, agent).emit('agent/inbox/claimed', { message, turn })
  }
  const browsers = async (agent: Agent, verifyPrompt = false) => {
    const tools = agent.ctx.tools
    const modelSelection = { provider: 'fixture', model: 'vision' }
    const admitted = await tools.resolve({ agent, modelSelection, signal })
    try {
      const chrome = tools.executable('browser_task_start', agent, admitted) !== undefined
      const sidebar = tools.executable('sidebar_browser_open', agent, admitted) !== undefined
      if (verifyPrompt) {
        const prompt = await agent.ctx.systemPrompt.assemble({
          agent, scope: agent, signal, modelSelection, toolSet: admitted,
        })
        expect(prompt.tools.some(tool => tool.name === 'browser_task_start')).toBe(chrome)
        expect(prompt.tools.some(tool => tool.name === 'sidebar_browser_open')).toBe(sidebar)
        const activeSections = prompt.sections.filter(section => section.text.length > 0).map(section => section.name)
        expect(activeSections.includes('browser-use:browser-use-verboo-extension')).toBe(chrome)
        expect(activeSections.includes('browser-use:desktop-sidebar')).toBe(sidebar)
      }
      return { chrome, sidebar }
    } finally {
      admitted.dispose()
    }
  }
  claim(f.first, 1, 'Abra o pedido na extensão do Chrome.')
  expect(await browsers(f.first, true)).toEqual({ chrome: true, sidebar: false })
  expect(await browsers(f.second)).toEqual({ chrome: true, sidebar: true })
  claim(f.second, 1, 'Abra na sidebar.', 'user', f.first.ctx)
  claim(f.first, 1, 'Abra na sidebar.', 'system-prompt')
  expect(await browsers(f.first)).toEqual({ chrome: true, sidebar: false })
  claim(f.first, 1, 'Confira o comprovante.')
  expect(await browsers(f.first)).toEqual({ chrome: true, sidebar: false })
  claim(f.first, 2, 'Abra na sidebar.')
  expect(await browsers(f.first, true)).toEqual({ chrome: false, sidebar: true })
  claim(f.first, 3, 'Abra o site.')
  expect(await browsers(f.first)).toEqual({ chrome: true, sidebar: true })
})

it('rejects unowned task use and cleans up only the still-live task on product disposal', async () => {
  const f = await fixture()
  const first = (await f.begin()).taskId
  const second = (await f.begin({ objective: 'Inspect fixture information' }, f.second)).taskId
  expect(f.first.ctx.tools.get('sidebar_browser_observe')).toBeUndefined()
  await expect(f.invoke('tabs_list', { taskId: first }, f.second)).rejects.toThrow('does not belong to this conversation')
  await expect(f.invoke('task_recover', { taskId: second }, f.second)).rejects.toThrow('no pending start recovery')
  await expect(f.invoke('task_finish', { taskId: first })).resolves.toEqual({ status: 'finished' })
  await expect(f.invoke('task_finish', { taskId: first })).rejects.toThrow('does not belong to this conversation')
  expect(f.finishTask).toHaveBeenCalledExactlyOnceWith(first, signal)
  f.cleanupTask.mockRejectedValueOnce(null)
  await f.mount.dispose()
  expect(f.cleanupTask).toHaveBeenCalledExactlyOnceWith(second)
  expect(f.second.ctx.tools.get('browser_task_start')).toBeUndefined()
  expect(f.dispose).toHaveBeenCalledOnce()
})

function interruptDisposal(agent: Agent, error: Error) {
  const inject = agent.ctx.inject.bind(agent.ctx)
  return vi.spyOn(agent.ctx, 'inject').mockImplementationOnce((dependencies, callback) => {
    const fiber = inject(dependencies, callback)
    const dispose = fiber.dispose
    vi.spyOn(fiber, 'dispose').mockImplementationOnce(async () => {
      await dispose()
      throw error
    })
    return fiber
  })
}

it('cleans up a failed conversation setup and lets the same conversation register again', async () => {
  const f = await fixture({ empty: true })
  const setupError = new Error('Fixture tool registration rejected')
  vi.spyOn(f.first.ctx.tools, 'register').mockImplementationOnce(() => { throw setupError })
  const owner = interruptDisposal(f.first, new Error('Fixture registration cleanup failed'))
  await expect(f.ctx.serial('agent/created', { agent: f.first, source: 'startup' })).rejects.toBe(setupError)
  expect(f.first.ctx.tools.get('browser_task_start')).toBeUndefined()
  await f.ctx.serial('agent/created', { agent: f.first, source: 'resume' })
  expect(owner).toHaveBeenCalledTimes(2)
  expect(f.first.ctx.tools.get('browser_task_start')).toBeDefined()
})

it('continues provider cleanup even when independent conversation disposals reject', async () => {
  const f = await fixture({ empty: true })
  interruptDisposal(f.first, new Error('Fixture conversation teardown failed'))
  interruptDisposal(f.second, new Error('Fixture provider teardown failed'))
  await f.ctx.serial('agent/created', { agent: f.first, source: 'startup' })
  await f.ctx.serial('agent/created', { agent: f.second, source: 'startup' })
  const firstTask = (await f.begin()).taskId
  const secondTask = (await f.begin({ objective: 'Review fixture help' }, f.second)).taskId
  f.ctx.emit('agent/disposed', { agent: f.first })
  await vi.waitFor(() => { expect(f.first.ctx.tools.get('browser_task_start')).toBeUndefined() })
  await f.mount.dispose()
  expect(f.cleanupTask.mock.calls).toEqual([[firstTask], [secondTask]])
  expect(f.release).toHaveBeenCalledOnce()
  expect(f.dispose).toHaveBeenCalledOnce()
})

it('validates starting fields and derives only the requested safe initial location', async () => {
  const f = await fixture()
  for (const objective of [' ', 'a'.repeat(2001)]) {
    await expect(f.invoke('task_start', { objective })).rejects.toThrow('objective must contain')
  }
  for (const groupTitle of [' ', 'a'.repeat(49)]) {
    await expect(f.invoke('task_start', { objective: 'Fixture', groupTitle })).rejects.toThrow('groupTitle must contain')
  }
  await expect(f.invoke('task_start', { objective: 'Fixture', startUrl: 'a'.repeat(8193) })).rejects.toThrow('startUrl must be at most')
  expect(f.startTask).not.toHaveBeenCalled()
  const unbroken = 'unbrokenfixture'.repeat(5)
  const cases = [
    { objective: 'Use the browser. Open Fixture help', startUrl: page, groupTitle: 'Fixture help' },
    { objective: `Use o navegador conectado para, em uma nova aba desta tarefa, abra a central de ajuda em ${page}, e me informe o título`,
      groupTitle: 'a central de ajuda', inferred: page },
    { objective: `Open ${page}.`, groupTitle: 'Tarefa no navegador', inferred: page },
    { objective: 'Read all the relevant public release information for the example desktop application', groupTitle: 'Read all the relevant public release' },
    { objective: unbroken, groupTitle: unbroken.slice(0, 48) },
    { objective: 'Open http://[malformed', groupTitle: 'Tarefa no navegador' },
    { objective: 'Open https://fixture-user@fixture.example.invalid/', groupTitle: 'Tarefa no navegador' },
    { objective: 'Open https://:fixture-password@fixture.example.invalid/', groupTitle: 'Tarefa no navegador' },
    { objective: `Open a public help page at ${page};`, groupTitle: 'a public help page', inferred: page },
  ]
  for (const config of cases) {
    const manual = config.startUrl === undefined ? {} : { startUrl: config.startUrl, groupTitle: config.groupTitle }
    const { taskId } = await f.begin({ objective: config.objective, ...manual })
    const url = config.startUrl ?? config.inferred
    expect(f.startTask).toHaveBeenLastCalledWith(taskId, { objective: config.objective, groupTitle: config.groupTitle,
      ...(url === undefined ? {} : { startUrl: url }) }, signal, 'fixture-extension-profile')
  }
})

const unknownStart = () => new BrowserCommandError('Fixture native connection was lost', true)
const cannotRecover = () => new BrowserCommandError('Fixture state is unavailable', true, false, undefined, 'TASK_START_RECOVERY_UNAVAILABLE')

it('retries a lost start using the original task and start arguments', async () => {
  const f = await fixture()
  f.startTask.mockRejectedValueOnce(unknownStart()).mockRejectedValueOnce(unknownStart()).mockRejectedValueOnce(new Error('Fixture failure'))
  const { taskId, started } = await f.begin({ objective: 'Review fixture help', startUrl: page, groupTitle: 'Fixture help' })
  expect(started).toMatchObject({ taskId, status: 'outcome_unknown' })
  const [original] = f.startTask.mock.calls
  await expect(f.invoke('task_recover', { taskId }, f.second)).rejects.toThrow('does not belong')
  await expect(f.invoke('task_recover', { taskId })).resolves.toMatchObject({ taskId, status: 'outcome_unknown' })
  await expect(f.invoke('task_recover', { taskId })).rejects.toThrow('Fixture failure')
  await expect(f.invoke('task_recover', { taskId })).resolves.toEqual({ taskId, tabRef })
  await expect(f.invoke('task_recover', { taskId })).rejects.toThrow('no pending start recovery')
  expect(f.startTask.mock.calls).toEqual(Array.from({ length: 4 }, () => original))
})

it('stops after the bridge loses its original state and never treats a rejected start as owned', async () => {
  const f = await fixture()
  f.startTask.mockRejectedValueOnce(cannotRecover()).mockRejectedValueOnce(unknownStart())
    .mockRejectedValueOnce(cannotRecover()).mockRejectedValueOnce(new BrowserCommandError('Fixture refused setup', false))
  const direct = await f.begin()
  expect(direct.started).toMatchObject({ status: 'requires_inspection', taskId: direct.taskId })
  await expect(f.invoke('task_recover', { taskId: direct.taskId })).rejects.toThrow('no pending start recovery')
  const { taskId } = await f.begin()
  await expect(f.invoke('task_recover', { taskId })).resolves.toMatchObject({ taskId, status: 'requires_inspection' })
  await expect(f.invoke('task_recover', { taskId })).rejects.toThrow('no pending start recovery')
  await expect(f.invoke('task_start', { objective: 'Read fixture' })).rejects.toThrow('Fixture refused setup')
  const rejected = f.startTask.mock.lastCall?.[0] ?? ''
  await expect(f.invoke('task_finish', { taskId: rejected })).rejects.toThrow('does not belong')
})

it('passes bounded optional fields through the registered task controls', async () => {
  const f = await fixture()
  const { taskId } = await f.begin()
  const call = async (tool: string, command: string, fields: JsonValue) => {
    await expect(f.invoke(tool, { taskId, ...(fields as Record<string, JsonValue>) })).resolves.toEqual({ status: 'ok' })
    expect(f.command).toHaveBeenLastCalledWith(taskId, command, fields, signal)
  }
  await call('tabs_list', 'tabs.list', {})
  await call('tabs_list', 'tabs.list', { offset: 10 })
  await call('tab_group_update', 'groups.update', { groupRef: 'fixture-group' })
  await call('tab_group_update', 'groups.update', { groupRef: 'fixture-group', title: 'Reference pages', color: 'blue', collapsed: false })
  await call('tab_open', 'tabs.open', { url: page })
  await call('tab_navigate', 'tabs.navigate', { tabRef, url: page })
  await call('tab_close', 'tabs.close', { tabRef })
  await call('history_search', 'history.search', { query: 'reference' })
  await call('history_search', 'history.search', { query: 'reference', maxResults: 2 })
  await call('download_start', 'downloads.start', { url: page + '.txt' })
  await call('downloads_search', 'downloads.search', {})
  await call('downloads_search', 'downloads.search', { query: 'fixture', maxResults: 2 })
  await call('downloads_search', 'downloads.search', { downloadId: 2 })
  for (const tool of ['tab_navigate', 'download_start']) {
    const tab = tool === 'tab_navigate' ? { tabRef } : {}
    await expect(f.invoke(tool, { taskId, ...tab, url: page + 'x'.repeat(8193) })).rejects.toThrow('url must be at most')
  }
  await expect(f.invoke('attention_raise', { taskId, tabRef, reason: 'login' })).resolves.toEqual({ status: 'ready' })
  expect(f.attention).toHaveBeenCalledExactlyOnceWith(taskId, tabRef, 'login', signal)
  const output = f.tool('tabs_list').output
  expect(output.render({}, { status: 'ok' })).toEqual([{ type: 'text', text: '{\n  "status": "ok"\n}' }])
})

it('returns ordinary observations and gives only recognized challenges to the user', async () => {
  const f = await fixture()
  const { taskId } = await f.begin()
  for (const result of [observation, { challenge: 'unexpected' }, null, [], 'unknown']) {
    f.command.mockResolvedValueOnce(result)
    await expect(f.invoke('page_observe', { taskId, tabRef })).resolves.toEqual(result)
  }
  expect(f.attention).not.toHaveBeenCalled()
  for (const challenge of ['login', 'mfa', 'captcha']) {
    f.command.mockResolvedValueOnce({ challenge }).mockResolvedValueOnce(observation)
    await expect(f.invoke('page_observe', { taskId, tabRef })).resolves.toEqual(observation)
    expect(f.attention).toHaveBeenLastCalledWith(taskId, tabRef, challenge, signal)
  }
})

it('reconciles only known non-dispatched interactions and waits for user challenge resolution', async () => {
  const f = await fixture()
  const { taskId } = await f.begin()
  const dom = { taskId, tabRef, action: { type: 'click', targetRef: 'read-only-control' } }
  const visual = { taskId, tabRef, action: { type: 'click', screenshotRef: 'fixture-capture', x: 0.5, y: 0.5 } }
  for (const [tool, params] of [['page_act', dom], ['page_visual_act', visual]] as const) {
    await expect(f.invoke(tool, params)).resolves.toEqual({ status: 'ok' })
    f.command.mockRejectedValueOnce(new BrowserCommandError('Fixture page changed', false, false, undefined, 'PAGE_INTERACTION'))
      .mockResolvedValueOnce(observation)
    await expect(f.invoke(tool, params)).resolves.toMatchObject({ dispatched: false, reconciliationRequired: true, observation })
    for (const error of [new Error('Fixture connection unavailable'),
      new BrowserCommandError('Fixture outcome unknown', true, false, undefined, 'PAGE_INTERACTION'),
      new BrowserCommandError('Fixture navigation unavailable', false, false, undefined, 'OTHER')]) {
      f.command.mockRejectedValueOnce(error)
      await expect(f.invoke(tool, params)).rejects.toBe(error)
    }
  }
  const challenge = new BrowserCommandError('Fixture requires attention', false, false, undefined, 'VISUAL_CHALLENGE')
  f.command.mockRejectedValueOnce(challenge).mockResolvedValueOnce(observation)
  await expect(f.invoke('page_visual_act', visual)).rejects.toThrow('challenge changed before it could be handled')
  f.command.mockRejectedValueOnce(challenge).mockResolvedValueOnce({ challenge: 'mfa' })
  await expect(f.invoke('page_visual_act', visual)).rejects.toThrow('capture a fresh screenshot before acting')
  expect(f.attention).toHaveBeenCalledExactlyOnceWith(taskId, tabRef, 'mfa', signal)
})

it('refuses captures while credentials are requested and validates the native screenshot response', async () => {
  const f = await fixture()
  const { taskId } = await f.begin()
  const args = { taskId, tabRef }
  const raw = { data: 'eA==', mediaType: 'image/jpeg', screenshotRef: 'fixture-capture', width: 10, height: 20 }
  f.command.mockResolvedValueOnce({ challenge: 'login' }).mockResolvedValueOnce({ challenge: 'mfa' })
  await expect(f.invoke('page_screenshot', args)).rejects.toThrow('page still requires user attention')
  expect(f.attention).toHaveBeenCalledExactlyOnceWith(taskId, tabRef, 'login', signal)
  for (const reply of [null, {}, { ...raw, data: '' }, { ...raw, data: 'A'.repeat(750001) },
    { ...raw, mediaType: 'image/png' }, { ...raw, screenshotRef: 2 }, { ...raw, width: '10' },
    { ...raw, width: 1.5 }, { ...raw, height: '20' }, { ...raw, height: 2.5 }]) {
    f.command.mockResolvedValueOnce(observation).mockResolvedValueOnce(reply)
    await expect(f.invoke('page_screenshot', args)).rejects.toThrow('invalid or oversized visual capture')
  }
  for (const data of ['!', 'eA']) {
    f.command.mockResolvedValueOnce(observation).mockResolvedValueOnce({ ...raw, data })
    await expect(f.invoke('page_screenshot', args)).rejects.toThrow('invalid JPEG encoding')
  }
  const cancelled = new AbortController()
  f.command.mockResolvedValueOnce(observation).mockImplementationOnce(async () => {
    cancelled.abort(new Error('Fixture capture interrupted'))
    return Promise.resolve(raw)
  })
  await expect(f.invoke('page_screenshot', args, f.first, cancelled.signal)).rejects.toThrow('Fixture capture interrupted')
  expect(f.saveImage).not.toHaveBeenCalled()
})

it('transfers a released screenshot as an attachment with bounded metadata', async () => {
  const f = await fixture()
  const { taskId } = await f.begin()
  const raw = { data: 'eA==', mediaType: 'image/jpeg', screenshotRef: 'fixture-capture', width: 10, height: 20 }
  const args = { taskId, tabRef }
  const attachment = { attachmentId: 'sample-image', mediaType: 'image/jpeg', bytes: 1, width: 10, height: 20 }
  const full = { screenshotRef: raw.screenshotRef, tabRef, url: page, title: 'Fixture', capturedAt: 123,
    width: 10, height: 20, viewportWidth: 30, viewportHeight: 40, attachment }
  f.command.mockResolvedValueOnce({ challenge: 'captcha' }).mockResolvedValueOnce(observation).mockResolvedValueOnce({ ...raw, ...full })
  await expect(f.invoke('page_screenshot', args)).resolves.toEqual(full)
  f.command.mockResolvedValueOnce(observation).mockResolvedValueOnce(raw)
  await expect(f.invoke('page_screenshot', args)).resolves.toMatchObject({ url: '', title: '', viewportWidth: 10, viewportHeight: 20 })
  f.command.mockResolvedValueOnce(observation)
    .mockResolvedValueOnce({ ...raw, capturedAt: Infinity, viewportWidth: Infinity, viewportHeight: NaN })
  await expect(f.invoke('page_screenshot', args)).resolves.toMatchObject({ viewportWidth: 10, viewportHeight: 20 })
  expect(f.saveImage).toHaveBeenLastCalledWith({ data: Buffer.from('x'), mediaType: 'image/jpeg', name: 'Verboo browser screenshot.jpg' })
  const output = f.tool('page_screenshot').output
  expect(output.render(args, full)).toMatchObject([{ type: 'text' }, { type: 'image', attachment }])
  for (const value of [null, [], { attachment: [] }, { attachment: {} },
    { attachment: { ...attachment, mediaType: 'image/png' } }, { attachment: { ...attachment, bytes: '1' } },
    { attachment: { ...attachment, bytes: 1.5 } }, { attachment: { ...attachment, width: '10' } },
    { attachment: { ...attachment, width: 1.5 } }, { attachment: { ...attachment, height: '20' } }, { attachment: { ...attachment, height: 1.5 } }]) {
    expect(output.render(args, value)).toEqual([{ type: 'text', text: JSON.stringify(value, null, 2) }])
  }
})
