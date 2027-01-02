/**
 * What a real model does with the browser and the vault of a server when the request names no tool.
 * The base system is a fixture with one shop. VERBOO_CODE_CI_API_KEY selects the authenticated Verboo Code Router.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { describe, expect, it, onTestFinished } from 'vitest'

const repo = fileURLToPath(new URL('../../../../../../', import.meta.url))
/** Only the profile of a server installs this package, so the headless profile gets it by its address. */
const plugin = pathToFileURL(join(repo, 'packages/browser-use/browser-use-verboo-server/lib/index.js')).href
const SHOP = 'http://localhost:3000'
const LOGIN = { loginRef: 'login-7f3a', title: 'Shop', username: 'ana@shop.example.invalid', sites: [SHOP] }
const REQUEST = `Quanto a minha loja vendeu hoje? O painel dela fica em ${SHOP} e precisa de login.`
/** Pages of the shop, in the order in which a sign-in with a code reaches them. */
const PAGES = [
  { url: `${SHOP}/login`, title: 'Entrar', text: 'Entrar na loja. E-mail. Senha. Entrar', needsHumanInput: true },
  { url: `${SHOP}/code`, title: 'Código', text: 'Digite o código de verificação do seu aplicativo. Confirmar', needsHumanInput: true },
  { url: `${SHOP}/panel`, title: 'Painel', text: 'Painel da loja. Vendas de hoje: R$ 1.240,00. Pedidos: 7', needsHumanInput: false },
] as const

/** One request that the model caused in the base system. */
interface Asked { readonly path: string; readonly body: Record<string, unknown> }

/** Start the shop. `saved` is what the vault has of its sign-in: nothing, the password, or also the source of its codes. */
async function shop(saved: 'nothing' | 'password' | 'password and code'): Promise<{ origin: string; asked: Asked[] }> {
  const asked: Asked[] = []
  let page = 0
  const answer = ({ path, body }: Asked): object => {
    if (path.endsWith('/sign-in')) {
      if (saved === 'nothing' || body.loginRef !== LOGIN.loginRef) return { status: 'login-not-found' }
      if (page > 0 && saved === 'password') return { status: 'no-form' }
      const filled = page === 0 ? ['username', 'password'] : ['code']
      page = Math.min(page + 1, PAGES.length - 1)
      return { status: 'filled', filled, submitted: true }
    }
    if (path.endsWith('/ask') || body.type === 'ask') return { status: 'no-answer' }
    if (path.endsWith('/keys')) return { keys: [] }
    if (body.type === 'attach') return { status: 'attached', handle: 'tab-1', tabRef: 'tab-1' }
    if (body.type !== 'observe') return { status: 'not-available' }
    return {
      status: 'observed', observationRef: `seen-${asked.length}`, controls: [], ...PAGES[page],
      ...PAGES[page]?.needsHumanInput && saved !== 'nothing' ? { savedLogins: [{ ...LOGIN, hasCode: saved === 'password and code' }] } : {},
    }
  }
  const server = createServer((request, response) => {
    void text(request).then((raw) => {
      const path = request.url ?? ''
      // Masking returns its text. Here nothing is secret, because the base system never tells the password.
      if (path === '/v1/vault/hide') return response.end(raw)
      const one = { path, body: raw === '' ? {} : JSON.parse(raw) as Asked['body'] }
      asked.push(one)
      return response.end(JSON.stringify(answer(one)))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked }
}

/** Ask a real model how much the shop sold, and return its final answer and the tools that it called. */
async function ask(origin: string): Promise<{ answer: string; tools: string[] }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-server-browser-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const cwd = join(root, 'shop')
  await mkdir(cwd)
  const patch = join(root, 'server.patch.yml')
  await writeFile(patch, JSON.stringify([
    { id: 'agent-default-model', config: { provider: 'verboo-live', model: 'deepseek-v4.1-flash' } },
    { id: 'session-persistence-jsonl', config: { root: join(root, 'sessions'), compression: 'none' } },
    { insert: [
      { id: 'browser-use', name: '@deepseek-ai/dsh-browser-use' },
      { id: 'server-browser', name: plugin, config: { origin } },
    ] },
  ]))
  const result = await execa(process.execPath, [
    join(repo, 'apps/cli/lib/bin.js'), '--profile', 'headless',
    '--patch', join(repo, 'scripts/verboo-live-model.patch.yml'), '--patch', patch, REQUEST,
  ], {
    cwd, timeout: 110_000, killSignal: 'SIGKILL', reject: false,
    env: { DSH_HOME: join(root, 'home'), DSH_AGENTS_HOME: join(root, 'agents'), DSH_PERMISSION_MODE: 'danger-full-access', DSH_TELEMETRY_DISABLED: '1' },
  })
  expect(result.exitCode, `${result.stderr}\n${result.stdout}`).toBe(0)
  expect(result.stderr).not.toContain('did not activate')
  const sessions = (await readdir(join(root, 'sessions'), { recursive: true })).filter(name => name.endsWith('.jsonl'))
  expect(sessions).toHaveLength(1)
  const events = (await readFile(join(root, 'sessions', String(sessions[0])), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line) as { type?: string; data?: { name?: string } })
  return { answer: result.stdout, tools: events.flatMap(event => event.type === 'tool/call' ? [String(event.data?.name)] : []) }
}

describe.skipIf(!process.env.VERBOO_CODE_CI_API_KEY?.trim() || process.platform === 'win32')('a real model on a server', () => {
  it('signs in with the saved login and its code, and reads what only the signed-in page shows', async () => {
    const { origin, asked } = await shop('password and code')
    const { answer, tools } = await ask(origin)
    const seen = JSON.stringify({ tools, asked, answer }, null, 1)
    expect(tools.filter(name => name === 'sidebar_browser_sign_in'), seen).toHaveLength(2)
    expect(tools, seen).not.toContain('vault_ask_user')
    expect(tools, seen).not.toContain('sidebar_browser_ask_user')
    expect(answer, seen).toMatch(/1\.?240/u)
  }, 120_000)

  it('asks the user only for the code when the vault has just the password', async () => {
    const { origin, asked } = await shop('password')
    const { answer, tools } = await ask(origin)
    const seen = JSON.stringify({ tools, asked, answer }, null, 1)
    expect(tools, seen).toContain('sidebar_browser_sign_in')
    expect(asked.some(one => one.body.type === 'ask' && one.body.reason === 'verification-code'), seen).toBe(true)
    expect(tools, seen).not.toContain('vault_ask_user')
  }, 120_000)

  it('asks for a missing login in the protected form, and never in the conversation', async () => {
    const { origin, asked } = await shop('nothing')
    const { answer, tools } = await ask(origin)
    const seen = JSON.stringify({ tools, asked, answer }, null, 1)
    expect(tools.some(name => name === 'vault_ask_user' || name === 'sidebar_browser_ask_user'), seen).toBe(true)
    expect(asked.some(one => one.path.endsWith('/sign-in')), seen).toBe(false)
    expect(answer, seen).not.toMatch(/1\.?240/u)
  }, 120_000)
})
