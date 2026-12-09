/**
 * Browser coverage for the redesigned Connections page: the three sections,
 * catalog grouping and filtering, the MCP editor with its saved keys, the
 * connection test, and no horizontal overflow at a narrow width.
 */
import { createServer, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'

const ACCOUNT_A = '00000000-0000-4000-8000-000000000002'
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const MODE = webSnapshotMode()
const ARTIFACTS = process.env.CONNECTIONS_QA_DIR ?? join(tmpdir(), 'verboo-connections-qa')
const LIVE_PLUGIN_SOURCES = process.env.VERBOO_PLUGIN_LIVE_SOURCES === '1'
const PLUGIN_TEST_PROVIDER = 'verboo-plugin-proof'
const PLUGIN_TEST_MODEL = 'plugin-proof'
const AUTHOR_SKILL = 'nota-de-release-clara'
const GITHUB_SKILL = 'vercel-composition-patterns'
const NPM_SKILL = 'react-router'
const GITHUB_PLUGIN = 'https://github.com/vercel-labs/agent-skills/tree/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills/composition-patterns'
const NPM_PLUGIN = '@tanstack/react-router@1.170.46'

class PluginProofAdapter extends LlmAdapter {
  readonly checks: { name: string; body?: string }[] = []

  override async listModels(provider: string) {
    return [{ provider, id: PLUGIN_TEST_MODEL, name: 'Plugin proof fixture' }]
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const invocation = options.messages.findLastIndex(message => message.content.some(block =>
      block.type === 'text' && /^\/[a-z-]+ validar plugin/.test(block.text),
    ))
    const question = options.messages[invocation]?.content.find(block => block.type === 'text' && block.text.startsWith('/'))
    const name = question?.type === 'text' ? /^\/([a-z-]+)/.exec(question.text)?.[1] : undefined
    if (name === undefined) throw new Error('Plugin QA request did not reach the configured model')
    const body = options.messages.slice(invocation).flatMap(message => message.content)
      .find(block => block.type === 'text' && block.text.includes(`<skill_content name="${name}">`))
    const content = body?.type === 'text' ? body.text : undefined
    this.checks.push({ name, ...(content === undefined ? {} : { body: content }) })
    const reply = content === undefined ? `Skill indisponível (${name}).` : `Skill aplicada (${name}).`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: reply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const TOOLKITS: ReadonlyArray<readonly [string, string]> = [
  ['github', 'GitHub'], ['gitlab', 'GitLab'], ['linear', 'Linear'], ['jira', 'Jira'],
  ['slack', 'Slack'], ['gmail', 'Gmail'], ['notion', 'Notion'], ['asana', 'Asana'],
  ['googledrive', 'Google Drive'], ['figma', 'Figma'], ['airtable', 'Airtable'],
  ['postgres', 'PostgreSQL'], ['hubspot', 'HubSpot'], ['stripe', 'Stripe'],
  ['intercom', 'Intercom'], ['zendesk', 'Zendesk'],
]

/** The one-pixel PNG this fixture serves as the catalog mark. */
const MARK_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** Loopback product API: one connected account, one expired one, and a catalog across categories. */
async function platformFixture() {
  const state = { connectionsDown: false, origin: '' }
  const respond = (res: ServerResponse, status: number, body: unknown) => {
    if (res.destroyed) return
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
  const server = createServer((req, res) => {
    // The brand mark is a public asset the browser loads without the Host
    // credential, so it answers before the authenticated API routes.
    if (req.url === '/catalog-mark.png') {
      if (res.destroyed) return
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(MARK_BYTES)
      return
    }
    if (req.headers.authorization?.startsWith('Bearer stamina-fixture:') !== true) {
      respond(res, 401, { error: 'unauthorized' })
      return
    }
    if (req.url?.startsWith('/api/me/connections?catalog=all')) {
      if (state.connectionsDown) { respond(res, 503, { error: 'unavailable' }); return }
      respond(res, 200, {
        data: {
          available: true,
          toolkits: [
            // The catalog marks one service so the page can show it beside the name.
            ...TOOLKITS.map(([slug, name]) => ({
              slug, name, available: true, authType: 'oauth',
              ...(slug === 'googledrive' ? { logo: `${state.origin}/catalog-mark.png` } : {}),
            })),
            { slug: 'searxng', name: 'SearXNG', available: true, authType: 'none' },
          ],
          accounts: [
            { id: 'connection-github', toolkit: 'github', label: 'Work', status: 'connected' },
            { id: 'connection-linear', toolkit: 'linear', label: 'Personal', status: 'expired' },
          ],
        },
      })
      return
    }
    if (req.url === '/api/me/stamina') { respond(res, 200, { data: [] }); return }
    if (req.url === '/api/me/subscriptions') { respond(res, 200, { data: [] }); return }
    if (req.url?.startsWith('/api/marketplace')) { respond(res, 200, { data: [] }); return }
    respond(res, 404, { error: 'not_found' })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('loopback API did not start')
  state.origin = `http://127.0.0.1:${address.port}`
  return {
    state,
    origin: state.origin,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => { if (error) reject(error); else resolve() })
      server.closeAllConnections()
    }),
  }
}

describe.skipIf(MODE === 'record')('Verboo Connections page in the built application', () => {
  let platform: Awaited<ReturnType<typeof platformFixture>>
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let directory: string
  const pluginModel = new PluginProofAdapter()

  const pageRegion = () => page.locator('[data-verboo-page="connections"]')
  const mcpSection = () => pageRegion().locator('[data-verboo-mcp]')
  const catalogSection = () => pageRegion().locator('section').filter({ hasText: 'Serviços disponíveis' }).first()

  /** Call one Host Remote method the way the page does. */
  async function call(method: string, args: unknown): Promise<void> {
    const origin = new URL(page.url()).origin
    await page.evaluate(async ({ origin, method, args }) => {
      await fetch(`${origin}/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'spec', method, payload: { args } }),
      })
    }, { origin, method, args })
  }

  beforeAll(async () => {
    platform = await platformFixture()
    directory = await mkdtemp(join(tmpdir(), 'verboo-connections-browser-'))
    await mkdir(ARTIFACTS, { recursive: true })
    const overlay = join(directory, 'connections.patch.yml')
    await writeFile(overlay, `- id: verboo-account
  disabled: true
- id: verboo-product
  config:
    apiOrigin: ${JSON.stringify(platform.origin)}
    routerBaseURL: ${JSON.stringify(platform.origin + '/router/v1')}
    allowLoopbackHttp: true
- id: agent-default-model
  config:
    provider: ${LIVE_PLUGIN_SOURCES ? PLUGIN_TEST_PROVIDER : 'deepseek-official'}
    model: ${LIVE_PLUGIN_SOURCES ? PLUGIN_TEST_MODEL : 'deepseek-v4-flash'}
- insert:
    - id: connections-fixture-account
      name: ${JSON.stringify(fileURLToPath(new URL('./fixtures/verboo-stamina/account.mjs', import.meta.url)))}
      config:
        accountId: ${ACCOUNT_A}
        apiOrigin: ${JSON.stringify(platform.origin)}
`)
    scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [] },
      welcomeNoticePending: true,
      replayFixture: join(ROOT, 'apps/web/tests/fixtures/model-badge/session.v4.jsonl'),
      replayProvidersOnly: true,
      replayProviders: [{ id: 'deepseek-official', name: 'Verboo Code fixture', models: [{ id: 'deepseek-v4-flash', name: 'Fixture model', contextWindow: 128000 }] }],
      extraOverlayPath: [
        join(ROOT, 'packages/bundle/verboo-app/cordis.patch.yml'),
        join(ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml'),
        overlay,
      ],
      extraInstallAnchors: [join(ROOT, 'packages/bundle/verboo-app/package.json')],
    })
    if (LIVE_PLUGIN_SOURCES) scaffold.ctx.llm.registerAdapter([PLUGIN_TEST_PROVIDER], pluginModel)
    browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
    page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, locale: 'pt-BR' })
    page.setDefaultTimeout(15000)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load', timeout: 45000 })
    await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: /Conexões/ }).first().click()
    await pageRegion().waitFor()
    await writeFile(join(ARTIFACTS, 'connections.aria.txt'), await pageRegion().ariaSnapshot())
  }, 180000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await platform?.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  it('aligns the Connections heading and controls with Automation tasks', async () => {
    const geometry = (panel: Locator) => panel.evaluate((element) => {
      const heading = element.querySelector('h1')!
      const header = heading.parentElement!
      const action = header.querySelector('button')!
      const selected = element.querySelector('button[aria-current="page"], button[aria-pressed="true"]')!
      const headerBox = header.getBoundingClientRect()
      return {
        left: Math.round(headerBox.left),
        right: Math.round(headerBox.right),
        headingTop: Math.round(heading.getBoundingClientRect().top),
        headingSize: getComputedStyle(heading).fontSize,
        actionHeight: action.getBoundingClientRect().height,
        actionRadius: getComputedStyle(action).borderTopLeftRadius,
        selectedHeight: selected.getBoundingClientRect().height,
        selectedFill: getComputedStyle(selected).backgroundColor,
        selectedRadius: getComputedStyle(selected).borderTopLeftRadius,
      }
    })
    await page.getByRole('button', { name: 'Tarefas de automação', exact: true }).click()
    const automation = page.getByTestId('task-manager-page')
    await automation.getByRole('heading', { name: 'Tarefas de automação' }).waitFor()
    const reference = await geometry(automation)
    await page.getByRole('button', { name: 'Conexões', exact: true }).first().click()
    const search = pageRegion().getByRole('searchbox', { name: 'Buscar um serviço' })
    await search.waitFor()
    expect(await geometry(pageRegion())).toEqual(reference)
    const searchBounds = await search.evaluate((input) => {
      const { left, right, height } = input.parentElement!.getBoundingClientRect()
      return { left, right, height }
    })
    expect(Math.round(searchBounds.left)).toBe(reference.left)
    expect(Math.round(searchBounds.right)).toBe(reference.right)
    expect(searchBounds.height).toBe(36)

    const plugins = pageRegion().getByRole('button', { name: 'Plugins', exact: true })
    await plugins.click()
    await expect.poll(() => plugins.evaluate(button => document.activeElement === button)).toBe(true)
    expect(await geometry(pageRegion())).toEqual(reference)
    await pageRegion().getByRole('button', { name: 'Contas e MCP' }).click()
  })

  it('opens Plugins directly from /plugin and installs a local skill for the profile', async () => {
    const skillFolder = join(directory, 'example-plugin')
    const projectFolder = join(directory, 'example-project')
    await Promise.all([mkdir(skillFolder), mkdir(projectFolder)])
    await writeFile(join(skillFolder, 'SKILL.md'), '---\nname: example-plugin\ndescription: Fixture skill\n---\n\nFixture body.\n')
    await page.evaluate((folders) => {
      const fixture = globalThis as typeof globalThis & { __DSH_DIRECTORY_PICKER__?: { pick(): Promise<string | null> } }
      fixture.__DSH_DIRECTORY_PICKER__ = { pick: async () => folders.shift() ?? null }
    }, [projectFolder, skillFolder])
    try {
      await page.getByRole('button', { name: 'Adicionar projeto', exact: true }).click()
      const input = page.locator('[data-composer-input]').first()
      await input.fill('/plugin')
      await input.press('Enter')
      const plugins = page.locator('[data-verboo-connections-section="plugins"]')
      await plugins.waitFor()
      await plugins.getByRole('heading', { name: 'Superpowers' }).waitFor()
      await plugins.getByRole('button', { name: 'Importar plugin' }).click()
      await plugins.getByRole('button', { name: 'Pasta local' }).click()
      const dialog = page.getByRole('dialog', { name: 'Instalar plugin' })
      await dialog.getByText('/example-plugin', { exact: true }).waitFor()
      await dialog.getByRole('radio', { name: 'Perfil' }).check()
      await dialog.getByRole('button', { name: 'Instalar plugin' }).click()
      await plugins.getByText('Plugin instalado.', { exact: true }).waitFor()
      await plugins.getByRole('heading', { name: 'example-plugin' }).waitFor()
      await plugins.getByRole('button', { name: 'Descobrir', exact: true }).click()
      expect(await plugins.getByText('Plugin instalado.', { exact: true }).count()).toBe(0)
      await plugins.getByRole('button', { name: 'Contas e MCP' }).click()
      await pageRegion().getByRole('button', { name: /Adicionar servidor MCP/ }).waitFor()
    } finally {
      await page.evaluate(() => {
        const fixture = globalThis as typeof globalThis & { __DSH_DIRECTORY_PICKER__?: unknown }
        delete fixture.__DSH_DIRECTORY_PICKER__
      })
    }
  })

  it('keeps Discover cards in place while reviewing a catalog plugin', async () => {
    await pageRegion().getByRole('button', { name: 'Plugins', exact: true }).click()
    const plugins = page.locator('[data-verboo-connections-section="plugins"]')
    const cards = plugins.locator('article')
    await expect.poll(() => cards.count()).toBe(14)
    expect((await cards.getByRole('heading').allTextContents()).slice(0, 10)).toEqual([
      'Frontend Design', 'Superpowers', 'Code Review', 'Context7', 'Skill Creator',
      'Code Simplifier', 'Playwright', 'GitHub', 'Vercel', 'Claude MD Management',
    ])
    const superpowers = cards.filter({ has: page.getByRole('heading', { name: 'Superpowers', exact: true }) })
    const slidev = cards.filter({ has: page.getByRole('heading', { name: 'Slidev', exact: true }) })
    const review = superpowers.getByRole('button', { name: 'Ver detalhes' })
    const before = await Promise.all([superpowers.boundingBox(), slidev.boundingBox(), review.boundingBox()])
    const inspection = Promise.withResolvers<undefined>()
    const finished = Promise.withResolvers<undefined>()
    let intercepted = false
    const endpoint = '**/api/verboo/inspectPlugin'
    await page.route(endpoint, async (route) => {
      intercepted = true
      try {
        await inspection.promise
        await route.abort()
      } finally { finished.resolve(undefined) }
    })
    try {
      await review.click()
      await expect.poll(() => review.getAttribute('aria-busy')).toBe('true')
      expect(await slidev.getByRole('button', { name: 'Ver detalhes' }).getAttribute('aria-busy')).toBeNull()
      expect(await Promise.all([superpowers.boundingBox(), slidev.boundingBox(), review.boundingBox()])).toEqual(before)
    } finally {
      inspection.resolve(undefined)
      if (intercepted) await finished.promise
      await page.unroute(endpoint)
      await plugins.getByRole('button', { name: 'Contas e MCP' }).click()
    }
  })

  it.skipIf(!LIVE_PLUGIN_SOURCES)('installs, invokes and manages three different plugins from the folder, slash and npm flows', async () => {
    const project = join(directory, 'plugins-project')
    await mkdir(project)
    const authorFolder = fileURLToPath(new URL('./fixtures/verboo-plugins/nota-de-release-clara/', import.meta.url))
    await page.evaluate((folders) => {
      const fixture = globalThis as typeof globalThis & { __DSH_DIRECTORY_PICKER__?: { pick(): Promise<string | null> } }
      fixture.__DSH_DIRECTORY_PICKER__ = { pick: async () => folders.shift() ?? null }
    }, [project, authorFolder])
    const plugins = page.locator('[data-verboo-connections-section="plugins"]')
    const installDialog = page.getByRole('dialog', { name: 'Instalar plugin' })
    const input = page.locator('[data-composer-input]').first()
    const type = async (line: string) => {
      await input.fill(line)
      await input.press('Enter')
    }
    const openPlugins = async () => {
      await page.getByRole('button', { name: 'Conexões', exact: true }).click()
      if (!await plugins.isVisible()) await pageRegion().getByRole('button', { name: 'Plugins', exact: true }).click()
      await plugins.waitFor()
    }
    const openChat = async () => {
      await page.getByRole('button', { name: 'Área de trabalho', exact: true }).click()
      await input.waitFor()
    }
    const installedCard = (name: string) => plugins.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
    const install = async (skill: string, name: string, target: 'Projeto' | 'Perfil') => {
      await installDialog.getByText('/' + skill, { exact: true }).waitFor({ timeout: 50000 })
      await installDialog.getByRole('radio', { name: target, exact: true }).check()
      await installDialog.getByRole('button', { name: 'Instalar plugin' }).click()
      await installedCard(name).waitFor()
      await installedCard(name).getByText(target === 'Projeto' ? 'Projeto · plugins-project' : 'Perfil', { exact: true }).waitFor()
    }
    const invoke = async (name: string, expected: string | undefined) => {
      await openChat()
      const before = pluginModel.checks.length
      const turn = scaffold.whenTurnSettled()
      void turn.catch(() => {})
      await type(`/${name} validar plugin`)
      await turn
      await page.getByText(expected === undefined ? `Skill indisponível (${name}).` : `Skill aplicada (${name}).`, { exact: true }).waitFor()
      expect(pluginModel.checks).toHaveLength(before + 1)
      const call = pluginModel.checks.at(-1)
      expect(call?.name).toBe(name)
      if (expected === undefined) expect(call).not.toHaveProperty('body')
      else expect(call?.body).toContain(expected)
    }
    try {
      await page.getByRole('button', { name: 'Adicionar projeto', exact: true }).click()
      await input.waitFor()
      await openPlugins()
      await plugins.getByRole('button', { name: 'Importar plugin' }).click()
      await plugins.getByRole('button', { name: 'Pasta local' }).click()
      // A prior scenario may have left another project in the same fixture.
      await installDialog.getByText('/' + AUTHOR_SKILL, { exact: true }).waitFor()
      await installDialog.getByRole('radio', { name: 'Projeto' }).check()
      await installDialog.getByRole('combobox', { name: 'Projeto' }).selectOption({ label: 'plugins-project' })
      await install(AUTHOR_SKILL, AUTHOR_SKILL, 'Projeto')
      await invoke(AUTHOR_SKILL, 'Mudança confirmada')

      await type(`/plugin install ${GITHUB_PLUGIN}`)
      await expect.poll(() => plugins.getByRole('textbox', { name: 'Link do GitHub' }).inputValue()).toBe(GITHUB_PLUGIN)
      await plugins.getByRole('button', { name: 'Ver detalhes', exact: true }).first().click()
      await install(GITHUB_SKILL, 'composition-patterns', 'Perfil')
      await invoke(GITHUB_SKILL, 'compound components')

      await openPlugins()
      await plugins.getByRole('button', { name: 'Importar plugin' }).click()
      await plugins.getByRole('button', { name: 'Pacote npm' }).click()
      await plugins.getByRole('textbox', { name: 'Pacote npm' }).fill(NPM_PLUGIN)
      await plugins.getByRole('button', { name: 'Ver detalhes', exact: true }).first().click()
      await install(NPM_SKILL, '@tanstack/react-router', 'Perfil')
      await installedCard('@tanstack/react-router').getByText('npm:@tanstack/react-router · 1.170.46', { exact: true }).waitFor()
      await invoke(NPM_SKILL, 'RouterProvider')

      await page.reload({ waitUntil: 'load' })
      await openPlugins()
      await plugins.getByRole('button', { name: 'Instalados' }).click()
      for (const title of [AUTHOR_SKILL, 'composition-patterns', '@tanstack/react-router']) {
        const card = installedCard(title)
        await card.getByRole('button', { name: 'Remover plugin' }).click()
        await page.getByRole('dialog', { name: 'Remover plugin' }).getByRole('button', { name: 'Remover plugin' }).click()
        await card.waitFor({ state: 'hidden' })
      }
      await invoke(AUTHOR_SKILL, undefined)
    } finally {
      await page.keyboard.press('Escape')
      await page.evaluate(() => {
        const fixture = globalThis as typeof globalThis & { __DSH_DIRECTORY_PICKER__?: unknown }
        delete fixture.__DSH_DIRECTORY_PICKER__
      })
      await page.getByRole('button', { name: 'Conexões', exact: true }).click()
      if (await plugins.isVisible()) await plugins.getByRole('button', { name: 'Contas e MCP' }).click()
    }
  }, 160000)

  it('separates owned accounts, an empty MCP section and a grouped catalog', async () => {
    const accounts = pageRegion().locator('section').filter({ hasText: 'Contas conectadas' }).first()
    await expect.poll(() => accounts.getByText('Work').count()).toBeGreaterThan(0)
    expect(await accounts.getByText('Personal').count()).toBeGreaterThan(0)
    // An unavailable provider read is still a distinct, actionable state.
    expect(await mcpSection().getByText(/Nenhum servidor MCP/).count()).toBe(1)
    const categories = pageRegion().getByRole('group', { name: 'Filtrar por categoria' })
    expect(await categories.getByRole('button').count()).toBeGreaterThan(5)
    // Nothing is listed until a category is chosen.
    expect(await catalogSection().getByText('Escolha uma categoria para ver os serviços.').count()).toBe(1)
    expect(await catalogSection().getByRole('heading', { name: 'GitHub' }).count()).toBe(0)
    await page.screenshot({ path: join(ARTIFACTS, 'connections-overview.png'), animations: 'disabled' })
  })

  it('reveals one category at a time and searches across all of them', async () => {
    await pageRegion().getByRole('group', { name: 'Filtrar por categoria' })
      .getByRole('button', { name: /Desenvolvimento/ }).click()
    await expect.poll(() => catalogSection().getByRole('heading', { name: 'GitHub' }).count()).toBe(1)
    expect(await catalogSection().getByRole('heading', { name: 'Stripe' }).count()).toBe(0)
    await page.screenshot({ path: join(ARTIFACTS, 'connections-category.png'), animations: 'disabled' })

    // The category list returns on demand, revealing nothing again.
    await pageRegion().getByRole('button', { name: /Todas as categorias/ }).click()
    await expect.poll(() => catalogSection().getByRole('heading', { name: 'GitHub' }).count()).toBe(0)

    await pageRegion().getByRole('group', { name: 'Filtrar por categoria' })
      .getByRole('button', { name: /Finanças/ }).click()
    await expect.poll(() => catalogSection().getByRole('heading', { name: 'Stripe' }).count()).toBe(1)

    // A search looks across every category without picking one.
    await pageRegion().getByRole('button', { name: /Todas as categorias/ }).click()
    await pageRegion().getByLabel('Buscar um serviço').fill('git')
    await expect.poll(() => catalogSection().getByRole('heading', { name: 'GitHub' }).count()).toBe(1)
    expect(await catalogSection().getByRole('heading', { name: 'Stripe' }).count()).toBe(0)
    expect(await pageRegion().getByRole('heading', { name: 'Contas conectadas', exact: true }).isVisible()).toBe(false)
    await pageRegion().getByLabel('Buscar um serviço').fill('')
    await expect.poll(() => catalogSection().getByRole('heading', { name: 'GitHub' }).count()).toBe(0)
    expect(await pageRegion().getByRole('heading', { name: 'Contas conectadas', exact: true }).isVisible()).toBe(true)
  })

  it('shows the catalog brand mark beside the service and on its account', async () => {
    await pageRegion().getByRole('group', { name: 'Filtrar por categoria' })
      .getByRole('button', { name: /Produtividade/ }).click()
    await pageRegion().getByLabel('Buscar um serviço').fill('drive')
    const card = catalogSection().locator('article').filter({ hasText: 'Google Drive' }).first()
    await expect.poll(() => card.count()).toBe(1)
    // The mark the catalog carried is loaded, not merely referenced.
    const mark = card.locator('img')
    expect(await mark.count()).toBe(1)
    expect(await mark.getAttribute('src')).toContain('/catalog-mark.png')
    await expect.poll(() => mark.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)).toBe(true)
    // The adjacent name labels it, so the mark stays out of the accessibility tree.
    expect(await mark.getAttribute('alt')).toBe('')
    expect(await mark.getAttribute('aria-hidden')).toBe('true')
    await pageRegion().getByRole('searchbox', { name: 'Buscar um serviço' }).clear()
  })

  it('creates a server, then edits it with its key shown and its value blank', async () => {
    await pageRegion().getByRole('button', { name: /Adicionar servidor MCP/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    await expect.poll(() => dialog.getByRole('button', { name: 'Salvar' }).isDisabled()).toBe(true)
    await dialog.getByLabel('Nome do servidor').fill('docs')
    await dialog.getByLabel('URL do endpoint').fill('https://mcp.example.com/mcp')
    await dialog.getByRole('textbox', { name: 'Cabeçalho', exact: true }).fill('Authorization')
    await dialog.getByRole('textbox', { name: 'Valor', exact: true }).fill('top-secret')
    await expect.poll(() => dialog.getByRole('button', { name: 'Salvar' }).isEnabled()).toBe(true)
    await dialog.getByRole('button', { name: 'Salvar' }).click()
    await expect.poll(() => mcpSection().getByText('docs').count()).toBeGreaterThan(0)

    // The secret never comes back: the edit form shows the key only.
    const card = mcpSection().locator('article').filter({ hasText: 'docs' }).first()
    await card.getByRole('button', { name: 'Editar' }).click()
    await expect.poll(() => dialog.getByRole('textbox', { name: 'Cabeçalho', exact: true }).count()).toBe(1)
    expect(await dialog.getByRole('textbox', { name: 'Cabeçalho', exact: true }).inputValue()).toBe('Authorization')
    expect(await dialog.locator('input[type="password"]').count()).toBeGreaterThan(0)
    expect(await dialog.locator('input[value="top-secret"]').count()).toBe(0)
    await page.screenshot({ path: join(ARTIFACTS, 'connections-editor.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
  })

  it('tests a saved server and reports the failing stage', async () => {
    const card = mcpSection().locator('article').filter({ hasText: 'docs' }).first()
    await card.getByRole('button', { name: 'Testar' }).click()
    await expect.poll(async () => (await card.textContent()) ?? '', { timeout: 30000 })
      .toMatch(/Não foi possível conectar|Conectou, mas/)
  })

  it('toggles and removes a server with confirmation', async () => {
    await call('verbooMcp/save', {
      input: {
        name: 'toggle-demo', transport: 'streamable-http', url: 'https://mcp.example.com/toggle',
        headers: {}, command: '', args: [], env: {}, enabled: false,
      },
    })
    await pageRegion().getByRole('button', { name: 'Atualizar' }).first().click()
    await expect.poll(() => mcpSection().getByText('toggle-demo').count()).toBeGreaterThan(0)
    const card = mcpSection().locator('article').filter({ hasText: 'toggle-demo' }).first()
    const pill = card.locator('span[data-tone]').first()
    const toggle = card.getByRole('button', { name: /^(Ativar|Desativar) toggle-demo$/ })
    await toggle.click()
    await page.waitForTimeout(2500)
    await expect.poll(async () => (await toggle.textContent()) ?? '').toBe('Desativar')
    await toggle.click()
    await expect.poll(async () => (await toggle.textContent()) ?? '').toBe('Ativar')
    await expect.poll(async () => (await pill.textContent()) ?? '').toBe('Desativado')

    await card.getByRole('button', { name: 'Remover' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
    await expect.poll(() => mcpSection().getByText('toggle-demo').count()).toBeGreaterThan(0)
    await card.getByRole('button', { name: 'Remover' }).click()
    await dialog.getByRole('button', { name: 'Remover servidor' }).click()
    await expect.poll(() => mcpSection().getByText('toggle-demo').count()).toBe(0)
  })

  it('keeps a failed catalog read actionable and stays within a narrow viewport', async () => {
    const unavailable = /indisponíveis/i
    const catalogFailure = pageRegion().getByRole('alert').filter({ hasText: unavailable })
    platform.state.connectionsDown = true
    await pageRegion().getByRole('button', { name: 'Atualizar' }).first().click()
    await catalogFailure.waitFor({ state: 'visible' })
    platform.state.connectionsDown = false
    await catalogFailure.getByRole('button', { name: 'Tentar novamente', exact: true }).click()
    await catalogFailure.waitFor({ state: 'hidden' })

    await pageRegion().getByRole('button', { name: 'Atualizar' }).first().click()
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
        await expect.poll(() => pageRegion().evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
        await pageRegion().evaluate((element) => { element.scrollTop = 0 })
        await page.screenshot({ path: join(ARTIFACTS, `connections-${theme}-${width}.png`), animations: 'disabled' })
        await catalogSection().scrollIntoViewIfNeeded()
        await page.screenshot({ path: join(ARTIFACTS, `catalog-${theme}-${width}.png`), animations: 'disabled' })
      }
    }
  })

  it('drives the same state through the Host Remote surface the tools use', async () => {
    await call('verbooMcp/save', {
      input: {
        name: 'remote', transport: 'streamable-http', url: 'https://mcp.example.com/remote',
        headers: {}, command: '', args: [], env: {}, enabled: false,
      },
    })
    await pageRegion().getByRole('button', { name: 'Atualizar' }).first().click()
    await expect.poll(() => mcpSection().getByText('remote').count()).toBeGreaterThan(0)
    await call('verbooMcp/removeServer', { name: 'remote' })
    await pageRegion().getByRole('button', { name: 'Atualizar' }).first().click()
    await expect.poll(() => mcpSection().getByText('remote').count()).toBe(0)
  })
})
