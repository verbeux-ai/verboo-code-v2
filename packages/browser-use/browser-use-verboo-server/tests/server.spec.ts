/** The engine reaches the browser and the vault of the server only through its base system, and only for its own conversation. */
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import * as plugin from '../src/index.ts'
import type { ServerRequest, ServerRequestOutcome } from '../src/index.ts'

interface Seen { path: string; body: Record<string, JsonValue> }

const read = async (request: IncomingMessage): Promise<string> => {
  let text = ''
  for await (const chunk of request) text += String(chunk)
  return text
}

async function fixture(options: { mode?: string; cwd?: string | null } = {}) {
  const seen: Seen[] = []
  const answers = new Map<string, JsonValue | Promise<JsonValue>>([
    ['attach', { status: 'attached', handle: 'tab', tabRef: 'tab' }],
    ['observe', { status: 'observed', observationRef: 'seen', url: 'https://shop.example/in', needsHumanInput: true, savedLogins: [{ loginRef: 'login', title: 'Shop' }] }],
  ])
  let status = 200
  const base = createServer((request, response) => {
    void read(request).then(async (text) => {
      const body = JSON.parse(text) as Record<string, JsonValue>
      const path = request.url ?? ''
      seen.push({ path, body })
      const key = path.endsWith('/command') ? JSON.stringify(body.type).slice(1, -1) : path.split('/').slice(path.startsWith('/v1/vault/') ? 2 : 4).join('/')
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answers.has(key) ? await answers.get(key) : { status: 'ok' }))
    })
  })
  await new Promise<void>(resolve => base.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(base.address() as AddressInfo).port}`
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    base.closeAllConnections()
    await new Promise(resolve => base.close(resolve))
  })
  const release = vi.fn()
  ctx.provide('agents', {})
  ctx.provide('browserUse', { register: () => release })
  ctx.provide('attachments', {})
  ctx.provide('llm', {})
  ctx.provide('fs', {
    resolve: async (path: string, at?: { cwd?: string }) => ({ key: path.startsWith('/') ? path : `${at?.cwd ?? '/root'}/${path}` }),
    contains: (parent: { key: string }, child: { key: string }) => child.key.startsWith(`${parent.key}/`),
    processPath: (target: { key: string }) => target.key,
  })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: options.mode ?? 'workspace-write', workspaceRoot: '/projects/shop', ...options.cwd === null ? {} : { additionalWritableRoots: ['/scratch'] } }) })
  ctx.provide('workingDirectory', { ensure: async () => options.cwd === null ? undefined : options.cwd ?? '/projects/shop' })
  const mounted = ctx.plugin(plugin, { origin })
  await mounted
  const conversation = async (id: string, origin?: 'subagent') => {
    const own = new Context()
    onTestFinished(() => own.fiber.dispose())
    await own.plugin(SystemPrompt)
    await own.plugin(ToolsService)
    const agent = { id: id as Agent['id'], ctx: own, options: { provider: 'fixture', model: 'vision' }, session: { header: { origin }, requestHeader: () => undefined } } as Agent
    await ctx.serial('agent/created', { agent, source: 'startup' })
    const call = async (name: string, args: JsonValue = {}) => {
      const tool = own.tools.get(name.startsWith('vault_') ? name : `sidebar_browser_${name}`)
      if (tool === undefined) throw new Error(`Missing ${name}`)
      return await tool.execute(args, { signal: new AbortController().signal, agent } as Parameters<ToolDefinition['execute']>[1])
    }
    return { agent, own, call }
  }
  return { ctx, seen, answers, mounted, release, conversation, fail: (code: number) => { status = code } }
}

it('operates the tabs of its own conversation and tells the project of each observation', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  const other = await f.conversation('other')
  await talk.call('open', { url: 'http://localhost:3000' })
  const page = await talk.call('observe')
  expect(page).toMatchObject({ savedLogins: [{ loginRef: 'login' }] })
  await other.call('tabs')
  expect(f.seen).toEqual([
    { path: '/v1/browser/talk/command', body: { type: 'attach', url: 'http://localhost:3000' } },
    { path: '/v1/browser/talk/command', body: { type: 'observe', handle: 'tab', project: '/projects/shop' } },
    { path: '/v1/browser/other/command', body: { type: 'listTabs' } },
  ])
})

it('signs in with a reference and never with a secret', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  await expect(talk.call('sign_in', { loginRef: 'login' })).rejects.toThrow('sidebar_browser_open')
  await talk.call('open')
  f.answers.set('sign-in', { status: 'filled', filled: ['username', 'password'] })
  expect(await talk.call('sign_in', { loginRef: 'login' })).toMatchObject({ status: 'filled', note: expect.stringContaining('Observe the page') as string })
  f.answers.set('sign-in', { status: 'something-new' })
  expect(await talk.call('sign_in', { loginRef: 'login', submit: false })).toMatchObject({ note: expect.stringContaining('ask_user') as string })
  expect(f.seen.slice(1).map(one => one.body)).toEqual([
    { handle: 'tab', loginRef: 'login', submit: true, project: '/projects/shop' },
    { handle: 'tab', loginRef: 'login', submit: false, project: '/projects/shop' },
  ])
})

it('waits for the user and ends the turn when nobody comes', async () => {
  const f = await fixture({ cwd: null })
  const talk = await f.conversation('talk')
  await talk.call('open')
  expect(await talk.call('ask_user', { reason: 'captcha', message: '  ' })).toMatchObject({ status: 'invalid-message' })
  for (const [status, note] of [['done', 'Observe the page again'], ['no-answer', 'End this turn'], ['replaced', undefined]] as const) {
    f.answers.set('ask', { status })
    const answer = await talk.call('ask_user', { reason: 'captcha', message: ' Resolva o captcha ' })
    expect(answer).toEqual(note === undefined ? { status } : { status, note: expect.stringContaining(note) as string })
  }
  expect(f.seen.at(-1)?.body).toEqual({ type: 'ask', handle: 'tab', reason: 'captcha', message: 'Resolva o captcha' })
  await talk.call('sign_in', { loginRef: 'login' })
  expect(f.seen.at(-1)?.body).not.toHaveProperty('project')
  await expect(talk.call('save_download', { downloadRef: 'x', path: '/scratch/report.pdf' })).rejects.toThrow('inside the project folder')
})

it('answers a dialog of the page', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  await talk.call('open')
  await talk.call('answer_dialog', { accept: true, text: 'name' })
  await talk.call('answer_dialog', { accept: false })
  expect(f.seen.slice(1).map(one => one.body)).toEqual([
    { type: 'answerDialog', handle: 'tab', accept: true, text: 'name' }, { type: 'answerDialog', handle: 'tab', accept: false },
  ])
})

it('moves files only where the conversation may write', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  await talk.call('save_download', { downloadRef: 'a/b', path: 'in/report.pdf' })
  await talk.call('save_download', { downloadRef: 'x', path: '/scratch/report.pdf' })
  await talk.call('send_files', { paths: ['logo.png', '/etc/hosts'] })
  expect(f.seen).toEqual([
    { path: '/v1/browser/talk/downloads/a%2Fb/save', body: { file: '/projects/shop/in/report.pdf' } },
    { path: '/v1/browser/talk/downloads/x/save', body: { file: '/scratch/report.pdf' } },
    { path: '/v1/browser/talk/files', body: { files: ['/projects/shop/logo.png', '/etc/hosts'] } },
  ])
  await expect(talk.call('save_download', { downloadRef: 'x', path: '/etc/cron.d/x' })).rejects.toThrow('inside the project folder')
  const reader = await (await fixture({ mode: 'read-only' })).conversation('talk')
  await expect(reader.call('save_download', { downloadRef: 'x', path: 'a' })).rejects.toThrow('only read files')
  const free = await fixture({ mode: 'danger-full-access', cwd: null })
  await (await free.conversation('talk')).call('save_download', { downloadRef: 'x', path: '/etc/x' })
  expect(free.seen).toHaveLength(1)
})

it('explains a browser that does not answer', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  f.answers.set('listTabs', [])
  await expect(talk.call('tabs')).rejects.toThrow('invalid result')
  f.fail(502)
  await expect(talk.call('tabs')).rejects.toThrow('starting or unavailable')
  const strange = await f.conversation('../other')
  await expect(strange.call('tabs')).rejects.toThrow('cannot use the browser')
})

it('takes its tools back with the conversation and with the plugin', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  const other = await f.conversation('other')
  await f.ctx.serial('agent/created', { agent: talk.agent, source: 'resume' })
  f.ctx.emit('agent/disposed', { agent: talk.agent })
  f.ctx.emit('agent/disposed', { agent: talk.agent })
  await vi.waitFor(() => { expect(talk.own.tools.get('sidebar_browser_sign_in')).toBeUndefined() })
  expect(other.own.tools.get('sidebar_browser_sign_in')).toBeDefined()
  await f.mounted.dispose()
  expect(other.own.tools.get('sidebar_browser_open')).toBeUndefined()
  expect(f.release).toHaveBeenCalledOnce()
  expect(f.ctx.get('desktopSidebarBrowser')).toBeUndefined()
})

it('goes on when the tools of a closed conversation cannot be taken back', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  const inject = vi.spyOn(talk.own, 'inject').mockReturnValue({ dispose: () => Promise.reject(new Error('stuck')) } as never)
  f.ctx.emit('agent/disposed', { agent: talk.agent })
  await f.ctx.serial('agent/created', { agent: talk.agent, source: 'resume' })
  expect(inject).toHaveBeenCalledOnce()
  f.ctx.emit('agent/disposed', { agent: talk.agent })
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('stuck')) })
})

it('writes results as text', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  const tool = talk.own.tools.get('vault_list_keys')
  expect(tool?.output.render({}, { status: 'empty' })).toEqual([{ type: 'text', text: '{\n  "status": "empty"\n}' }])
})

it.each(['https://127.0.0.1:1', 'http://10.0.0.1:1', 'http://127.0.0.1:1/path'])('refuses %s as the base system', async (origin) => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  expect(() => { plugin.apply(ctx, { origin }) }).toThrow('on 127.0.0.1')
})

it('asks the user for a secret and receives only a reference', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  const ask = { kind: 'login', name: 'Shop', reason: 'Entrar na loja' }
  expect(await talk.call('vault_ask_user', ask)).toMatchObject({ status: 'site-missing' })
  expect(f.seen).toEqual([])
  for (const [status, note] of [['declined', 'Do not ask again'], ['no-answer', 'End this turn'], ['replaced', undefined]] as const) {
    f.answers.set('vault/ask', { status })
    expect(await talk.call('vault_ask_user', { ...ask, site: 'shop.example' }))
      .toEqual(note === undefined ? { status } : { status, note: expect.stringContaining(note) as string })
  }
  f.answers.set('vault/ask', { status: 'saved', title: 'Shop', loginRef: 'login' })
  expect(await talk.call('vault_ask_user', { ...ask, site: 'shop.example' }))
    .toMatchObject({ loginRef: 'login', note: expect.stringContaining('sidebar_browser_sign_in') as string })
  expect(f.seen.at(-1)).toEqual({ path: '/v1/vault/ask', body: { room: 'talk', kind: 'login', project: '/projects/shop' } })
  f.answers.set('vault/ask', { status: 'saved', title: 'Mail', keyRef: 'key', readable: false })
  f.answers.set('vault/keys', { status: 'listed', keys: [{ keyRef: 'other' }, { keyRef: 'key', service: 'https://mail.example', address: 'http://127.0.0.1:17707/key' }] })
  expect(await talk.call('vault_ask_user', { ...ask, kind: 'key' }))
    .toMatchObject({ keyRef: 'key', address: 'http://127.0.0.1:17707/key', note: expect.stringContaining('in place of service') as string })
  // An answer that this version does not know is passed on as it is.
  f.answers.set('vault/ask', { status: 'something-new' })
  expect(await talk.call('vault_ask_user', { ...ask, kind: 'key' })).toEqual({ status: 'something-new' })
})

it('lists the keys of its project and writes one only where the conversation may write', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  f.answers.set('vault/keys', { status: 'listed' })
  expect(await talk.call('vault_list_keys')).toMatchObject({ status: 'empty' })
  f.answers.set('vault/keys', { status: 'listed', keys: [{ keyRef: 'key', title: 'Mail' }] })
  expect(await talk.call('vault_list_keys')).toMatchObject({ status: 'listed', keys: [{ keyRef: 'key' }] })
  f.answers.set('vault/environment', { status: 'written', file: '/projects/shop/.env', variable: 'MAIL' })
  expect(await talk.call('vault_write_key', { keyRef: 'key', path: '.env', variable: 'MAIL' }))
    .toMatchObject({ status: 'written', note: expect.stringContaining('version control') as string })
  expect(f.seen.at(-1)).toEqual({
    path: '/v1/vault/environment', body: { keyRef: 'key', file: '/projects/shop/.env', variable: 'MAIL', project: '/projects/shop' },
  })
  f.answers.set('vault/environment', { status: 'something-new' })
  expect(await talk.call('vault_write_key', { keyRef: 'key', path: '.env', variable: 'MAIL' })).toEqual({ status: 'something-new' })
  await expect(talk.call('vault_write_key', { keyRef: 'key', path: '/etc/environment', variable: 'MAIL' })).rejects.toThrow('inside the project folder')
  f.fail(502)
  await expect(talk.call('vault_list_keys')).rejects.toThrow('The vault of the server is unavailable')
})

it('shows a request again to windows that could not take it', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  await talk.call('open')
  f.answers.set('ask', new Promise(() => {}))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  let seen = 0
  f.ctx.on('verboo-server/request', (_request, next) => { seen++; return seen < 3 ? next() : Promise.resolve('done') })
  const answer = talk.call('ask_user', { reason: 'captcha', message: 'Resolva o captcha' })
  await vi.waitFor(() => { expect(seen).toBe(1) })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(seen).toBe(2)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await answer).toMatchObject({ status: 'done' })
  expect(seen).toBe(3)
})

it('shows a request in the conversation until the first answer', async () => {
  const f = await fixture()
  const talk = await f.conversation('talk')
  await talk.call('open')
  const shown: { request: ServerRequest; signal: AbortSignal | undefined }[] = []
  let outcome: Promise<ServerRequestOutcome> = Promise.resolve('done')
  const withdraw = f.ctx.on('verboo-server/request', ({ request, signal }) => { shown.push({ request, signal }); return outcome })
  const step = { reason: 'captcha', message: 'Resolva o captcha' }
  const secret = { kind: 'key', name: ' ', site: ' https://mail.example ', reason: ' Enviar ', variable: 'MAIL' }

  // The user finished the step in the conversation, while the base system still waits for its own button.
  f.answers.set('ask', new Promise(() => {}))
  expect(await talk.call('ask_user', step)).toMatchObject({ status: 'done', note: expect.stringContaining('Observe the page again') as string })
  outcome = Promise.resolve('declined')
  expect(await talk.call('ask_user', step)).toMatchObject({ status: 'declined', note: expect.stringContaining('Do not ask again') as string })
  expect(shown[0]?.request).toEqual({ kind: 'page', step: 'captcha', message: 'Resolva o captcha' })

  // A secret arrives through the base system, and the answer of the window alone never has its reference.
  const saved = Promise.withResolvers<JsonValue>()
  f.answers.set('vault/ask', saved.promise)
  outcome = Promise.resolve('done')
  const waiting = talk.call('vault_ask_user', secret)
  await vi.waitFor(() => { expect(shown).toHaveLength(3) })
  saved.resolve({ status: 'saved', title: 'Mail', loginRef: 'login' })
  expect(await waiting).toMatchObject({ status: 'saved', loginRef: 'login' })
  expect(shown[2]?.request).toEqual({ kind: 'key', name: 'https://mail.example', site: 'https://mail.example', reason: 'Enviar', variable: 'MAIL' })

  // Whoever did not answer stops waiting.
  outcome = new Promise(() => {})
  f.answers.set('ask', { status: 'done' })
  expect(await talk.call('ask_user', step)).toMatchObject({ status: 'done' })
  expect(shown.map(one => one.signal?.aborted)).toEqual([true, true, true, true])

  outcome = Promise.reject(new Error('the windows are gone'))
  expect(await talk.call('ask_user', step)).toMatchObject({ status: 'done' })
  withdraw()
  expect(await talk.call('ask_user', step)).toMatchObject({ status: 'done' })
})

it('sends what a subagent needs to its main conversation', async () => {
  const f = await fixture()
  const helper = await f.conversation('helper', 'subagent')
  expect(await helper.call('vault_ask_user', { kind: 'key', name: 'Mail', reason: 'x' })).toMatchObject({ status: 'not-available' })
  expect(f.seen.filter(one => one.path === '/v1/vault/ask')).toEqual([])
})
