/** Desktop conversation list height, scroll loading and page visibility in the built Verboo composition. */
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchWebScaffold, seedSession, selectedSessionFixture, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { expandVerbooNavigation } from './support.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const TOTAL = 70
type Update = { phase: 'idle' | 'ready'; percent: number | null }
type FixtureWindow = Window & typeof globalThis & { publishUpdate(state: Update): void }

/** Distance from the bottom of the conversation list to the bottom of the window. */
function gapBelowList(page: Page): Promise<number> {
  return page.locator('[data-verboo-navigation-scroll]').evaluate(element => Math.round(innerHeight - element.getBoundingClientRect().bottom))
}

describe.skipIf(webSnapshotMode() === 'record')('web e2e: Verboo desktop conversation list', () => {
  const platform = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [] }))
  })
  let directory: string
  let scaffold: WebScaffold

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'verboo-sidebar-scroll-'))
    await new Promise<void>(resolve => platform.listen(0, '127.0.0.1', resolve))
    const address = platform.address()
    if (address === null || typeof address === 'string') throw new Error('Loopback API did not start')
    const origin = `http://127.0.0.1:${address.port}`
    const overlay = join(directory, 'sidebar.patch.yml')
    await writeFile(overlay, `- id: verboo-account
  disabled: true
- id: ui-verboo
  config:
    firstUseTourSeen: true
- id: verboo-product
  config:
    apiOrigin: ${JSON.stringify(origin)}
    routerBaseURL: ${JSON.stringify(origin + '/router/v1')}
    allowLoopbackHttp: true
- insert:
    - id: sidebar-fixture-account
      name: ${JSON.stringify(fileURLToPath(new URL('./fixtures/verboo-stamina/account.mjs', import.meta.url)))}
      config:
        accountId: 00000000-0000-4000-8000-000000000002
        apiOrigin: ${JSON.stringify(origin)}
`)
    scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(ROOT, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      extraOverlayPath: [overlay],
    })
    const recording = await readFile(await selectedSessionFixture(join(ROOT, 'snapshots/web/turn-tail-actions/session.v4.jsonl')), 'utf8')
    for (let index = 0; index < TOTAL; index++) await seedSession(scaffold, recording, `sidebar-${index}`)
  })

  afterAll(async () => {
    await scaffold.close()
    await new Promise<void>(resolve => platform.close(() => { resolve() }))
    await rm(directory, { recursive: true, force: true })
  })

  it.each([{ name: 'Chromium', engine: chromium }, { name: 'WebKit', engine: webkit }])(
    'fills the window and loads conversations while scrolling in $name', async ({ name, engine }) => {
      const browser = await engine.launch()
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US', deviceScaleFactor: 2 })
        page.setDefaultTimeout(10000)
        await page.addInitScript(() => {
          let current: Update = { phase: 'idle', percent: null }
          const listeners = new Set<(state: Update) => void>()
          Object.assign(window, {
            __VERBOO_DESKTOP__: { framework: 'tauri', protocolVersion: 1, titlebar: 'overlay', deviceInfo: async () => undefined },
            publishUpdate(state: Update) { current = state; for (const listener of listeners) listener(state) },
            __VERBOO_UPDATE__: {
              getState: async () => current,
              subscribe(listener: (state: Update) => void) { listeners.add(listener); return () => listeners.delete(listener) },
            },
          })
        })
        const tripwire = watchConsole(page)
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
        await expandVerbooNavigation(page)
        const list = page.locator('[data-verboo-navigation-scroll]')
        const rows = list.locator('[data-verboo-session]')
        await rows.first().waitFor()
        await expect.poll(() => gapBelowList(page)).toBe(0)
        expect(await page.getByRole('button', { name: 'Show more', exact: true }).count()).toBe(0)

        // The first pages fill the scroll area without loading every conversation.
        await expect.poll(() => list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
        expect(await rows.count()).toBeLessThan(TOTAL)
        if (process.env.VERBOO_SIDEBAR_QA_DIR !== undefined) {
          await page.screenshot({ path: join(process.env.VERBOO_SIDEBAR_QA_DIR, `sidebar-${name}.png`), animations: 'disabled' })
        }
        await expect.poll(async () => {
          await list.evaluate((element) => { element.scrollTop = element.scrollHeight })
          return rows.count()
        }).toBe(TOTAL)
        // The last page extends the list below the previous scroll position.
        const last = await list.evaluate((element) => {
          element.scrollTop = element.scrollHeight
          return Array.from(element.querySelectorAll('[data-verboo-session]')).at(-1)!.getBoundingClientRect().bottom
        })
        expect(last).toBeLessThanOrEqual(900)

        // A staged update takes its own row below the list.
        await page.evaluate(() => { (window as FixtureWindow).publishUpdate({ phase: 'ready', percent: 100 }) })
        const update = page.locator('[data-verboo-update]')
        await update.waitFor()
        await expect.poll(async () => {
          const [area, dock] = await Promise.all([list.boundingBox(), update.boundingBox()])
          return area === null || dock === null ? null : [Math.round(area.y + area.height - dock.y), Math.round(dock.y + dock.height)]
        }).toEqual([0, 900])
        if (process.env.VERBOO_SIDEBAR_QA_DIR !== undefined) {
          await page.screenshot({ path: join(process.env.VERBOO_SIDEBAR_QA_DIR, `sidebar-update-${name}.png`), animations: 'disabled' })
        }

        // Pages other than the conversation keep only the rail, then restore the open list.
        const frame = page.locator('[data-desktop-rail]')
        const rail = page.locator('[data-verboo-shell] nav').first()
        const toggle = page.locator('[data-verboo-window-bar] [data-sidebar-toggle]')
        const width = () => frame.evaluate(element => Math.round(Number.parseFloat(getComputedStyle(element).gridTemplateColumns)))
        await expect.poll(() => frame.getAttribute('data-animating')).toBeNull()
        const expanded = await width()
        expect(expanded).toBeGreaterThan(52)
        const position = await list.evaluate(element => element.scrollTop)
        expect(position).toBeGreaterThan(0)
        for (const destination of ['Connections', 'Automations']) {
          await rail.getByRole('button', { name: destination, exact: true }).click()
          await expect.poll(width).toBe(52)
          expect(await page.locator('#verboo-desktop-context').isVisible()).toBe(false)
          expect(await toggle.count()).toBe(0)
          await page.keyboard.press('ControlOrMeta+B')
          if (process.env.VERBOO_SIDEBAR_QA_DIR !== undefined) {
            await page.screenshot({ path: join(process.env.VERBOO_SIDEBAR_QA_DIR, `${destination}-${name}.png`), animations: 'disabled' })
          }
        }
        await rail.getByRole('button', { name: 'Home', exact: true }).click()
        await expect.poll(width).toBe(expanded)
        await list.waitFor()
        expect(await list.evaluate(element => element.scrollTop)).toBe(position)
        expect(await toggle.getAttribute('aria-expanded')).toBe('true')
        expect(tripwire.pageErrors).toEqual([])
      } finally { await browser.close() }
    })
})
