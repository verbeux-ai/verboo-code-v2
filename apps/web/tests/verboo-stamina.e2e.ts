/** Built Verboo composition with a borrowed recorded Session and a loopback-only product API. */
import { createServer, type ServerResponse } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession,
  selectedSessionFixture, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { expandVerbooNavigation } from './support.ts'

const ACCOUNT_A = '00000000-0000-4000-8000-000000000002'
const ACCOUNT_B = '00000000-0000-4000-8000-000000000003'
const PLAN = '00000000-0000-4000-8000-000000000001'
const OTHER_PLAN = '00000000-0000-4000-8000-000000000004'
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const EXPECTED = join(ROOT, 'apps/web/tests/expected/verboo-stamina')
const MODE = webSnapshotMode()
const DEBUG = process.env.VERBOO_STAMINA_DEBUG_QA === '1'
const ARTIFACTS = process.env.STAMINA_QA_DIR ?? join(tmpdir(), 'verboo-stamina-v2-qa')

async function platformFixture() {
  const state = {
    enrolled: true, down: false, holdNext: false, reads: 0, includeOther: false, omitSelected: false,
    level: undefined as number | undefined, held: undefined as (() => void) | undefined,
    speed: 92.5, requests: 3, subscriptions: [] as unknown[],
  }
  const respond = (res: ServerResponse, status: number, body: unknown) => {
    if (res.destroyed) return
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
  const server = createServer((req, res) => {
    const account = req.headers.authorization?.replace('Bearer stamina-fixture:', '')
    if (account !== ACCOUNT_A && account !== ACCOUNT_B) {
      respond(res, 401, { error: 'unauthorized' })
      return
    }
    if (req.url === '/api/me/stamina') {
      state.reads++
      const row = {
        groupId: PLAN, groupName: 'Unlimited', remainingPercent: state.level ?? (account === ACCOUNT_A ? 50 : 100),
        nextOutputTps: state.level === 0 ? 5 : state.level === 100 ? 200 : account === ACCOUNT_A ? 67 : 200,
        recovering: false, fullAt: null,
        accountingPending: false, asOf: new Date().toISOString(),
      }
      const readings = state.enrolled ? [
        ...state.omitSelected ? [] : [row],
        ...state.includeOther ? [{ ...row, groupId: OTHER_PLAN, groupName: 'Testes', remainingPercent: 7.75 }] : [],
      ] : []
      const reply = () => { respond(res, state.down ? 503 : 200, state.down ? { error: 'unavailable' } : { data: readings }) }
      if (state.holdNext) {
        state.holdNext = false
        state.held = reply
      } else reply()
      return
    }
    if (req.url === '/api/me/subscriptions') {
      respond(res, 200, { data: [
        { id: PLAN, groupId: PLAN, group: { name: 'Unlimited', slug: 'unlimited' }, status: 'active', cancelAtPeriodEnd: false, management: { changePlan: false }, billing: null },
        { id: OTHER_PLAN, groupId: OTHER_PLAN, group: { name: 'Testes', slug: 'testes' }, status: 'active', cancelAtPeriodEnd: false, management: { changePlan: false }, billing: null },
      ] })
      return
    }
    if (req.url?.startsWith('/api/marketplace')) {
      respond(res, 200, { data: [] })
      return
    }
    if (req.url === '/api/me/connections?catalog=all') {
      respond(res, 200, { data: { available: false, toolkits: [], accounts: [] } })
      return
    }
    if (req.url === '/api/me/usage/live-ticket' && req.method === 'POST') {
      respond(res, 200, { data: { ticket: 'live-fixture' } })
      return
    }
    if (req.url === '/api/me/usage-windows') {
      respond(res, 200, { data: [] })
      return
    }
    respond(res, 404, { error: 'not_found' })
  })
  const live = new WebSocketServer({ server, path: '/ws/me/usage' })
  live.on('connection', (socket) => {
    const send = () => {
      socket.send(JSON.stringify({ type: 'snapshot', generatedAt: new Date().toISOString(), generationRateContract: 2, points: [],
        generationTokensPerSecond: state.speed, generationRateQuality: 'measured', activeConcurrent: state.requests, concurrent: 1 }))
    }
    let timer: ReturnType<typeof setInterval> | undefined
    socket.once('message', (data: Buffer) => {
      state.subscriptions.push(JSON.parse(data.toString('utf8')))
      send()
      timer = setInterval(send, 200)
    })
    socket.on('close', () => { clearInterval(timer) })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Loopback API did not start')
  return {
    state, liveReaders: () => live.clients.size, origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      state.held?.()
      for (const socket of live.clients) socket.terminate()
      live.close()
      server.close((error) => { if (error) reject(error); else resolve() })
      server.closeAllConnections()
    }),
  }
}

/** Share drawn by a ball's ring; NaN while the ball itself is absent. */
async function ringShare(ball: Locator): Promise<number> {
  if (await ball.count() === 0) return NaN
  return ball.evaluate(node => Number(node.querySelector('[data-usage-arc]')?.getAttribute('data-usage-arc') ?? 0) / 100)
}

async function waterShare(liquid: Locator): Promise<number> {
  return liquid.evaluate((node) => {
    const water = node.querySelector('[data-stamina-water]')
    const height = node.getBoundingClientRect().height
    return water === null || height === 0 ? NaN : water.getBoundingClientRect().height / height
  })
}

function contrastRatio(foreground: string, background: string): number {
  // color-mix() computes to color(srgb …) with channels from 0 to 1, and may leave the color translucent.
  const read = (color: string) => {
    const [red, green, blue, alpha = 1] = color.match(/[\d.]+/g)?.map(Number) ?? []
    if (red === undefined || green === undefined || blue === undefined) throw new Error(`Unexpected computed color: ${color}`)
    const scale = color.startsWith('color(srgb') ? 1 : 255
    return { channels: [red / scale, green / scale, blue / scale], alpha }
  }
  const surface = read(background).channels
  const luminance = (color: string) => {
    const { channels, alpha } = read(color)
    const linear = channels.map((channel, index) => {
      const value = channel * alpha + surface[index]! * (1 - alpha)
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
  }
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a)
  return (values[0]! + 0.05) / (values[1]! + 0.05)
}

describe.skipIf(MODE === 'record')('Verboo stamina in the built application', () => {
  let platform: Awaited<ReturnType<typeof platformFixture>>
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let directory: string
  let failures = 0
  async function navigate(name: RegExp, accountMenu = false) {
    await page.setViewportSize({ width: 1280, height: 960 })
    if (accountMenu) {
      await page.getByRole('button', { name: /^(Verboo account|Conta Verboo)$/ }).click()
      await page.getByRole('menuitem', { name }).click()
    } else {
      await page.getByRole('button', { name }).click()
    }
  }
  async function showContent(width: number) {
    await page.setViewportSize({ width, height: 960 })
    if (width >= 700) return
    const close = page.getByRole('button', { name: /^(Collapse sidebar|Recolher barra lateral)$/ }).first()
    if (await close.isVisible()) await close.click()
  }
  async function openConversation(id = 'stamina-history') {
    await navigate(/^(Workspace|Área de trabalho)$/)
    await expandVerbooNavigation(page)
    const row = page.locator(`[data-verboo-session="${id}"]`)
    await row.getByRole('button').first().click()
    await page.locator('[data-composer-input]').first().waitFor({ state: 'visible' })
  }
  async function chooseModel(name: string) {
    await page.getByRole('button', { name: /^Select model/ }).click()
    const picker = page.locator('[data-model-quick-controls]')
    await picker.getByRole('switch', { name: 'Enable agent teamwork' }).waitFor()
    await picker.locator('[data-model-menu-current]').click()
    const modelList = page.getByRole('menu', { name: 'Model', exact: true })
    await modelList.getByRole('menuitemradio', { name, exact: true }).waitFor()
    expect(await modelList.getByText('Verboo Code', { exact: true }).count()).toBe(0)
    await modelList.getByRole('menuitemradio', { name, exact: true }).click()
    await expect.poll(() => picker.locator('[data-model-menu-current]').textContent()).toContain(name)
    await page.keyboard.press('Escape')
    await picker.waitFor({ state: 'hidden' })
  }
  beforeAll(async () => {
    platform = await platformFixture()
    directory = await mkdtemp(join(tmpdir(), 'verboo-stamina-browser-'))
    await mkdir(ARTIFACTS, { recursive: true })
    if (MODE === 'refresh') await mkdir(EXPECTED, { recursive: true })
    const overlay = join(directory, 'stamina.patch.yml')
    await writeFile(overlay, `- id: verboo-account
  disabled: true
- id: verboo-product
  config:
    apiOrigin: ${JSON.stringify(platform.origin)}
    routerBaseURL: ${JSON.stringify(platform.origin + '/router/v1')}
    allowLoopbackHttp: true
- id: agent-default-model
  config:
    provider: deepseek-account
    model: unlimited/deepseek-v4-flash
- insert:
    - id: stamina-fixture-account
      name: ${JSON.stringify(fileURLToPath(new URL('./fixtures/verboo-stamina/account.mjs', import.meta.url)))}
      config:
        accountId: ${ACCOUNT_A}
        apiOrigin: ${JSON.stringify(platform.origin)}
`)
    scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(ROOT, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      replayFixture: join(ROOT, 'apps/web/tests/fixtures/model-badge/session.v4.jsonl'),
      replayProvidersOnly: true,
      replayProviders: [{
        id: 'deepseek-account', name: 'Verboo Code fixture', models: [
          { id: 'unlimited/deepseek-v4-flash', name: 'Fixture model', contextWindow: 128000 },
          { id: 'testes/deepseek-v4-flash', name: 'Testes model', contextWindow: 128000 },
          { id: 'retired/deepseek-v4-flash', name: 'Retired model', contextWindow: 128000 },
        ],
      }, {
        id: 'deepseek-official', name: 'Recorded fixture provider',
        models: [{ id: 'deepseek-v4-flash', name: 'Recorded fixture model', contextWindow: 128000 }],
      }],
      extraOverlayPath: [join(ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml'), overlay],
    })
    const session = await selectedSessionFixture(join(ROOT, 'snapshots/web/turn-tail-actions/session.v4.jsonl'))
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const recording = await readFile(session, 'utf8')
    for (const id of ['stamina-history', 'switch-history']) {
      await workspace.attachSession(await seedSession(scaffold, recording, id))
    }
    browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
    page = await browser.newPage({ viewport: { width: 1280, height: 960 }, locale: 'en-US', deviceScaleFactor: 2 })
    page.setDefaultTimeout(10000)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
    if (DEBUG) {
      await page.getByRole('button', { name: /^(Preferences|Preferências)$/ }).click()
      await page.getByRole('checkbox', { name: 'Stamina (debug)' }).click()
      await page.waitForFunction(() => {
        const input = document.querySelector<HTMLInputElement>('input[type=checkbox]')
        return input?.checked && !input.disabled
      })
    }
  }, 120000)
  it('shows the centered infinity only when opening a conversation takes two seconds', async () => {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 960 }, locale: 'en-US', reducedMotion: 'reduce' })
    desktop.setDefaultTimeout(8000)
    const fastHistory = Promise.withResolvers<undefined>()
    const slowHistory = Promise.withResolvers<undefined>()
    const pending = new Map([['stamina-history', fastHistory], ['switch-history', slowHistory]])
    const opening = new Set<string>()
    try {
      // Use the page socket fallback so Playwright can hold the history streams.
      await desktop.addInitScript(() => {
        Object.defineProperty(window, 'Worker', { value: undefined })
      })
      await desktop.routeWebSocket('**/api/remote.mux', (socket) => {
        const host = socket.connectToServer()
        socket.onMessage((message) => {
          const frame = JSON.parse(String(message)) as {
            type: string
            endpoint?: string
            payload: { args: { request: { address: { sessionId?: string } } } }
          }
          const id = frame.type === 'open' && frame.endpoint === 'session/follow'
            ? frame.payload.args.request.address.sessionId ?? '' : ''
          const gate = pending.get(id)
          if (gate === undefined) host.send(message)
          else {
            opening.add(id)
            void gate.promise.then(() => { host.send(message) })
          }
        })
      })
      await desktop.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await desktop.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
      const open = desktop.getByRole('button', { name: 'Open navigation' })
      if (await open.isVisible()) await open.click()
      const loading = desktop.locator('[data-verboo-pane-loading]')
      await desktop.locator('[data-verboo-session="stamina-history"]').getByRole('button').first().click()
      await expect.poll(() => opening.has('stamina-history')).toBe(true)
      await loading.waitFor({ state: 'attached' })
      expect(await loading.isVisible()).toBe(false)
      fastHistory.resolve(undefined)
      await loading.waitFor({ state: 'detached' })

      await desktop.locator('[data-verboo-session="switch-history"]').getByRole('button').first().click()
      await expect.poll(() => opening.has('switch-history')).toBe(true)
      await loading.waitFor({ state: 'attached' })
      expect(await loading.isVisible()).toBe(false)
      await expect.poll(() => loading.evaluate(node => getComputedStyle(node).animationDelay)).toBe('2s')
      await loading.waitFor({ state: 'visible' })
      expect(await loading.innerText()).toBe('∞')
      expect(await desktop.locator('[data-composer-dock] [data-verboo-execution]').count()).toBe(0)
      expect(await desktop.locator('[data-chat-history-loading]:visible').count()).toBe(0)
      const centered = await loading.evaluate((node) => {
        const pane = node.closest('[data-pane-id]')
        const symbol = node.firstElementChild
        if (pane === null || symbol === null) return false
        const area = pane.getBoundingClientRect()
        const mark = symbol.getBoundingClientRect()
        return Math.abs(mark.x + mark.width / 2 - area.x - area.width / 2) < 1
          && Math.abs(mark.y + mark.height / 2 - area.y - area.height / 2) < 9
      })
      expect(centered).toBe(true)
      slowHistory.resolve(undefined)
      await loading.waitFor({ state: 'detached' })
    } finally {
      fastHistory.resolve(undefined)
      slowHistory.resolve(undefined)
      await desktop.close()
    }
  })

  it('previews recent conversations on desktop and commits only after Control is released', async () => {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 960 }, locale: 'en-US' })
    desktop.setDefaultTimeout(12000)
    try {
      // Tauri exposes its own bridge and does not set the old Electron platform marker.
      await desktop.addInitScript(() => {
        Object.defineProperty(window, '__VERBOO_DESKTOP__', {
          value: { framework: 'tauri', protocolVersion: 1, deviceInfo: async () => undefined },
        })
      })
      await desktop.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await desktop.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
      await expandVerbooNavigation(desktop)
      const start = desktop.locator('[data-verboo-session="stamina-history"]')
      const target = desktop.locator('[data-verboo-session="switch-history"]')
      const afterPaneSave = () => desktop.waitForResponse(response => new URL(response.url()).pathname === '/api/settings/mutate')
      const initialSave = afterPaneSave()
      await start.getByRole('button').first().click()
      expect((await initialSave).ok()).toBe(true)
      await expect.poll(() => start.getAttribute('data-active')).toBe('true')
      await desktop.locator('[data-model-selection-trigger]').waitFor()
      let catalogReads = 0
      desktop.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/session/modelCatalog') catalogReads++
      })
      const editor = desktop.locator('[data-composer-input]').first()
      await editor.focus()
      const overlay = desktop.getByRole('region', { name: /^(Switch conversation|Alternar conversa)$/ })
      await desktop.keyboard.down('Control')
      await desktop.keyboard.press('Tab')
      await overlay.waitFor()
      expect(await start.getAttribute('data-active')).toBe('true')
      const switched = afterPaneSave()
      const settingsObserved = desktop.waitForResponse(response => new URL(response.url()).pathname === '/api/settings/describe')
      await desktop.keyboard.up('Control')
      expect((await switched).ok()).toBe(true)
      await settingsObserved
      await overlay.waitFor({ state: 'hidden' })
      await expect.poll(() => target.getAttribute('data-active')).toBe('true')
      expect(catalogReads).toBe(0)
      await desktop.keyboard.down('Control')
      await desktop.keyboard.press('Shift+Tab')
      await overlay.waitFor()
      await desktop.keyboard.press('Escape')
      await desktop.keyboard.up('Control')
      expect(await overlay.count()).toBe(0)
      expect(await target.getAttribute('data-active')).toBe('true')
    } catch (error) {
      await writeFile(join(ARTIFACTS, 'switcher-failure.aria.txt'), await desktop.locator('body').ariaSnapshot())
      throw error
    } finally {
      await desktop.close()
    }
  }, 90000)

  it('keeps the desktop split commands above a compact, pane-local conversation chooser', async () => {
    const desktop = await browser.newPage({ viewport: { width: 1366, height: 900 }, locale: 'en-US', deviceScaleFactor: 2 })
    desktop.setDefaultTimeout(10000)
    try {
      await desktop.addInitScript(() => {
        Object.defineProperty(window, '__VERBOO_DESKTOP__', {
          value: { framework: 'tauri', protocolVersion: 1, titlebar: 'overlay', deviceInfo: async () => undefined },
        })
      })
      await desktop.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await desktop.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
      await expandVerbooNavigation(desktop)
      const start = desktop.locator('[data-verboo-session="stamina-history"]')
      await start.getByRole('button').first().click()
      const bar = desktop.locator('[data-verboo-window-bar]')
      const toolbar = desktop.locator('[data-verboo-window-conversation]')
      const panes = desktop.locator('[data-pane-id]')
      const frame = desktop.locator('[data-shell-header]').locator('..')
      const selector = toolbar.locator('[data-conversation-selector]')
      const newConversation = bar.getByRole('button', { name: 'New conversation', exact: true })
      const toolbarSeparator = () => bar.evaluate(element => getComputedStyle(element, '::before').content)
      const topCorners = (selector: string) => frame.locator(selector).evaluate((element) => {
        const { borderStartStartRadius, borderStartEndRadius } = getComputedStyle(element)
        return [borderStartStartRadius, borderStartEndRadius]
      })
      await desktop.setViewportSize({ width: 980, height: 900 })
      await expect.poll(() => frame.getAttribute('data-sidebar-collapsed')).toBe('true')
      await frame.evaluate((element) => {
        element.style.zoom = '1.2'
        document.documentElement.style.setProperty('--verboo-window-zoom', '1.2')
      })
      await expect.poll(async () => {
        const [button, title] = await Promise.all([newConversation.boundingBox(), selector.boundingBox()])
        return button === null || title === null ? -Infinity : title.x - button.x - button.width
      }).toBeGreaterThanOrEqual(8)
      await newConversation.click({ trial: true })
      await selector.click({ trial: true })
      await frame.evaluate((element) => {
        element.style.removeProperty('zoom')
        document.documentElement.style.removeProperty('--verboo-window-zoom')
      })
      expect(await toolbarSeparator()).toBe('none')
      await desktop.setViewportSize({ width: 720, height: 900 })
      await expect.poll(() => frame.getAttribute('data-sidebar-drawer')).toBe('true')
      expect(await toolbarSeparator()).toBe('none')
      await desktop.setViewportSize({ width: 1366, height: 900 })
      await expect.poll(() => frame.getAttribute('data-sidebar-collapsed')).toBeNull()
      expect(await toolbarSeparator()).toBe('none')

      await selector.click()
      const singleMenu = desktop.getByRole('menu').filter({ has: desktop.locator('[data-conversation-choices]') })
      const singlePanel = desktop.locator('[data-verboo-panes]')
      // The menu clears the panel's rounded corner by the same distance on both sides.
      await expect.poll(async () => {
        const [menu, panel] = await Promise.all([singleMenu.boundingBox(), singlePanel.boundingBox()])
        return menu === null || panel === null ? null : [Math.round(menu.x - panel.x), Math.round(menu.y - panel.y)]
      }).toEqual([14, 14])
      await desktop.screenshot({ path: join(ARTIFACTS, 'pane-chooser-window-toolbar.png'), animations: 'disabled' })
      await desktop.keyboard.press('Escape')
      await singleMenu.waitFor({ state: 'hidden' })
      expect(await topCorners('[data-center-col]')).toEqual(['16px', '16px'])

      const splitRight = toolbar.getByRole('button', { name: 'Split to the right', exact: true })
      const splitDown = toolbar.getByRole('button', { name: 'Split below', exact: true })
      await splitRight.click()
      await expect.poll(() => panes.count()).toBe(2)
      const second = panes.nth(1)
      const target = second.locator('[data-conversation-choice="switch-history"]')
      await target.click()
      const secondSelector = second.locator('[data-conversation-selector]')
      await secondSelector.waitFor()
      expect(await splitRight.count()).toBe(1)
      expect(await splitDown.count()).toBe(1)
      expect(await toolbar.getByRole('button', { name: 'Close pane', exact: true }).count()).toBe(0)
      expect(await second.getByRole('button', { name: 'Close pane', exact: true }).count()).toBe(1)
      expect(await panes.locator('[data-sidebar-right-expand]').count()).toBe(0)
      const openRightbar = toolbar.getByRole('button', { name: 'Open right sidebar', exact: true })
      const closeRightbar = toolbar.getByRole('button', { name: 'Collapse right sidebar', exact: true })
      await openRightbar.click()
      const rightbarPanel = desktop.locator('[data-sidebar-right-panel][data-sidebar-right-open]:visible')
      await rightbarPanel.waitFor()
      expect(await rightbarPanel.getAttribute('data-sidebar-right-panel')).toBe('push')
      await expect.poll(() => desktop.locator('[data-verboo-panes]').evaluate((workspace) => {
        const dock = document.querySelector('[data-rightbar-col]')
        if (dock === null || dock.parentElement?.hasAttribute('data-animating') || dock.getBoundingClientRect().width < 300) return false
        const bounds = workspace.getBoundingClientRect()
        return [...workspace.querySelectorAll('[data-pane-id]')].every((pane) => {
          const { left, right } = pane.getBoundingClientRect()
          return left >= bounds.left - 1 && right <= bounds.right + 1
        })
      })).toBe(true)
      await closeRightbar.waitFor()
      expect(await closeRightbar.getAttribute('aria-expanded')).toBe('true')
      // The docked panel meets the window edge, so it draws the corner in place of the conversation.
      expect(await topCorners('[data-center-col]')).toEqual(['16px', '0px'])
      expect(await topCorners('[data-sidebar-right-panel][data-sidebar-right-open]:visible')).toEqual(['0px', '16px'])
      expect(await desktop.locator('[data-sidebar-right-toggle]:visible').count()).toBe(0)
      const openSidebarChrome = await captureStableAria(desktop, '[data-verboo-window-conversation]', scaffold.workspaceCwd)
      await desktop.screenshot({ path: join(ARTIFACTS, 'split-sidebar-docked.png'), animations: 'disabled' })
      const firstSelector = panes.first().locator('[data-conversation-selector]')
      await firstSelector.focus()
      await openRightbar.waitFor()
      await rightbarPanel.waitFor({ state: 'hidden' })
      await secondSelector.focus()
      await closeRightbar.waitFor()
      await rightbarPanel.waitFor()
      expect(await rightbarPanel.getAttribute('data-sidebar-right-session')).toBe('switch-history')
      await desktop.setViewportSize({ width: 980, height: 900 })
      await expect.poll(() => rightbarPanel.getAttribute('data-sidebar-right-panel')).toBe('fullscreen')
      await desktop.screenshot({ path: join(ARTIFACTS, 'split-sidebar-fullscreen.png'), animations: 'disabled' })
      await closeRightbar.click()
      await rightbarPanel.waitFor({ state: 'hidden' })
      await openRightbar.click()
      await expect.poll(() => rightbarPanel.getAttribute('data-sidebar-right-panel')).toBe('fullscreen')
      await desktop.setViewportSize({ width: 1366, height: 900 })
      await expect.poll(() => rightbarPanel.getAttribute('data-sidebar-right-panel')).toBe('push')
      await closeRightbar.click()
      await rightbarPanel.waitFor({ state: 'hidden' })
      expect(await openRightbar.getAttribute('aria-expanded')).toBe('false')

      await secondSelector.click()
      const chooser = desktop.locator('[data-conversation-choices]:visible')
      const search = chooser.getByRole('textbox', { name: 'Search conversations' })
      await expect.poll(() => search.evaluate(element => document.activeElement === element)).toBe(true)
      expect(await secondSelector.getAttribute('aria-expanded')).toBe('true')
      const choices = await captureStableAria(desktop, '[data-conversation-choices]:visible', scaffold.workspaceCwd)
      await compareOrRefreshGolden(join(EXPECTED, 'pane-chooser.expected.md'), `${openSidebarChrome}\n${choices}`, MODE)
      for (const colorScheme of ['light', 'dark'] as const) {
        await desktop.emulateMedia({ colorScheme })
        const menu = desktop.getByRole('menu').filter({ has: search })
        expect(await menu.evaluate(element => getComputedStyle(element).backgroundColor)).toMatch(/^rgb\(/)
        await desktop.screenshot({ path: join(ARTIFACTS, `pane-chooser-${colorScheme}.png`), animations: 'disabled' })
      }
      await desktop.setViewportSize({ width: 820, height: 700 })
      await expect.poll(() => chooser.evaluate((element) => {
        const menu = element.closest('[role="menu"]')?.getBoundingClientRect()
        return menu !== undefined && menu.left >= 12 && menu.right <= innerWidth - 12 && menu.height <= 300
      })).toBe(true)
      await desktop.setViewportSize({ width: 1366, height: 900 })
      await secondSelector.click()
      await chooser.waitFor({ state: 'hidden' })
      expect(await secondSelector.getAttribute('aria-expanded')).toBe('false')
      await secondSelector.click()
      await search.fill('This title is absent')
      await chooser.getByText('No conversations found.', { exact: true }).waitFor()
      await search.fill('')
      await search.press('ArrowDown')
      await expect.poll(() => chooser.getByRole('menuitem').evaluateAll(items =>
        items.some(item => item === document.activeElement))).toBe(true)
      await chooser.locator('[data-conversation-choice="stamina-history"]').click()
      await chooser.waitFor({ state: 'hidden' })
      await expect.poll(() => panes.first().getAttribute('data-pane-focused')).toBe('true')
      await secondSelector.click()
      await search.press('Escape')
      await chooser.waitFor({ state: 'hidden' })
      expect(await secondSelector.evaluate(element => element === document.activeElement)).toBe(true)
      await splitDown.click()
      await expect.poll(() => panes.count()).toBe(3)
      expect(await panes.last().getAttribute('data-pane-focused')).toBe('true')
      const dividerColors = await desktop.getByRole('separator', { name: 'Resize conversation panes' }).evaluateAll((handles) => {
        const header = document.querySelector('[data-pane-id] [data-conversation-header]')!
        const reference = document.createElement('span')
        reference.style.color = 'var(--dsh-frame-sidebar-divider)'
        header.append(reference)
        const expected = getComputedStyle(reference).color
        reference.remove()
        return {
          expected,
          header: getComputedStyle(header).borderBottomColor,
          dividers: handles.map(handle => getComputedStyle(handle, '::after').backgroundColor),
        }
      })
      expect(dividerColors.dividers).toEqual([dividerColors.expected, dividerColors.expected])
      expect(dividerColors.header).toBe(dividerColors.expected)
      await panes.last().getByRole('button', { name: 'Close pane', exact: true }).click()
      await expect.poll(() => panes.count()).toBe(2)
      await panes.nth(1).locator('header').hover()
      const saved = desktop.waitForResponse(response => new URL(response.url()).pathname === '/api/settings/mutate')
      await panes.nth(1).getByRole('button', { name: 'Close pane', exact: true }).click()
      expect((await saved).ok()).toBe(true)
      await expect.poll(() => panes.count()).toBe(1)
      await toolbar.locator('[data-conversation-selector]').waitFor()
    } finally {
      await desktop.close()
    }
  }, 90000)

  afterEach(async ({ task }) => {
    if (task.result?.state !== 'fail' || !page) return
    const path = join(ARTIFACTS, `failure-${++failures}`)
    await page.screenshot({ path: `${path}.png` })
    await writeFile(`${path}.aria.txt`, await page.locator('body').ariaSnapshot())
  })
  afterAll(async () => {
    const results = await Promise.allSettled([browser?.close(), scaffold?.close(), platform?.close()])
    if (directory) await rm(directory, { recursive: true, force: true })
    const failures = results.filter(result => result.status === 'rejected')
    if (failures.length) throw new AggregateError(failures.map((result): unknown => result.reason), 'Stamina fixture cleanup failed')
  })

  it('keeps stamina off plan, connection and preference pages across themes and viewport sizes', async () => {
    for (const locale of ['en', 'pt']) {
      await navigate(/^(Preferences|Preferências)$/, true)
      await page.getByRole('button', { name: /^(General|Geral)$/ }).click()
      await page.getByLabel(/^(Language|Idioma)$/).selectOption(locale)
      await navigate(/^(My plan|Meu plano)$/, true)
      const region = page.locator('[data-verboo-page="plan"]')
      await region.waitFor()
      expect(await region.textContent()).not.toMatch(/Stamina|tok\/s/)
      expect(await region.locator('[data-usage-meter]').count()).toBe(0)
      await compareOrRefreshGolden(join(EXPECTED, `plan-${locale}.expected.md`), await captureStableAria(page, '[data-verboo-page="plan"]', scaffold.workspaceCwd), MODE)
      const details = region.getByRole('region', { name: 'Unlimited', exact: true })
      const readOnly = locale === 'pt'
        ? 'Esta assinatura não tem ações de cobrança disponíveis para sua conta.'
        : 'This subscription has no billing actions available for your account.'
      await details.getByText(readOnly, { exact: true }).waitFor()
      expect(await details.getByRole('heading', { name: 'Unlimited', level: 2 }).count()).toBe(1)
      const select = details.getByRole('combobox')
      await select.selectOption({ label: 'Testes' })
      const alternate = region.getByRole('region', { name: 'Testes', exact: true })
      await alternate.getByRole('heading', { name: 'Testes', level: 2 }).waitFor()
      expect(await details.count()).toBe(0)
      await alternate.getByRole('combobox').selectOption({ label: 'Unlimited' })
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme })
        for (const width of [1280, 390]) {
          await showContent(width)
          await region.scrollIntoViewIfNeeded()
          const box = await region.boundingBox()
          expect(box).not.toBeNull()
          expect(box!.x).toBeGreaterThanOrEqual(0)
          expect(box!.x + box!.width).toBeLessThanOrEqual(width)
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          await page.screenshot({ path: join(ARTIFACTS, `plan-${locale}-${theme}-${width}.png`), animations: 'disabled' })
        }
      }
      for (const [name, id] of [[/^(Connections|Conexões)$/, 'connections'], [/^(Preferences|Preferências)$/, 'preferences']] as const) {
        await navigate(name, id === 'preferences')
        const content = page.locator(`[data-verboo-page="${id}"]`)
        await content.waitFor()
        expect(await content.locator('[data-usage-meter]').count()).toBe(0)
        expect(await page.getByText('Stamina', { exact: true }).count()).toBe(0)
      }
    }
  })
  it('fills Send with the selected group’s stamina on desktop and compact widths', async () => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await navigate(/^(Preferences|Preferências)$/, true)
    await page.getByRole('button', { name: /^(General|Geral)$/ }).click()
    await page.getByLabel(/^(Language|Idioma)$/).selectOption('en')
    await openConversation()
    await chooseModel('Fixture model')
    const primary = page.locator('[data-composer-primary]')
    const liquid = primary.locator('[data-verboo-stamina-liquid]')
    const ring = primary.locator('[data-stamina-ring]')
    const model = page.locator('[data-model-selection-trigger]').first()
    const editor = page.locator('[data-composer-card]').getByRole('textbox')
    await liquid.waitFor()
    await editor.focus()
    expect(await editor.evaluate(node => getComputedStyle(node).caretColor)).toBe('rgb(173, 52, 254)')
    expect(await page.locator('[data-composer-card]').evaluate((node) => {
      const style = getComputedStyle(node)
      return style.getPropertyValue('--dsw-elevation-stroke-color') === style.getPropertyValue('--dsw-alias-border-l2')
    })).toBe(true)
    expect(await primary.getAttribute('aria-label')).toBe('Send message')
    const description = await primary.getAttribute('aria-describedby')
    expect(await page.locator(`[id="${description}"]`).textContent()).toBe('Stamina (Unlimited) · 50% remaining')
    expect(await primary.isDisabled()).toBe(true)
    expect(await page.locator('[data-composer-card] [data-usage-meter]').count()).toBe(0)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      // The white arrow crosses the water and the empty part, so it must stay readable over both.
      const colors = await liquid.evaluate(node => ({
        arrow: getComputedStyle(node.closest('[data-composer-primary]')!).color,
        empty: getComputedStyle(node).backgroundColor,
        water: getComputedStyle(node.querySelector('[data-stamina-water]')!).backgroundColor,
      }))
      expect(contrastRatio(colors.arrow, colors.empty)).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(colors.arrow, colors.water)).toBeGreaterThanOrEqual(3)
      await page.locator('[data-composer-card]').screenshot({ path: join(ARTIFACTS, `composer-water-${colorScheme}.png`), animations: 'disabled' })
    }
    expect(await primary.textContent()).toBe('')
    expect(await page.locator('[data-verboo-stamina-debug]').count()).toBe(DEBUG ? 1 : 0)
    await compareOrRefreshGolden(join(EXPECTED, 'composer.expected.md'), await captureStableAria(page, '[data-composer-primary]', scaffold.workspaceCwd), MODE)
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 960 })
      if (width === 390) {
        const drawer = page.locator('[data-sidebar-drawer]')
        await drawer.waitFor()
        if (await drawer.getAttribute('data-sidebar-collapsed') !== 'true') {
          await page.getByRole('button', { name: /^(Collapse navigation|Recolher navegação|Collapse sidebar|Recolher barra lateral)$/ }).first().click()
        }
        await page.locator('[data-sidebar-drawer][data-sidebar-collapsed=true]').waitFor()
      }
      await expect.poll(async () => {
        const button = await primary.boundingBox()
        const water = await liquid.boundingBox()
        const outline = await ring.boundingBox()
        const selector = await model.boundingBox()
        return button !== null && water !== null && outline !== null && selector !== null
          && button.width === 32 && button.height === 32
          && outline.width === 32 && outline.height === 32
          && water.width === 26 && water.height === 26
          && selector.x + selector.width <= button.x
          && button.x + button.width <= width && button.y + button.height <= 960
      }).toBe(true)
      // Each round control shares its center with a bottom corner of the card, so the gap follows the curve.
      expect(await page.locator('[data-composer-card]').evaluate((card) => {
        const box = card.getBoundingClientRect()
        const { borderBottomLeftRadius: left, borderBottomRightRadius: right } = getComputedStyle(card)
        const add = card.querySelector('[data-composer-tools] button')!.getBoundingClientRect()
        const send = card.querySelector('[data-composer-primary]')!.getBoundingClientRect()
        return {
          radius: [left, right],
          add: [add.x + add.width / 2 - box.x, box.bottom - add.y - add.height / 2],
          send: [box.right - send.x - send.width / 2, box.bottom - send.y - send.height / 2],
        }
      })).toEqual({ radius: ['24px', '24px'], add: [24, 24], send: [24, 24] })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      expect(await waterShare(liquid)).toBeCloseTo(0.5, 2)
      await editor.fill('Unsent fixture draft')
      expect(await primary.isEnabled()).toBe(true)
      expect(await primary.evaluate((node) => {
        const box = node.getBoundingClientRect()
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })).toBe(true)
      await page.keyboard.press('Tab')
      await primary.focus()
      expect(await primary.evaluate(node => node.matches(':focus-visible'))).toBe(true)
      await page.locator('[data-composer-card]').screenshot({ path: join(ARTIFACTS, `composer-ready-${width}.png`), animations: 'disabled' })
      await editor.fill('')
      await page.locator('[data-composer-card]').screenshot({ path: join(ARTIFACTS, `composer-empty-${width}.png`), animations: 'disabled' })
    }
    await navigate(/^(My plan|Meu plano)$/, true)
  })
  it('shows the percentage inside the rail ball on hover and focus, and opens the account menu inside the panel', async () => {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: 'en-US', deviceScaleFactor: 2, reducedMotion: 'reduce' })
    desktop.setDefaultTimeout(10000)
    try {
      await desktop.addInitScript(() => {
        Object.defineProperty(window, '__VERBOO_DESKTOP__', {
          value: { framework: 'tauri', protocolVersion: 1, titlebar: 'overlay', deviceInfo: async () => undefined },
        })
      })
      await desktop.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await desktop.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
      const ball = desktop.locator('[data-usage-meter="stamina"]')
      const number = ball.locator('[data-usage-value]')
      const account = desktop.getByRole('button', { name: 'Verboo account' })
      await ball.waitFor()
      expect(await ball.count()).toBe(1)
      expect(await desktop.locator('[data-usage-meter="codex"]').count()).toBe(0)
      expect(await desktop.getByRole('link', { name: 'Support' }).count()).toBe(0)
      const shown = () => number.evaluate(node => getComputedStyle(node).opacity)
      for (const colorScheme of ['light', 'dark'] as const) {
        await desktop.emulateMedia({ colorScheme })
        for (const level of [0, 50, 100]) {
          platform.state.level = level
          await expect.poll(() => ringShare(ball), { timeout: 10000 }).toBeCloseTo(level / 100, 2)
          await desktop.mouse.move(640, 300)
          await expect.poll(shown).toBe('0')
          const rest = await ball.evaluate((node) => {
            const arc = node.querySelector('[data-usage-arc]')
            const mark = node.querySelector('[data-verboo-mark]')!
            const style = getComputedStyle(mark)
            return { arc: arc && getComputedStyle(arc).stroke, surface: getComputedStyle(node).backgroundColor,
              mark: style.backgroundColor, artwork: style.maskImage, size: mark.getBoundingClientRect().width }
          })
          // The ring wears the brand color around a neutral mark; the official artwork supplies the outline.
          expect(rest.arc).toBe(level === 0 ? null : 'rgb(173, 52, 254)')
          if (rest.arc) expect(contrastRatio(rest.arc, rest.surface)).toBeGreaterThanOrEqual(3)
          expect(contrastRatio(rest.mark, rest.surface)).toBeGreaterThanOrEqual(3)
          expect(rest.artwork).toContain('verboo-mascot')
          expect(rest.size).toBe(14)
          await desktop.screenshot({ path: join(ARTIFACTS, `rail-rest-${colorScheme}-${level}.png`), animations: 'disabled', clip: { x: 0, y: 480, width: 340, height: 240 } })
          await ball.hover()
          await expect.poll(shown).toBe('1')
          expect(await number.textContent()).toBe(`${level}%`)
          expect(await desktop.getByRole('tooltip').count()).toBe(0)
          const fit = await ball.evaluate((node) => {
            const value = node.querySelector('[data-usage-value]')!
            const range = document.createRange()
            range.selectNodeContents(value)
            const text = range.getBoundingClientRect()
            const circle = node.getBoundingClientRect()
            return { inside: text.left >= circle.left && text.right <= circle.right, color: getComputedStyle(value).color,
              surface: getComputedStyle(node).backgroundColor }
          })
          expect(fit.inside).toBe(true)
          expect(contrastRatio(fit.color, fit.surface)).toBeGreaterThanOrEqual(4.5)
          await expect.poll(() => ball.locator('[data-usage-mark]').evaluate(node => getComputedStyle(node).opacity)).toBe('0')
          const box = (await ball.boundingBox())!
          const avatar = (await account.boundingBox())!
          expect(Math.abs(box.x + box.width / 2 - avatar.x - avatar.width / 2)).toBeLessThanOrEqual(1)
          expect(box.y + box.height).toBeLessThanOrEqual(avatar.y)
          await desktop.screenshot({ path: join(ARTIFACTS, `rail-${colorScheme}-${level}.png`), animations: 'disabled', clip: { x: 0, y: 480, width: 340, height: 240 } })
        }
        const avatar = await account.locator('span').first().evaluate((node) => {
          const style = getComputedStyle(node)
          return { background: style.backgroundColor, color: style.color }
        })
        const [red, green, blue] = avatar.background.match(/\d+/g)!.map(Number)
        expect(Math.max(red!, green!, blue!) - Math.min(red!, green!, blue!)).toBeLessThanOrEqual(12)
        expect(contrastRatio(avatar.color, avatar.background)).toBeGreaterThanOrEqual(4.5)
      }
      await desktop.mouse.move(640, 300)
      await expect.poll(shown).toBe('0')
      await account.focus()
      await desktop.keyboard.press('Shift+Tab')
      expect(await ball.evaluate(node => node.matches(':focus-visible'))).toBe(true)
      await expect.poll(shown).toBe('1')
      expect(await ball.getAttribute('aria-label')).toBe('Stamina (Unlimited) · 100% remaining')
      await account.click()
      const menu = desktop.getByRole('menu')
      const help = desktop.getByRole('menuitem', { name: 'Help', exact: true })
      await help.hover()
      await desktop.getByRole('menuitem', { name: 'Help center', exact: true }).waitFor()
      await desktop.getByRole('menuitem', { name: 'Documentation', exact: true }).waitFor()
      expect(await help.getAttribute('aria-expanded')).toBe('true')
      // Compare each action's leading icon, including both Help actions. The trailing chevron indicates a submenu.
      const icons = await desktop.getByRole('menuitem').evaluateAll(items => items.map((item) => {
        const glyph = item.querySelector('svg')!
        const box = glyph.getBoundingClientRect()
        return `${box.width}x${box.height} ${getComputedStyle(glyph).color}`
      }))
      expect(icons).toHaveLength(7)
      expect(new Set(icons).size).toBe(1)
      await desktop.screenshot({ path: join(ARTIFACTS, 'account-menu.png'), animations: 'disabled' })
      await desktop.keyboard.press('Escape')
      await desktop.getByRole('button', { name: 'Connections', exact: true }).click()
      await account.click()
      const panel = (await desktop.locator('[class*="centerCol"]').boundingBox())!
      await expect.poll(async () => {
        const box = (await menu.boundingBox())!
        return Math.max(Math.abs(box.x - panel.x - 12), Math.abs(panel.y + panel.height - box.y - box.height - 12))
      }).toBeLessThanOrEqual(1)
      await desktop.screenshot({ path: join(ARTIFACTS, 'account-menu-panel.png'), animations: 'disabled' })
      // With the conversation list open, the menu stays over that column instead of crossing into the panel.
      await desktop.keyboard.press('Escape')
      await desktop.locator('[data-verboo-rail] nav button').first().click()
      await desktop.locator('[data-sidebar-toggle]').click()
      await desktop.locator('#verboo-desktop-context').waitFor()
      await account.click()
      await expect.poll(async () => {
        const conversation = (await desktop.locator('[class*="centerCol"]').boundingBox())!
        const box = (await menu.boundingBox())!
        return conversation.x - box.x - box.width
      }).toBeGreaterThanOrEqual(8)
      await desktop.screenshot({ path: join(ARTIFACTS, 'account-menu-list.png'), animations: 'disabled' })
    } finally {
      platform.state.level = undefined
      await desktop.close()
    }
  })
  it('stacks the connected ChatGPT weekly reading above stamina and drops it after a disconnect', async () => {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: 'en-US', deviceScaleFactor: 2, reducedMotion: 'reduce' })
    desktop.setDefaultTimeout(10000)
    let connected = true
    let usage: Record<string, unknown> = {
      usedPercent: 18, windowSeconds: 18_000, resetAfterSeconds: 9_000, unlimited: false, planType: 'team', asOf: new Date().toISOString(),
      additionalLimits: [{ id: 'secondary', usedPercent: 97, windowSeconds: 604_800, resetAfterSeconds: 108_000 }],
    }
    const usageReads: number[] = []
    // The provider and its stored session are the external boundary; the product reads both over its real transport.
    const answer = (endpoint: string, value: () => unknown) => desktop.route(`**/api/${endpoint}`, async (route) => {
      const { rpcId } = route.request().postDataJSON() as { rpcId: string }
      await route.fulfill({ json: { type: 'server-response', rpcId, result: { ok: true, value: value() } } })
    })
    try {
      await desktop.addInitScript(() => {
        Object.defineProperty(window, '__VERBOO_DESKTOP__', {
          value: { framework: 'tauri', protocolVersion: 1, titlebar: 'overlay', deviceInfo: async () => undefined },
        })
      })
      await answer('openaiAccountLogin/status', () => connected ? { signedIn: true, planType: 'team' } : { signedIn: false })
      await answer('llmOpenaiAccount/usage', () => { usageReads.push(Date.now()); return usage })
      await desktop.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await desktop.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
      const codex = desktop.locator('[data-usage-meter="codex"]')
      const stamina = desktop.locator('[data-usage-meter="stamina"]')
      await Promise.all([codex.waitFor(), stamina.waitFor()])
      const above = (await codex.boundingBox())!
      const below = (await stamina.boundingBox())!
      expect(above.x).toBe(below.x)
      expect(above.y + above.height).toBeLessThan(below.y)
      expect([above.width, above.height]).toEqual([below.width, below.height])
      expect(await codex.getAttribute('aria-label')).toBe('ChatGPT team · Weekly limit · 3% remaining')
      const number = codex.locator('[data-usage-value]')
      for (const colorScheme of ['light', 'dark'] as const) {
        await desktop.emulateMedia({ colorScheme })
        await codex.hover()
        await expect.poll(() => number.evaluate(node => getComputedStyle(node).opacity)).toBe('1')
        expect(await number.textContent()).toBe('3%')
        const colors = await codex.evaluate(node => ({
          text: getComputedStyle(node.querySelector('[data-usage-value]')!).color, surface: getComputedStyle(node).backgroundColor,
        }))
        expect(contrastRatio(colors.text, colors.surface)).toBeGreaterThanOrEqual(4.5)
        expect(await desktop.getByRole('tooltip').count()).toBe(0)
        await desktop.mouse.move(640, 300)
        await expect.poll(() => codex.locator('[data-usage-mark]').evaluate(node => getComputedStyle(node).opacity)).toBe('1')
        const marks = await Promise.all([codex, stamina].map(ball => ball.locator('[data-usage-mark]').evaluate(node => getComputedStyle(node).color)))
        expect(marks[0]).toBe(marks[1])
        await desktop.screenshot({ path: join(ARTIFACTS, `rail-codex-rest-${colorScheme}.png`), animations: 'disabled', clip: { x: 0, y: 440, width: 340, height: 280 } })
        await codex.click()
        const detail = desktop.getByRole('dialog', { name: 'ChatGPT team' })
        await detail.getByText('82% remaining').waitFor()
        const center = (await desktop.locator('[class*="centerCol"]').boundingBox())!
        const panel = (await detail.boundingBox())!
        expect(Math.abs(center.y + center.height - panel.y - panel.height - 12)).toBeLessThanOrEqual(1)
        expect(await detail.getByText(/remaining$/).allTextContents()).toEqual(['3% remaining', '82% remaining'])
        await detail.getByText('1 day 6 hr').waitFor()
        await desktop.screenshot({ path: join(ARTIFACTS, `rail-codex-${colorScheme}.png`), animations: 'disabled', clip: { x: 0, y: 440, width: 340, height: 280 } })
        await desktop.keyboard.press('Escape')
        await detail.waitFor({ state: 'detached' })
        // Escape returns the keyboard to the ball, which keeps its number until focus leaves.
        expect(await codex.evaluate(node => node === document.activeElement)).toBe(true)
        await codex.blur()
      }
      // The external limit service keeps its own cadence instead of the stamina one.
      const staminaReads = platform.state.reads
      const settled = usageReads.length
      await expect.poll(() => platform.state.reads, { timeout: 10000 }).toBeGreaterThan(staminaReads + 1)
      expect(usageReads.length).toBe(settled)
      usage = { ...usage, usedPercent: 100 }
      await desktop.reload({ waitUntil: 'load' })
      await expect.poll(() => codex.getAttribute('aria-label'), { timeout: 10000 }).toBe('ChatGPT team · limit reached')
      connected = false
      await desktop.reload({ waitUntil: 'load' })
      await stamina.waitFor()
      expect(await codex.count()).toBe(0)
    } finally {
      await desktop.close()
    }
  })
  it('opens the account speed and parallel requests from the stamina ball, reading them only while open', async () => {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: 'en-US', deviceScaleFactor: 2, reducedMotion: 'reduce' })
    desktop.setDefaultTimeout(10000)
    try {
      await desktop.addInitScript(() => {
        Object.defineProperty(window, '__VERBOO_DESKTOP__', {
          value: { framework: 'tauri', protocolVersion: 1, titlebar: 'overlay', deviceInfo: async () => undefined },
        })
      })
      await desktop.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await desktop.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
      const ball = desktop.locator('[data-usage-meter="stamina"]')
      await ball.waitFor()
      expect(platform.liveReaders()).toBe(0)
      for (const colorScheme of ['light', 'dark'] as const) {
        await desktop.emulateMedia({ colorScheme })
        platform.state.speed = 92.5
        platform.state.requests = 3
        await ball.click()
        const panel = desktop.getByRole('dialog', { name: 'Stamina', exact: true })
        const live = panel.locator('[data-usage-live]')
        await live.getByText('92.5 tok/s', { exact: true }).waitFor()
        await live.getByText('3', { exact: true }).waitFor()
        expect(await panel.locator('[data-usage-window]').textContent()).toBe('Unlimited50% remaining')
        const center = (await desktop.locator('[class*="centerCol"]').boundingBox())!
        const box = (await panel.boundingBox())!
        expect(Math.abs(box.x - center.x - 12)).toBeLessThanOrEqual(1)
        expect(Math.abs(center.y + center.height - box.y - box.height - 12)).toBeLessThanOrEqual(1)
        await desktop.screenshot({ path: join(ARTIFACTS, `rail-activity-${colorScheme}.png`), animations: 'disabled', clip: { x: 0, y: 440, width: 340, height: 280 } })
        platform.state.speed = 0
        platform.state.requests = 0
        await live.getByText('0', { exact: true }).waitFor()
        expect(await live.getByRole('status').textContent()).toMatch(/^Last reading at /)
        await desktop.keyboard.press('Escape')
        await panel.waitFor({ state: 'detached' })
        await expect.poll(() => platform.liveReaders(), { timeout: 10000 }).toBe(0)
      }
      expect(platform.state.subscriptions).toEqual(Array(2).fill({ type: 'subscribe', ticket: 'live-fixture', billingMode: 'subscription' }))
    } finally {
      await desktop.close()
    }
  })
  it('fills Send in a new conversation before its first message', async () => {
    await page.setViewportSize({ width: 1280, height: 960 })
    await openConversation()
    await page.getByRole('button', { name: 'New conversation', exact: true }).first().click()
    await page.getByRole('heading', { name: 'What are we building today?' }).waitFor()
    const liquid = page.locator('[data-composer-primary] [data-verboo-stamina-liquid]')
    await expect.poll(() => waterShare(liquid), { timeout: 10000 }).toBeCloseTo(0.5, 2)
    await page.screenshot({ path: join(ARTIFACTS, 'new-conversation-water.png'), animations: 'disabled' })
    await navigate(/^(My plan|Meu plano)$/, true)
  })
  it('shows empty and full readings without preventing an otherwise valid send', async () => {
    await openConversation()
    const primary = page.getByRole('button', { name: /^(Send message|Enviar mensagem)$/ })
    const ball = page.locator('[data-usage-meter="stamina"]')
    const liquid = primary.locator('[data-verboo-stamina-liquid]')
    const editor = page.locator('[data-composer-input]')
    await editor.fill('Unsent ring fixture draft')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      for (const level of [0, 100]) {
        platform.state.level = level
        await expect.poll(() => ringShare(ball), { timeout: 10000 }).toBeCloseTo(level / 100, 2)
        await expect.poll(() => waterShare(liquid)).toBeCloseTo(level / 100, 2)
        expect(await primary.isEnabled()).toBe(true)
        expect(await primary.getAttribute('aria-label')).toMatch(/^(Send|Enviar)/)
        expect(await primary.textContent()).toBe('')
        await ball.screenshot({ path: join(ARTIFACTS, `ring-${level === 0 ? 'empty' : 'full'}.png`), animations: 'disabled' })
        await primary.screenshot({ path: join(ARTIFACTS, `water-${level === 0 ? 'empty' : 'full'}.png`), animations: 'disabled' })
      }
    } finally {
      platform.state.level = undefined
      await editor.fill('')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
    await expect.poll(() => ringShare(ball), { timeout: 10000 }).toBeCloseTo(0.5, 2)
    await navigate(/^(My plan|Meu plano)$/, true)
  })
  it('preserves the confirmed readings during failure, automatically recovers, and hides an unselected account', async () => {
    await openConversation()
    const ball = page.locator('[data-usage-meter="stamina"]')
    const liquid = page.locator('[data-composer-primary] [data-verboo-stamina-liquid]')
    await expect.poll(() => ringShare(ball), { timeout: 10000 }).toBeCloseTo(0.5, 2)
    try {
      platform.state.down = true
      await expect.poll(() => ball.getAttribute('data-stale'), { timeout: 10000 }).toBe('true')
      expect(await ringShare(ball)).toBeCloseTo(0.5, 2)
      await expect.poll(() => liquid.getAttribute('data-stale')).toBe('true')
      expect(await waterShare(liquid)).toBeCloseTo(0.5, 2)
      platform.state.down = false
      await expect.poll(() => ball.getAttribute('data-stale'), { timeout: 10000 }).toBeNull()
      await expect.poll(() => liquid.getAttribute('data-stale')).toBeNull()
      platform.state.enrolled = false
      await ball.waitFor({ state: 'hidden' })
      await liquid.waitFor({ state: 'hidden' })
      platform.state.enrolled = true
      await expect.poll(() => ringShare(ball), { timeout: 10000 }).toBeCloseTo(0.5, 2)
      await expect.poll(() => waterShare(liquid)).toBeCloseTo(0.5, 2)
    } finally {
      platform.state.down = false
      platform.state.enrolled = true
    }
  })
  it('discards the old account response while switching to another selected account', async () => {
    await openConversation()
    platform.state.holdNext = true
    await expect.poll(() => platform.state.held !== undefined, { timeout: 10000 }).toBe(true)
    const account = scaffold.ctx.deepseekAccount
    if (!('setFixtureAccount' in account) || typeof account.setFixtureAccount !== 'function') throw new Error('Fixture account control is unavailable')
    Reflect.apply(account.setFixtureAccount, account, [ACCOUNT_B])
    const ball = page.locator('[data-usage-meter="stamina"]')
    await expect.poll(() => ringShare(ball), { timeout: 10000 }).toBeCloseTo(1, 2)
    platform.state.held!()
    await expect.poll(() => ringShare(ball), { timeout: 10000 }).toBeCloseTo(1, 2)
  })
  it('keeps answered questions readable on neutral message bubbles in both themes', async () => {
    const fixture = await selectedSessionFixture(join(ROOT, 'snapshots/web/question-composer/session.v3.jsonl'))
    const question = await seedSession(scaffold, await readFile(fixture, 'utf8'), 'question-contrast-history')
    const workspace = await scaffold.ctx.workspaceRegistry.resolveByPath(scaffold.workspaceCwd)
      ?? await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    await workspace.attachSession(question)
    await page.reload({ waitUntil: 'load' })
    await openConversation(question)
    const reply = page.locator('[data-question-reply]').first()
    await reply.waitFor()
    expect(await reply.locator('dt').textContent()).toContain('Which color do you prefer?')
    expect(await reply.locator('dd').textContent()).toContain('Include accessibility notes')
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      const colors = await reply.locator('dl').evaluate((details) => {
        const bubble = details.parentElement!
        return {
          background: getComputedStyle(bubble).backgroundColor,
          texts: [...details.querySelectorAll('dt, dt span, dd')].map(node => getComputedStyle(node).color),
        }
      })
      const channels = colors.background.match(/[\d.]+/g)!.slice(0, 3).map(Number)
      expect(Math.max(...channels) - Math.min(...channels)).toBeLessThanOrEqual(8)
      for (const text of colors.texts) expect(contrastRatio(text, colors.background)).toBeGreaterThanOrEqual(4.5)
      for (const width of [1280, 390]) {
        await showContent(width)
        await reply.scrollIntoViewIfNeeded()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({ path: join(ARTIFACTS, `question-reply-${theme}-${width}.png`), animations: 'disabled' })
      }
    }
  })
  it.skipIf(!DEBUG)('shows exact server percentages and fresh timestamps in debug mode', async () => {
    await openConversation()
    await chooseModel('Fixture model')
    const debug = page.locator('[data-verboo-stamina-debug]')
    await debug.waitFor()
    try {
      platform.state.level = 99.9987654321
      await expect.poll(() => debug.textContent(), { timeout: 10000 }).toContain('99.9987654321%')
      const previous = await debug.locator('time').first().getAttribute('datetime')
      await debug.getByRole('button', { name: /^(Refresh|Atualizar)$/ }).click()
      await expect.poll(() => debug.locator('time').first().getAttribute('datetime'), { timeout: 10000 }).not.toBe(previous)
      platform.state.level = 25.125
      await expect.poll(() => debug.textContent(), { timeout: 10000 }).toContain('25.125%')
      expect(await debug.textContent()).not.toMatch(/tok\/s|tokens\/s|\bTPS\b/)
      const ball = page.locator('[data-usage-meter="stamina"]')
      await expect.poll(() => ringShare(ball)).toBeCloseTo(0.25125, 2)
      await page.screenshot({ path: join(ARTIFACTS, 'debug-server-reading.png'), animations: 'disabled' })
      await page.setViewportSize({ width: 390, height: 960 })
      await page.locator('[data-sidebar-drawer][data-sidebar-collapsed]').waitFor({ state: 'attached' })
      const debugBox = await debug.boundingBox()
      expect(debugBox!.x).toBeGreaterThanOrEqual(0)
      expect(debugBox!.x + debugBox!.width).toBeLessThanOrEqual(390)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.screenshot({ path: join(ARTIFACTS, 'debug-server-reading-compact.png'), animations: 'disabled' })
      await navigate(/^(Preferences|Preferências)$/, true)
      const toggle = page.getByRole('checkbox', { name: 'Stamina (debug)' })
      await toggle.click()
      await expect.poll(() => toggle.isChecked(), { timeout: 5000 }).toBe(false)
      await page.reload({ waitUntil: 'load' })
      await navigate(/^(Preferences|Preferências)$/, true)
      await expect.poll(() => toggle.isChecked(), { timeout: 5000 }).toBe(false)
      await toggle.click()
      await expect.poll(() => toggle.isChecked(), { timeout: 5000 }).toBe(true)
    } finally {
      platform.state.level = undefined
    }
  })

  it.skipIf(!DEBUG)('follows the selected group and never borrows another group’s stamina', async () => {
    await openConversation()
    await chooseModel('Fixture model')
    const debug = page.locator('[data-verboo-stamina-debug]')
    const ball = page.locator('[data-usage-meter="stamina"]')
    const previousLevel = platform.state.level
    try {
      platform.state.level = 50
      platform.state.includeOther = true
      await debug.getByRole('button', { name: 'Refresh', exact: true }).click()
      await expect.poll(() => debug.textContent(), { timeout: 10000 }).toContain('Unlimited: 50%')
      expect(await debug.textContent()).not.toContain('Testes')
      await chooseModel('Testes model')
      await expect.poll(() => debug.textContent(), { timeout: 10000 }).toContain('Testes: 7.75%')
      expect(await debug.textContent()).not.toContain('Unlimited')
      await expect.poll(() => ringShare(ball)).toBeCloseTo(0.0775, 4)
      await chooseModel('Fixture model')
      await expect.poll(() => debug.textContent(), { timeout: 10000 }).toContain('Unlimited: 50%')
      platform.state.omitSelected = true
      await debug.getByRole('button', { name: 'Refresh', exact: true }).click()
      await expect.poll(() => debug.textContent(), { timeout: 10000 }).toContain('Unlimited: no stamina reading for this group')
      expect(await debug.textContent()).not.toContain('Testes')
      expect(await debug.textContent()).not.toContain('%')
      expect(await ball.count()).toBe(0)
      await page.screenshot({ path: join(ARTIFACTS, 'selected-group-unavailable.png'), animations: 'disabled' })
    } finally {
      platform.state.includeOther = false
      platform.state.omitSelected = false
      platform.state.level = previousLevel
    }
  })

  it.each([
    ['an external model', 'Recorded fixture model', false],
    ['a route without a plan', 'Retired model', false],
    ['a plan without stamina', 'Fixture model', true],
  ] as const)('keeps the last group with stamina from conversation history beside %s', async (_case, focused, omitSelected) => {
    const ball = page.locator('[data-usage-meter="stamina"]')
    try {
      platform.state.includeOther = true
      platform.state.omitSelected = omitSelected
      await openConversation('switch-history')
      await chooseModel('Testes model')
      await openConversation('stamina-history')
      await chooseModel(focused)
      await page.reload({ waitUntil: 'load' })
      await page.locator('[data-composer-input]').first().waitFor({ state: 'visible' })
      await expect.poll(() => ball.getAttribute('aria-label'), { timeout: 10000 }).toBe('Stamina (Testes) · 7.75% remaining')
      expect(await ringShare(ball)).toBeCloseTo(0.0775, 4)
      // Send belongs to the focused conversation, so it never borrows the ball's remembered group.
      expect(await page.locator('[data-verboo-stamina-liquid]').count()).toBe(0)
    } finally {
      platform.state.includeOther = false
      platform.state.omitSelected = false
    }
  })
})
