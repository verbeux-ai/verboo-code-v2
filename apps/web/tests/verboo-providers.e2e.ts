/**
 * Browser coverage for Connections → Providers over the shipped Verboo profile:
 * one row for each provider, in both themes and at narrow widths. A loopback
 * double answers for the product API.
 */
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { saveFailureShot } from './support.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ARTIFACTS = process.env.PROVIDERS_QA_DIR ?? join(tmpdir(), 'verboo-providers-qa')
const ACCOUNT = '00000000-0000-4000-8000-000000000004'

/** Loopback product API without connections, plans, or usage. */
async function productDouble() {
  const server = createServer((req, res) => {
    const data = req.url?.startsWith('/api/me/connections') ? { available: false, toolkits: [], accounts: [] } : []
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data }))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Loopback API did not start')
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

describe.skipIf(webSnapshotMode() === 'record')('Verboo providers in the built application', () => {
  let double: Awaited<ReturnType<typeof productDouble>>
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let directory: string

  beforeAll(async () => {
    double = await productDouble()
    directory = await mkdtemp(join(tmpdir(), 'verboo-providers-browser-'))
    await mkdir(ARTIFACTS, { recursive: true })
    const fixture = (path: string) => JSON.stringify(fileURLToPath(new URL(`./fixtures/${path}`, import.meta.url)))
    const origin = JSON.stringify(double.origin)
    const overlay = join(directory, 'providers.patch.yml')
    await writeFile(overlay, `- id: verboo-account
  disabled: true
- id: verboo-product
  config:
    apiOrigin: ${origin}
    routerBaseURL: ${JSON.stringify(double.origin + '/router/v1')}
    allowLoopbackHttp: true
- id: agent-default-model
  config:
    provider: deepseek-account
    model: unlimited/deepseek-v4-flash
- insert:
    - id: providers-fixture-account
      name: ${fixture('verboo-stamina/account.mjs')}
      config:
        accountId: ${ACCOUNT}
        apiOrigin: ${origin}
`)
    scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(ROOT, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      replayFixture: join(ROOT, 'apps/web/tests/fixtures/model-badge/session.v4.jsonl'),
      replayProvidersOnly: true,
      replayProviders: [
        { id: 'deepseek-account', name: 'Verboo Code fixture', models: [{ id: 'unlimited/deepseek-v4-flash', name: 'Fixture model', contextWindow: 128000 }] },
        { id: 'deepseek-official', name: 'Recorded fixture provider', models: [{ id: 'deepseek-v4-flash', name: 'Recorded fixture model', contextWindow: 128000 }] },
      ],
      extraOverlayPath: [join(ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml'), overlay],
    })
    browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' })
    page.setDefaultTimeout(15_000)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load', timeout: 45_000 })
    await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await double?.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  it('lists each provider in its own row of the Providers tab', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-verboo-providers'))
    await page.getByRole('button', { name: 'Connections', exact: true }).first().click()
    await page.getByRole('button', { name: 'Providers', exact: true }).click()
    const chatGpt = page.getByRole('group', { name: 'ChatGPT', exact: true })
    await chatGpt.getByText('Disconnected', { exact: true }).waitFor()
    expect(await page.locator('[data-verboo-provider]').evaluateAll(rows => rows.map(row => row.getAttribute('data-verboo-provider'))))
      .toEqual(['chatgpt'])
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 })
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
        await page.screenshot({ path: join(ARTIFACTS, `providers-${theme}-${width}.png`), animations: 'disabled' })
      }
    }
  })
})
