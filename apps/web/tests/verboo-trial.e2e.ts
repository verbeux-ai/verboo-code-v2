/** Built app trial attention, explicit card checkout and restart recovery against a loopback fixture. */
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it } from 'vitest'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession,
  selectedSessionFixture, webSnapshotMode,
} from './scaffold.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const PLAN = '00000000-0000-4000-8000-000000000001'
const MAX = '00000000-0000-4000-8000-000000000004'
const LITE = '00000000-0000-4000-8000-000000000006'
const ULTRA = '00000000-0000-4000-8000-000000000007'
const ACCOUNT = '00000000-0000-4000-8000-000000000002'
const ATTEMPT = '00000000-0000-4000-8000-000000000005'
const catalog = [
  { id: PLAN, slug: 'pro', name: 'Pro', description: 'Seu ponto de partida para programar todos os dias.', currency: 'usd', priceCents: 4900, billingInterval: 'month' },
  { id: MAX, slug: 'max', name: 'Max', description: 'Para projetos que exigem mais da sua IA.', currency: 'usd', priceCents: 11900, billingInterval: 'month' },
  { id: LITE, slug: 'lite', name: 'Lite', description: 'Para explorar e usar de vez em quando.', currency: 'usd', priceCents: 2000, billingInterval: 'month' },
  { id: ULTRA, slug: 'ultra', name: 'Ultra', description: 'Para quem precisa do máximo dos modelos.', currency: 'usd', priceCents: 19900, billingInterval: 'month' },
]

