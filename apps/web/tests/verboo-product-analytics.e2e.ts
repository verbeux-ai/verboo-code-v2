/** Real Verboo web composition and Host collector, with a loopback-only API. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@deepseek-ai/dsh-host-verboo-analytics'
import { launchWebScaffold, seedSession, selectedSessionFixture } from './scaffold.ts'
import { expandVerbooNavigation } from './support.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ACCOUNT = '00000000-0000-4000-8000-000000000002'

it('sends anonymous, bounded observations for actual project and split controls', async () => {
  const events: Record<string, unknown>[] = []
  const installationHeaders = new Set<string>()
  const fixtureErrors: unknown[] = []
  const requests: string[] = []
  let order = 100
  const server = createServer((req, res) => {
    void (async () => {
      requests.push(`${req.method ?? ''} ${req.url ?? ''}`)
      let body = ''
      for await (const part of req) body += String(part)
      res.setHeader('content-type', 'application/json')
      const respond = (status: number, payload: unknown) => { res.writeHead(status).end(JSON.stringify(payload)) }
      if (req.url === '/api/analytics/product-consent') {
        const serverOrder = String(++order)
        respond(200, { data: { subjectId: 'a'.repeat(64), decision: 'granted', revision: 1, policyVersion: 1,
          decisionOrder: '1', decidedAt: '2020-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', enabled: true,
          region: 'outside_europe',
          serverTime: new Date().toISOString(), serverOrder, serverProof: `v1.${serverOrder}.${'b'.repeat(64)}` } })
        return
      }
      if (req.url === '/api/analytics/product-events') {
        const event = JSON.parse(body) as Record<string, unknown>
        events.push(event)
        installationHeaders.add(String(req.headers['x-verboo-analytics-installation'] ?? ''))
        respond(202, { data: { status: 'accepted', receipt: { eventId: event.eventId,
          payloadSha256: createHash('sha256').update(body).digest('hex') } } })
        return
      }
      if (req.url === '/api/me/stamina' || req.url === '/api/me/subscriptions' || req.url?.startsWith('/api/marketplace')) {
        respond(200, { data: [] }); return
      }
      if (req.url === '/api/me/trial-status') {
        respond(200, { data: { asOf: new Date().toISOString(), paidGroupIds: [], trials: [] } }); return
      }
      if (req.url === '/api/me/connections?catalog=all') {
        respond(200, { data: { available: false, toolkits: [], accounts: [] } }); return
      }
      respond(404, { error: 'not_found' })
    })().catch((error: unknown) => { fixtureErrors.push(error); res.destroy() })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  let directory: string | undefined
  let browser: Browser | undefined
  let scaffold: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  const failures: unknown[] = []
  try {
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing fixture listener')
    const origin = `http://127.0.0.1:${address.port}`
    directory = await mkdtemp(join(tmpdir(), 'verboo-product-clicks-'))
    browser = await chromium.launch()
    const overlay = join(directory, 'analytics.patch.yml')
    const readyFile = join(directory, 'first-turn-ready')
    const secondReadyFile = join(directory, 'second-turn-ready')
    const replayOverride = join(directory, 'replay.override.json')
    await writeFile(replayOverride, JSON.stringify([{ kind: 'hang', readyFile }, { kind: 'hang', readyFile: secondReadyFile }]))
    await writeFile(overlay, `- id: verboo-account
  disabled: true
- id: verboo-product
  config:
    apiOrigin: ${JSON.stringify(origin)}
    routerBaseURL: ${JSON.stringify(origin + '/router/v1')}
    allowLoopbackHttp: true
- id: verboo-product-analytics
  config:
    apiOrigin: ${JSON.stringify(origin)}
    routerBaseURL: ${JSON.stringify(origin + '/router/v1')}
    allowLoopbackHttp: true
    surface: desktop
    appVersion: e2e-fixture
    retryIntervalMs: 1000
- id: agent-default-model
  config:
    provider: deepseek-account
    model: unlimited/deepseek-v4-flash
- insert:
    - id: analytics-fixture-account
      name: ${JSON.stringify(join(ROOT, 'apps/web/tests/fixtures/verboo-stamina/account.mjs'))}
      config:
        accountId: ${ACCOUNT}
        apiOrigin: ${JSON.stringify(origin)}
`)
    scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(ROOT, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      replayFixture: join(ROOT, 'snapshots/web/live-interactions/session.v3.jsonl'),
      replayOverride,
      compareReplaySession: false,
      replayProviders: [{ id: 'deepseek-account', name: 'Fixture', models: [
        { id: 'unlimited/deepseek-v4-flash', name: 'Fixture model', contextWindow: 128000,
          reasoningEfforts: ['low', 'high'] },
      ] }],
      extraOverlayPath: overlay,
    })
    const session = await selectedSessionFixture(join(ROOT, 'snapshots/web/turn-tail-actions/session.v4.jsonl'))
    await writeFile(join(scaffold.workspaceCwd, 'private-preview.txt'), 'private preview body')
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const seeded = await seedSession(scaffold, await readFile(session, 'utf8'), 'analytics-history')
    await workspace.attachSession(seeded)
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 }, locale: 'en-US', reducedMotion: 'reduce' })
    const pageErrors: string[] = []
    page.on('pageerror', (error) => { pageErrors.push(error.message) })
    await page.addInitScript(() => {
      Object.assign(window, {
        __VERBOO_DESKTOP__: { framework: 'tauri', protocolVersion: 1, titlebar: 'overlay', openExternal: async () => {} },
        __DSH_DIRECTORY_PICKER__: { pick: async () => null },
        __VERBOO_UPDATE__: {
          getState: async () => ({ phase: 'idle', percent: null }),
          subscribe: (listener: (state: unknown) => void) => {
            const handle = (event: Event) => { listener((event as CustomEvent).detail) }
            window.addEventListener('fixture-desktop-update', handle)
            return () => { window.removeEventListener('fixture-desktop-update', handle) }
          },
          install: async () => {},
          setPaused: async () => {},
          cancel: async () => {},
          retry: async () => {},
        },
      })
    })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
    await expect.poll(async () => (await scaffold!.ctx.verbooAnalytics.status()).consent?.decision, { timeout: 10000 }).toBe('granted')
    const remoteStatus = await scaffold.hostFetch('/api/verbooAnalytics/status', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: 'verbooAnalytics/status', payload: { args: {} } }),
    })
    const remoteStatusText = await remoteStatus.text()
    expect(JSON.parse(remoteStatusText)).toMatchObject({ result: { ok: true, value: { consent: { decision: 'granted' } } } })
    expect(remoteStatusText).toMatch(/"referenceProof"\s*:\s*"v1\./)
    try {
      await expect.poll(() => events.some(event => String(event.feature).startsWith('preference_')), { timeout: 20000 }).toBe(true)
    } catch (error) {
      throw new Error(`No preference event; requests: ${requests.join(', ')}; errors: ${pageErrors.join(', ')}; page: ${(await page.locator('body').innerText()).slice(0, 700)}`, { cause: error })
    }
    const defaults = ['preference_busy_queue', 'preference_minimalist_on', 'preference_coding_tools_on',
      'preference_theme_system', 'preference_language_en']
    await expect.poll(() => defaults.filter(feature => events.some(event => event.feature === feature)),
      { timeout: 10000 }).toEqual(defaults)
    await page.evaluate(() => {
      for (const state of [{ phase: 'downloading', percent: 1 }, { phase: 'paused', percent: 1 },
        { phase: 'downloading', percent: 50 }, { phase: 'verifying', percent: null },
        { phase: 'ready', percent: 100 }, { phase: 'installing', percent: null }, { phase: 'error', percent: null }]) {
        window.dispatchEvent(new CustomEvent('fixture-desktop-update', { detail: state }))
      }
    })
    await expect.poll(() => events.filter(event => String(event.feature).startsWith('desktop_update_')).length,
      { timeout: 10000 }).toBe(4)
    expect(events.filter(event => event.feature === 'desktop_update_download').map(event => event.outcome).sort()).toEqual(['completed', 'started'])
    expect(events.filter(event => event.feature === 'desktop_update_install').map(event => event.outcome).sort()).toEqual(['failed', 'started'])
    const home = page.getByRole('button', { name: /^(Home|Início)$/ })
    await home.click()
    await expect.poll(() => home.getAttribute('aria-current')).toBe('page')
    const selectedColor = () => home.evaluate(element => getComputedStyle(element).backgroundColor)
    const selectedWhileHovered = await selectedColor()
    await page.mouse.move(0, 0)
    expect(await selectedColor()).toBe(selectedWhileHovered)
    expect(await home.locator('svg').evaluate((icon) => {
      const reference = document.createElement('span')
      reference.style.color = 'var(--verboo-accent)'
      icon.parentElement!.append(reference)
      const accent = getComputedStyle(reference).color
      reference.remove()
      return getComputedStyle(icon).color === accent
    })).toBe(true)
    await expandVerbooNavigation(page)
    await page.getByRole('button', { name: /^(Add project|Adicionar projeto)$/ }).click()
    await expect.poll(() => events.some(event => event.feature === 'project_add' && event.outcome === 'cancelled'), { timeout: 10000 }).toBe(true)
    await expect.poll(() => events.some(event => event.feature === 'project_add' && event.outcome === 'started'), { timeout: 10000 }).toBe(true)
    await page.locator('[data-verboo-session="analytics-history"]:visible').first().getByRole('button').first().click()
    await expect.poll(() => events.some(event => event.feature === 'conversation_open' && event.outcome === 'completed'), { timeout: 10000 }).toBe(true)
    const header = page.locator('[data-verboo-window-bar]')
    const title = header.locator('[data-conversation-selector]')
    const panes = page.locator('[data-pane-id]')
    await title.waitFor()
    expect(await panes.locator('[data-conversation-selector]').count()).toBe(0)
    const sidebarToggle = header.locator('[data-sidebar-toggle]')
    const toolbarGeometry = () => header.evaluate((bar) => {
      const toolbar = bar.getBoundingClientRect()
      const conversation = bar.querySelector('[data-verboo-window-conversation]')!.getBoundingClientRect()
      const sidebar = document.querySelector('[data-verboo-shell]')!
      const sidebarBounds = sidebar.getBoundingClientRect()
      const frame = sidebar.closest('[data-desktop-rail]')!
      const actions = Array.from(bar.querySelectorAll(
        '[data-open-target="directory"], [data-session-header-more], [data-verboo-tour-split] button, [data-sidebar-right-expand]',
      ), element => element.getBoundingClientRect())
      const toggle = bar.querySelector('[data-sidebar-toggle]')!
      const navigation = toggle.parentElement!.getBoundingClientRect()
      return {
        sidebarWidth: Number.parseFloat(getComputedStyle(frame).gridTemplateColumns),
        toggleLeft: toggle.getBoundingClientRect().left,
        navigationRight: navigation.right - toolbar.left,
        titleLeft: conversation.left - toolbar.left,
        sidebarNavOffset: sidebar.querySelector('nav')!.getBoundingClientRect().top - sidebarBounds.top,
        heights: actions.map(action => action.height),
        centers: actions.map(action => action.top + action.height / 2 - toolbar.top),
        gaps: actions.slice(1).map((action, index) => action.left - actions[index]!.right),
        rightInset: toolbar.right - actions.at(-1)!.right,
        background: getComputedStyle(bar).backgroundImage,
        bottomBorder: getComputedStyle(bar).borderBottomWidth,
      }
    })
    const expanded = await toolbarGeometry()
    expect(expanded.sidebarWidth).toBeGreaterThanOrEqual(288)
    expect(expanded.sidebarWidth).toBeLessThanOrEqual(332)
    expect(expanded.titleLeft).toBe(Math.max(expanded.sidebarWidth, expanded.navigationRight) + 14)
    expect(expanded.heights.length).toBeGreaterThanOrEqual(4)
    expect(expanded.heights.every(height => height === 28)).toBe(true)
    expect(expanded.centers.every(center => center === 23)).toBe(true)
    expect(expanded.gaps.every(gap => gap === 6)).toBe(true)
    expect(expanded.rightInset).toBe(14)
    expect(expanded.bottomBorder).toBe('0px')
    await sidebarToggle.click()
    await expect.poll(() => sidebarToggle.getAttribute('aria-expanded')).toBe('false')
    await expect.poll(async () => Math.round((await toolbarGeometry()).sidebarWidth)).toBe(52)
    const collapsed = await toolbarGeometry()
    expect(collapsed.sidebarNavOffset).toBe(expanded.sidebarNavOffset)
    expect(collapsed.toggleLeft).toBe(expanded.toggleLeft)
    expect(collapsed.titleLeft).toBe(Math.max(collapsed.sidebarWidth, collapsed.navigationRight) + 14)
    expect(collapsed.titleLeft).toBeLessThan(expanded.titleLeft)
    await expect.poll(() => header.getByRole('button', { name: 'Search', exact: true }).isVisible()).toBe(true)
    await expect.poll(() => header.getByRole('button', { name: 'New conversation', exact: true }).isVisible()).toBe(true)
    expect(collapsed.background).toBe(expanded.background)
    expect(collapsed.rightInset).toBe(expanded.rightInset)
    await sidebarToggle.click()
    await expect.poll(() => header.getByRole('button', { name: 'Search', exact: true }).count()).toBe(0)
    await title.click()
    const choices = page.locator('[data-conversation-choices]').getByRole('textbox', { name: 'Search conversations' })
    await choices.waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => title.evaluate(element => element === document.activeElement)).toBe(true)
    await header.getByRole('button', { name: 'Open right sidebar', exact: true }).click()
    await page.locator('[data-sidebar-right-guide-entry="files"]').first().click()
    await expect.poll(() => events.some(event => event.feature === 'files_open' && event.outcome === 'completed'), { timeout: 10000 }).toBe(true)
    await page.locator('[data-files-navigator]:visible').getByRole('button', { name: 'private-preview.txt', exact: true }).click()
    await expect.poll(() => events.some(event => event.feature === 'document_open' && event.outcome === 'completed'), { timeout: 10000 }).toBe(true)
    await page.locator('[data-dockkit-add-tab]').first().click()
    await page.locator('[data-sidebar-right-guide-entry="terminal"]').getByRole('button', { name: /^New terminal/u }).click()
    await expect.poll(() => events.some(event => event.feature === 'terminal_open' && event.outcome === 'completed'), { timeout: 10000 }).toBe(true)
    await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).first().click()
    await page.getByRole('button', { name: /^Select model/ }).click()
    await page.getByRole('menuitemradio', { name: 'Fixture model', exact: true }).click()
    await expect.poll(() => events.some(event => event.feature === 'model_choice'), { timeout: 10000 }).toBe(true)
    expect(events).toContainEqual(expect.objectContaining({ feature: 'model_choice', modelProvider: 'verboo',
      modelName: 'unlimited/deepseek-v4-flash', modelEffort: 'default' }))
    const picker = page.locator('[data-model-quick-controls]')
    await expect.poll(() => picker.getByRole('button', { name: /^Fixture model/ }).isVisible()).toBe(true)
    const effort = picker.getByRole('slider', { name: 'Reasoning level' })
    const teamwork = picker.getByRole('switch', { name: 'Enable agent teamwork' })
    const model = picker.locator('[data-model-menu-current]')
    const [teamBounds, modelBounds] = await Promise.all([teamwork.boundingBox(), model.boundingBox()])
    if (teamBounds === null || modelBounds === null) throw new Error('Compact model menu controls are missing')
    expect(teamBounds.x + teamBounds.width).toBeLessThanOrEqual(modelBounds.x)
    expect(Math.abs(teamBounds.y - modelBounds.y)).toBeLessThan(3)
    expect(await picker.textContent()).not.toMatch(/DeepSeek Harness|Enable agent teamwork/)
    const controlsBounds = await picker.boundingBox()
    await model.click()
    const catalog = page.getByRole('dialog', { name: 'Model and reasoning effort' })
    const back = catalog.getByRole('button', { name: 'Back to model controls' })
    await back.waitFor()
    const catalogBounds = await catalog.boundingBox()
    expect(catalogBounds?.width).toBe(controlsBounds?.width)
    await back.click()
    const effortBounds = await effort.boundingBox()
    if (effortBounds === null) throw new Error('Reasoning level slider is not visible')
    const thumb = picker.locator('[data-model-effort-thumb]')
    expect(await thumb.evaluate(element =>
      getComputedStyle(element.parentElement!.firstElementChild!).backgroundColor)).toBe('rgb(173, 52, 254)')
    expect(await thumb.evaluate(element => getComputedStyle(element).transitionDuration)).toBe('0s')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const startX = await thumb.evaluate((element) => {
      element.addEventListener('transitionend', (event) => {
        if (event instanceof TransitionEvent && event.propertyName === 'left') {
          element.setAttribute('data-test-effort-end-x', String(element.getBoundingClientRect().x))
        }
      })
      return element.getBoundingClientRect().x
    })
    await effort.click({ position: { x: effortBounds.width - 2, y: effortBounds.height / 2 } })
    await expect.poll(async () => Number(await thumb.getAttribute('data-test-effort-end-x'))).toBeGreaterThan(startX)
    await expect.poll(() => effort.getAttribute('aria-valuetext')).toBe('High')
    await expect.poll(() => events.some(event => event.feature === 'model_choice' && event.modelEffort === 'high'), { timeout: 10000 }).toBe(true)
    await page.keyboard.press('Escape')
    await catalog.waitFor({ state: 'hidden' })
    const editor = page.locator('[data-composer-input]').first()
    await editor.fill('Fixture message by button')
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect.poll(() => existsSync(readyFile), { timeout: 15000 }).toBe(true)
    await expect.poll(() => events.some(event => event.feature === 'message_button'), { timeout: 10000 }).toBe(true)
    expect(events).toContainEqual(expect.objectContaining({ feature: 'message_button', modelProvider: 'verboo',
      modelName: 'unlimited/deepseek-v4-flash', modelEffort: 'high' }))
    await editor.fill('Fixture queued by Enter')
    await editor.press('Enter')
    await expect.poll(() => events.some(event => event.feature === 'message_queue_enter'), { timeout: 10000 }).toBe(true)
    await editor.fill('Fixture queued by button')
    await page.getByRole('button', { name: 'Queue message', exact: true }).click()
    await expect.poll(() => events.some(event => event.feature === 'message_queue_button'), { timeout: 10000 }).toBe(true)
    await page.getByRole('button', { name: '2 queued messages', exact: true }).click()
    await page.getByRole('button', { name: 'Steer queued message', exact: true }).first().click()
    await expect.poll(() => events.some(event => event.feature === 'queue_steer_button'), { timeout: 10000 }).toBe(true)
    await editor.fill('Fixture immediate by keyboard')
    await editor.press('Control+Enter')
    await expect.poll(() => events.some(event => event.feature === 'message_steer_enter'), { timeout: 10000 }).toBe(true)
    await page.getByRole('button', { name: 'Stop generating', exact: true }).click()
    await expect.poll(() => events.some(event => event.feature === 'stop_button'), { timeout: 10000 }).toBe(true)
    await expect.poll(() => page.getByRole('button', { name: 'Stop generating', exact: true }).count(), { timeout: 15000 }).toBe(0)
    await editor.fill('Fixture message by Enter')
    await editor.press('Enter')
    await expect.poll(() => existsSync(secondReadyFile), { timeout: 15000 }).toBe(true)
    await expect.poll(() => events.some(event => event.feature === 'message_enter'), { timeout: 10000 }).toBe(true)
    await page.getByRole('button', { name: 'Stop generating', exact: true }).click()
    await expect.poll(() => page.getByRole('button', { name: 'Stop generating', exact: true }).count(), { timeout: 15000 }).toBe(0)
    await page.locator('input[type="file"]').first().setInputFiles({ name: 'private-fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('private fixture bytes') })
    await expect.poll(() => events.some(event => event.feature === 'attachment_file' && event.outcome === 'completed'), { timeout: 10000 }).toBe(true)
    await expect.poll(() => events.some(event => event.feature === 'attachment_upload_file' && event.outcome === 'completed'), { timeout: 10000 }).toBe(true)
    await header.getByRole('button', { name: 'Split to the right' }).click()
    await expect.poll(() => events.some(event => event.feature === 'pane_split_right'), { timeout: 10000 }).toBe(true)
    await expect.poll(() => panes.count()).toBe(2)
    await title.waitFor({ state: 'detached' })
    await panes.locator('[data-conversation-selector]').waitFor()
    await page.getByRole('button', { name: 'Split below' }).last().click()
    await expect.poll(() => events.some(event => event.feature === 'pane_split_down'), { timeout: 10000 }).toBe(true)
    await expect.poll(() => panes.count()).toBe(3)
    await page.locator('[data-pane-focused]').getByRole('button', { name: 'Close pane' }).click()
    await expect.poll(() => panes.count()).toBe(2)
    const emptyPane = panes.filter({ has: page.locator('[data-verboo-empty-pane-header]') })
    await emptyPane.locator('[data-verboo-empty-pane-header]').hover()
    await emptyPane.getByRole('button', { name: 'Close pane' }).click()
    await title.waitFor()
    await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
    await expect.poll(() => events.some(event => event.feature === 'desktop_connection_recovered' && event.outcome === 'completed'),
      { timeout: 15000 }).toBe(true)
    expect(events.filter(event => event.feature === 'project_add' && event.outcome === 'started')).toHaveLength(1)
    expect(events.filter(event => event.feature === 'project_add' && event.outcome === 'cancelled')).toHaveLength(1)
    await expect.poll(() => events.some(event => event.name === 'product_first_open_observed'), { timeout: 10000 }).toBe(true)
    await expect.poll(() => events.some(event => event.name === 'product_authenticated_observed'), { timeout: 10000 }).toBe(true)
    expect(events.find(event => event.name === 'product_authenticated_observed')).toMatchObject({ surface: 'desktop', appVersion: 'e2e-fixture' })
    expect([...installationHeaders]).toHaveLength(1)
    expect([...installationHeaders][0]).toMatch(/^[a-f0-9]{64}$/)
    expect(events.filter(event => event.name === 'product_feature_used').every(event => event.surface === 'desktop' && event.appVersion === 'e2e-fixture')).toBe(true)
    expect(JSON.stringify(events)).not.toContain(ACCOUNT)
    expect(JSON.stringify(events)).not.toContain('Fixture message')
    expect(JSON.stringify(events)).not.toContain('Fixture queued')
    expect(JSON.stringify(events)).not.toContain('Fixture immediate')
    expect(JSON.stringify(events)).not.toContain('private-fixture.txt')
    expect(JSON.stringify(events)).not.toContain('private fixture bytes')
    expect(JSON.stringify(events)).not.toContain('private-preview.txt')
    expect(JSON.stringify(events)).not.toContain('private preview body')
    expect(fixtureErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } catch (error) {
    failures.push(error)
  } finally {
    try { await browser?.close() } catch (error) { failures.push(error) }
    try { await scaffold?.close() } catch (error) { failures.push(error) }
    try {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
    } catch (error) { failures.push(error) }
    try { if (directory !== undefined) await rm(directory, { recursive: true, force: true }) } catch (error) { failures.push(error) }
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Product analytics E2E failed')
})
