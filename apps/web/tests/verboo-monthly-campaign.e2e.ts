/** Exercise the production monthly-only catalog and its signed checkout through the built Plans page. */
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const accountId = '00000000-0000-4000-8000-000000000001'
const attemptId = '00000000-0000-4000-8000-000000000005'
const campaign = 'holiday-2026'
const plans = [
  { id: '00000000-0000-4000-8000-000000000002', slug: 'pro', name: 'Pro', first: 2900, renewal: 4900 },
  { id: '00000000-0000-4000-8000-000000000003', slug: 'max', name: 'Max', first: 8900, renewal: 11900 },
  { id: '00000000-0000-4000-8000-000000000004', slug: 'ultra', name: 'Ultra', first: 14900, renewal: 19900 },
]
const currency = 'usd'
const catalog = plans.map(({ id, slug, name, first, renewal }) => ({
  id, slug, name, description: name, currency, priceCents: renewal, billingInterval: 'month',
  paymentProvider: 'stripe', waitlistEnabled: false, waitlistSubscribersOnly: false,
  offers: [
    { priceCents: renewal, currency, billingInterval: 'month', paymentMethods: ['stripe'] },
    { priceCents: renewal * 10, currency, billingInterval: 'year', paymentMethods: ['stripe'] },
  ],
  campaign: { id: campaign, currency, month: { initialAmountMinor: first, renewalAmountMinor: renewal } },
}))

it('shows the monthly offer with each regular renewal and confirms only the selected campaign quote', async () => {
  const cleanup: Array<() => Promise<unknown>> = []
  const quotes: unknown[] = []
  const payments: unknown[] = []
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const [, groupId, action] = /^\/api\/me\/groups\/([^/]+)\/(purchase-options|checkout)$/.exec(url.pathname) ?? []
      const plan = plans.find(row => row.id === groupId)
      let data: unknown
      if (url.pathname === '/api/marketplace') data = catalog
      else if (url.pathname === '/api/me/subscriptions' || url.pathname === '/api/me/stamina') data = []
      else if (url.pathname === '/api/me/trial-status') data = { asOf: new Date().toISOString(), trials: [], paidGroupIds: [] }
      else if (plan && action === 'purchase-options') {
        data = { version: 1, groupId, billingInterval: url.searchParams.get('billingInterval'),
          additionalAllowed: true, recommendation: 'checkout', subscriptions: [] }
      } else if (url.pathname === '/api/me/checkout/quotes') {
        let body = ''
        for await (const chunk of req) body += String(chunk)
        const input = JSON.parse(body) as { groupId?: string }
        const quoted = plans.find(row => row.id === input.groupId)
        if (!quoted) { res.writeHead(400).end(); return }
        quotes.push(input)
        data = { available: true, campaign, groupId: quoted.id, currency, billingInterval: 'month',
          purchaseType: 'individual', offer: 'subscription', quantity: 1, quoteId: 'fixture-month-quote',
          initialAmountMinor: quoted.first, renewalAmountMinor: quoted.renewal, paymentMethods: ['card'],
          expiresAt: new Date(Date.now() + 300000).toISOString() }
      } else if (plan && action === 'checkout') {
        let body = ''
        for await (const chunk of req) body += String(chunk)
        payments.push(JSON.parse(body))
        data = { mode: 'stripe', attemptId, url: 'https://checkout.stripe.com/verboo-monthly-qa' }
      } else if (url.pathname === '/api/me/purchase-attempts/' + attemptId) {
        data = { id: attemptId, groupId: plans[1]!.id, kind: 'subscription', billingInterval: 'month',
          status: 'requires_action' }
      } else { res.writeHead(404).end(); return }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data }))
    })().catch((error: unknown) => { res.destroy(error instanceof Error ? error : new Error('Campaign fixture failed')) })
  })
  let failure: unknown
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanup.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => { resolve() })) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Campaign fixture listener missing')
    const origin = `http://127.0.0.1:${address.port}`
    const home = await mkdtemp(join(tmpdir(), 'verboo-monthly-browser-'))
    cleanup.push(() => rm(home, { recursive: true, force: true }))
    const overlay = join(home, 'campaign.patch.yml')
    await writeFile(overlay, `- id: verboo-account
  disabled: true
- id: verboo-product
  config:
    apiOrigin: ${origin}
    routerBaseURL: ${origin}/router/v1
    allowLoopbackHttp: true
- id: verboo-product-analytics
  config:
    apiOrigin: ${origin}
    routerBaseURL: ${origin}/router/v1
    allowLoopbackHttp: true
    surface: desktop
- insert:
    - id: campaign-fixture-account
      name: ${JSON.stringify(fileURLToPath(new URL('./fixtures/verboo-stamina/account.mjs', import.meta.url)))}
      config:
        accountId: ${accountId}
        apiOrigin: ${origin}
`)
    const scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(root, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      extraOverlayPath: [overlay],
    })
    cleanup.push(() => scaffold.close())
    const browser = await chromium.launch()
    cleanup.push(() => browser.close())
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, locale: 'pt-BR' })
    await context.route('https://checkout.stripe.com/**', route => route.fulfill({ body: 'Test payment page' }))
    const page = await context.newPage()
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: /^(Conta Verboo|Verboo account)$/i }).click()
    await page.getByRole('menuitem', { name: /^(Meu plano|My plan)$/ }).click()
    const view = page.locator('[data-verboo-page=plan]')
    const format = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' })
    const normalize = (text: string) => text.replace(/\s+/g, ' ')
    for (const { name, first, renewal } of plans) {
      const button = page.getByRole('button', { name: new RegExp(`^(Escolher plano|Choose plan): ${name}$`) })
      const card = view.locator('[data-current]').filter({ has: button })
      await card.waitFor()
      const text = normalize(await card.innerText())
      expect(text).toContain(normalize(format.format(first / 100)))
      expect(text).toContain(normalize(format.format(renewal / 100)))
    }
    expect(await view.getByRole('tab', { name: /Trimestral|Quarterly/ }).count()).toBe(0)
    await view.getByRole('button', { name: /^(Escolher plano|Choose plan): Max$/ }).click()
    const checkout = view.getByRole('region', { name: /Max$/ })
    const confirm = checkout.getByRole('button', { name: /^(Confirmar compra com cartão|Confirm card checkout)$/ })
    await confirm.waitFor()
    const priceReview = normalize(await checkout.innerText())
    expect(priceReview).toContain(normalize(format.format(plans[1]!.first / 100)))
    expect(priceReview).toContain(normalize(format.format(plans[1]!.renewal / 100)))
    expect(quotes).toEqual([{ purchaseType: 'individual', offer: 'subscription', groupId: plans[1]!.id,
      billingInterval: 'month', quantity: 1, paymentMethod: 'card', campaign }])
    expect(payments).toEqual([])
    await confirm.click()
    await expect.poll(() => payments).toMatchObject([{ campaign, billingInterval: 'month', checkoutQuoteId: 'fixture-month-quote' }])
  } catch (error) {
    failure = error
    throw error
  } finally {
    const failures: unknown[] = []
    for (const close of cleanup.reverse()) { try { await close() } catch (error) { failures.push(error) } }
    if (failures.length) throw new AggregateError(failure === undefined ? failures : [failure, ...failures], 'Campaign fixture cleanup failed')
  }
})