it('shows the recommended plan, quotes alternative plans and resumes the original card checkout after restart', async () => {
  const cleanup: Array<() => Promise<unknown>> = []
  const artifacts = await mkdtemp(join(tmpdir(), 'verboo-trial-ui-qa-'))
  let page: Page | undefined
  let failure: unknown
  let ended = false
  let balanceRefused = false
  let tokensRemaining = 200
  let writes = 0
  const quotedPlans: string[] = []
  let savedCardReads = 0
  let completed = false
  let finalAttemptObserved = false
  const server = createServer((req, res) => {
    void (async () => {
      expect(req.headers.authorization).toBe(`Bearer stamina-fixture:${ACCOUNT}`)
      let data: unknown
      if (req.url === '/api/me/subscriptions') data = [{ id: PLAN, groupId: completed ? MAX : PLAN, group: completed ? { name: 'Max', slug: 'max' } : { name: 'Pro', slug: 'pro' }, status: completed ? 'active' : 'trialing', cancelAtPeriodEnd: false, management: { changePlan: false }, billing: null }]
      else if (req.url?.startsWith('/api/marketplace')) data = catalog
      else if (req.url === '/api/me/stamina') data = []
      else if (req.url === '/api/me/trial-status') {
        const balance = { groupId: PLAN, tokensRemaining: ended ? 0 : tokensRemaining, tokenLimit: 1000 }
        data = {
          asOf: new Date().toISOString(),
          paidGroupIds: completed ? [MAX] : [],
          ...(completed ? {} : {
            freeTokenBalance: { ...balance, subscriptionId: PLAN, accountingBlocked: balanceRefused, exhausted: ended },
          }),
          trials: completed ? [] : [{
            ...balance, id: 'tokens:' + PLAN, source: 'free_tokens', state: ended ? 'ended' : 'ending', hasSavedCard: true,
          }],
        }
      }
      else if (req.url === '/api/me/free-tokens/activation') {
        savedCardReads++
        data = { token: 'host-only-activation', attemptId: ATTEMPT, groupId: PLAN, amountCents: 4900, renewalAmountCents: 4900, currency: 'usd', billingInterval: 'month', expiresAt: new Date(Date.now() + 300000).toISOString(), card: { brand: 'visa', last4: '4242' } }
      }
      else if (req.url === '/api/me/checkout/quotes') {
        let raw = ''; for await (const chunk of req) raw += String(chunk)
        const { groupId, paymentMethod } = JSON.parse(raw) as { groupId: string; paymentMethod?: string }
        const plan = catalog.find(item => item.id === groupId)
        if (!plan) { res.writeHead(404).end('{}'); return }
        expect(paymentMethod).toBeUndefined()
        quotedPlans.push(plan.id)
        data = { available: true, quoteId: `host-only-card-${plan.slug}`, expiresAt: new Date(Date.now() + 300000).toISOString(), initialAmountMinor: plan.priceCents, renewalAmountMinor: plan.priceCents, currency: 'usd', paymentMethods: ['card'], pixAvailable: true, billingInterval: 'month' }
      } else if (req.url === `/api/me/groups/${MAX}/checkout`) {
        let raw = ''; for await (const chunk of req) raw += String(chunk)
        const checkout: unknown = JSON.parse(raw)
        expect(checkout).toMatchObject({ checkoutQuoteId: 'host-only-card-max', subscribeNow: true, paymentMethod: 'stripe' })
        expect(checkout).not.toHaveProperty('quotedPaymentMethod')
        writes++
        data = { mode: 'stripe', attemptId: ATTEMPT, url: 'https://checkout.stripe.com/original-fixture' }
      } else if (req.url === `/api/me/purchase-attempts/${ATTEMPT}`) {
        finalAttemptObserved ||= completed
        data = { status: completed ? 'succeeded' : 'pending' }
      }
      else if (req.url === `/api/me/purchase-attempts/${ATTEMPT}/resume`) data = { mode: 'stripe', attemptId: ATTEMPT, url: 'https://checkout.stripe.com/original-fixture' }
      else { res.writeHead(404).end('{}'); return }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data }))
    })().catch((error: unknown) => { res.destroy(error instanceof Error ? error : new Error('Fixture failed')) })
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanup.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => { resolve() })) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture listener missing')
    const origin = `http://127.0.0.1:${address.port}`
    const home = await mkdtemp(join(tmpdir(), 'verboo-trial-browser-'))
    cleanup.push(() => rm(home, { recursive: true, force: true }))
    const overlay = join(home, 'trial.patch.yml')
    await writeFile(overlay, `- id: verboo-account\n  disabled: true\n- id: verboo-product\n  config:\n    apiOrigin: ${origin}\n    routerBaseURL: ${origin}/router/v1\n    allowLoopbackHttp: true\n- id: agent-default-model\n  config:\n    provider: deepseek-account\n    model: pro/deepseek-v4-flash\n- insert:\n    - id: trial-fixture-account\n      name: ${JSON.stringify(fileURLToPath(new URL('./fixtures/verboo-stamina/account.mjs', import.meta.url)))}\n      config:\n        accountId: ${ACCOUNT}\n        apiOrigin: ${origin}\n`)
    const scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(ROOT, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      replayFixture: join(ROOT, 'apps/web/tests/fixtures/model-badge/session.v4.jsonl'),
      replayProvidersOnly: true,
      replayProviders: [{ id: 'deepseek-account', name: 'Verboo Code fixture', models: [{ id: 'pro/deepseek-v4-flash', name: 'Fixture model', contextWindow: 128000 }] }, { id: 'deepseek-official', name: 'Recorded fixture provider', models: [{ id: 'deepseek-v4-flash', name: 'Recorded fixture model', contextWindow: 128000 }] }],
      extraOverlayPath: [join(ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml'), overlay],
    })
    cleanup.push(() => scaffold.close())
    scaffold.ctx.on('verboo-account/trial-blocks', () => balanceRefused ? [{ slug: 'pro', reason: 'balance' }] : [])
    await seedSession(scaffold, await readFile(await selectedSessionFixture(join(ROOT, 'snapshots/web/turn-tail-actions/session.v4.jsonl')), 'utf8'), 'trial-history')
    const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
    cleanup.push(() => browser.close())
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, locale: 'pt-BR', reducedMotion: 'no-preference' })
    page = await context.newPage()
    page.setDefaultTimeout(15000)
    // Loading all built bundles is startup work, bounded separately from interaction assertions.
    page.setDefaultNavigationTimeout(60000)
    // No fixture ever navigates to a payment provider or sends a real payment.
    await context.route('https://checkout.stripe.com/**', route => route.fulfill({ status: 200, body: 'Fixture payment destination' }))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: /^(Workspace|Área de trabalho)$/ }).first().click()
    const openNavigation = page.getByRole('button', { name: /^(Open navigation|Abrir navegação)$/ })
    if (await openNavigation.isVisible()) await openNavigation.click()
    await page.locator('[data-verboo-session="trial-history"]').getByRole('button').first().click()
    const modelPicker = page.getByRole('button', { name: /^(Select model|Selecione o modelo)/ })
    await modelPicker.click()
    const controls = page.locator('[data-model-quick-controls]')
    const models = controls.locator('[data-model-menu-current]')
    await models.click()
    await page.getByRole('menuitemradio', { name: 'Fixture model', exact: true }).click()
    await expect.poll(() => models.textContent()).toContain('Fixture model')
    await page.keyboard.press('Escape')
    await controls.waitFor({ state: 'hidden' })

    const gauge = page.locator('[data-verboo-trial-gauge]')
    await gauge.waitFor()
    await page.locator('[data-trial-conversion="midpoint"]').waitFor()
    const meter = gauge.getByRole('meter', { includeHidden: true })
    const gaugeButton = gauge.getByRole('button').first()
    const fill = gauge.locator('svg path[pathLength="100"]')
    expect(await meter.getAttribute('aria-valuenow')).toBe('20')
    expect(await fill.getAttribute('stroke-dashoffset')).toBe('80')
    await fill.evaluate((el) => {
      el.addEventListener('transitionrun', (event) => {
        if ((event as TransitionEvent).propertyName === 'stroke-dashoffset') el.setAttribute('data-animated', '')
      }, { once: true })
    })
    expect(await page.getByRole('dialog').count()).toBe(0)
    await page.screenshot({ path: join(artifacts, 'composer-notice.png'), animations: 'disabled' })
    tokensRemaining = 120
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => meter.getAttribute('aria-valuenow')).toBe('12')
    await expect.poll(() => fill.getAttribute('data-animated')).toBe('')
    const mode = webSnapshotMode()
    const expected = join(ROOT, 'apps/web/tests/expected/verboo-trial')
    if (mode === 'refresh') await mkdir(expected, { recursive: true })
    balanceRefused = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const balanceDialog = page.getByRole('dialog', { name: 'Você não precisa parar por aqui.' })
    await balanceDialog.waitFor()
    await compareOrRefreshGolden(join(expected, 'balance-refused.expected.md'), await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), mode)
    await balanceDialog.getByRole('button', { name: 'Agora não' }).click()
    await balanceDialog.waitFor({ state: 'hidden' })
    const balanceNotice = page.locator('[data-verboo-trial-prompt-notice]')
    await balanceNotice.getByText('Sua conversa está salva. Escolha um plano e continue de onde parou.').waitFor()
    await expect.poll(() => meter.getAttribute('aria-valuenow')).toBe('12')
    await gaugeButton.click()
    await gauge.getByRole('status').waitFor()
    await gaugeButton.press('Escape')
    balanceRefused = false
    tokensRemaining = 1
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => meter.getAttribute('aria-valuenow')).toBe('1')
    const composer = page.locator('[data-composer-input][contenteditable="true"]')
    const send = page.getByRole('button', { name: /^(Send message|Enviar mensagem)$/, exact: true })
    await composer.fill('Rascunho que precisa continuar salvo')
    await expect.poll(() => send.isEnabled()).toBe(true)
    ended = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    const choose = dialog.getByRole('button', { name: /^(View plans|Ver planos)$/ })
    await choose.waitFor()
    expect(quotedPlans).toEqual([])
    expect(await dialog.locator('[data-verboo-trial-mascot]').evaluate(el => getComputedStyle(el).maskImage)).toContain('data:image/png;base64,')
    expect(await dialog.evaluate(el => getComputedStyle(el).backgroundImage)).toContain('radial-gradient')
    expect(await dialog.evaluate(el => getComputedStyle(el).animationDuration)).toBe('0.36s')
    await expect.poll(() => meter.getAttribute('aria-valuenow')).toBe('0')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect(await dialog.evaluate(el => getComputedStyle(el).animationName)).toBe('none')
    expect(await fill.evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await compareOrRefreshGolden(join(expected, 'exhausted.expected.md'), await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), mode)
    await page.screenshot({ path: join(artifacts, 'exhausted-boo.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: /^(Maybe later|Agora não)$/ }).click()
    await dialog.waitFor({ state: 'hidden' })
    await expect.poll(() => send.isDisabled()).toBe(true)
    await composer.press('Enter')
    expect(await composer.innerText()).toContain('Rascunho que precisa continuar salvo')
    expect(await dialog.count()).toBe(0)
    await page.locator('[data-trial-conversion="exhausted"]')
      .getByRole('button', { name: /^(Explore plans|Conhecer os planos)$/ }).click()
    const maxCheckout = dialog.getByRole('button', { name: /^(Continue with card|Continuar com cartão).*119/ })
    await maxCheckout.waitFor()
    const lite = dialog.getByRole('button', { name: /^Lite\s*(Limited|Limitado)/ })
    const max = dialog.getByRole('button', { name: /^Max\s*(Recommended|Recomendado)/ })
    await lite.waitFor()
    expect(await max.getAttribute('aria-pressed')).toBe('true')
    await dialog.getByRole('button', { name: /^Pro / }).waitFor()
    await dialog.getByRole('button', { name: /^Ultra / }).waitFor()
    expect(await dialog.textContent()).toContain('USD')
    expect(await dialog.getByRole('button', { name: /Pix/ }).count()).toBe(0)
    expect(quotedPlans.at(-1)).toBe(MAX)
    expect(writes).toBe(0)
    await compareOrRefreshGolden(join(expected, 'offer.expected.md'), await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), mode)
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 960 })
        const box = await dialog.boundingBox()
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({ path: join(artifacts, `offer-${theme}-${width}.png`), animations: 'disabled' })
      }
    }
    await lite.click()
    await dialog.getByRole('button', { name: /^(Continue with card|Continuar com cartão).*20/ }).waitFor()
    expect(quotedPlans.at(-1)).toBe(LITE)
    expect(writes).toBe(0)
    await dialog.getByRole('button', { name: /^Pro / }).click()
    await dialog.getByText(/4242/).waitFor()
    expect(savedCardReads).toBe(1)
    expect(quotedPlans.at(-1)).toBe(PLAN)
    await max.click()
    await maxCheckout.waitFor()
    expect(quotedPlans.at(-1)).toBe(MAX)
    expect(writes).toBe(0)
    await maxCheckout.click()
    await expect.poll(() => writes).toBe(1)
    await page.reload({ waitUntil: 'load' })
    await page.getByRole('dialog').waitFor()
    await page.getByRole('button', { name: /^(Reopen payment|Retomar pagamento)$/ }).waitFor()
    expect(writes).toBe(1)
    completed = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    expect(writes).toBe(1)
    await expect.poll(() => finalAttemptObserved).toBe(true)
    await writeFile(join(artifacts, 'sanitized-attempt.json'), JSON.stringify({
      fixture: true, realPayment: false, attemptId: ATTEMPT, finalAttemptStatus: 'succeeded', checkoutWrites: writes,
    }, null, 2) + '\n')
    console.info('Trial QA artifacts:', artifacts)
  } catch (error) {
    failure = error
    if (page && !page.isClosed()) await Promise.allSettled([
      page.screenshot({ path: join(artifacts, 'failure.png'), animations: 'disabled' }),
      page.locator('body').ariaSnapshot().then(aria => writeFile(join(artifacts, 'failure.aria.txt'), aria)),
    ])
    console.info('Trial QA failure artifacts:', artifacts)
    throw error
  } finally {
    const failures: unknown[] = []
    for (const close of cleanup.reverse()) { try { await close() } catch (error) { failures.push(error) } }
    if (failures.length) throw new AggregateError(failure === undefined ? failures : [failure, ...failures], 'Trial fixture cleanup failed')
  }
})
