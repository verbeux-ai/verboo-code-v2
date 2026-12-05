/** Built workspace chrome with a controlled native update carrier. */
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchWebScaffold, watchConsole } from './scaffold.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
type Presentation = { phase: 'idle' | 'downloading' | 'paused' | 'cancelled' | 'ready' | 'error'; percent: number | null }
interface CarrierFixture {
  publish(state: Presentation): void
  installs: boolean[]
  retries: number
  listeners: Set<(state: Presentation) => void>
}
type FixtureWindow = Window & typeof globalThis & { updateFixture: CarrierFixture }

describe('web e2e: Desktop update workspace chrome', () => {
  it.each(['zh-CN', 'en-US'])('reports progress and confirms a staged restart in %s', async (locale) => {
    const directory = await mkdtemp(join(tmpdir(), 'verboo-updates-'))
    const platform = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [] }))
    })
    await new Promise<void>(resolve => platform.listen(0, '127.0.0.1', resolve))
    const address = platform.address()
    if (address === null || typeof address === 'string') throw new Error('Loopback API did not start')
    const origin = `http://127.0.0.1:${address.port}`
    const overlay = join(directory, 'updates.patch.yml')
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
    - id: updates-fixture-account
      name: ${JSON.stringify(fileURLToPath(new URL('./fixtures/verboo-stamina/account.mjs', import.meta.url)))}
      config:
        accountId: 00000000-0000-4000-8000-000000000002
        apiOrigin: ${JSON.stringify(origin)}
`)
    const scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(ROOT, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      extraOverlayPath: [overlay],
    })
    try {
      const browser = await chromium.launch()
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale })
        await page.addInitScript(() => {
          let current: Presentation = { phase: 'idle', percent: null }
          const listeners = new Set<(state: Presentation) => void>()
          const fixture: CarrierFixture = {
            installs: [], retries: 0, listeners,
            publish(state) { current = state; for (const listener of listeners) listener(state) },
          }
          Object.assign(window, {
            updateFixture: fixture,
            __VERBOO_UPDATE__: {
              getState: async () => current,
              install: async (confirmed: boolean) => {
                fixture.installs.push(confirmed)
                if (!confirmed) throw new Error('update_confirmation_required')
              },
              setPaused: async (paused: boolean) => {
                fixture.publish({ ...current, phase: paused ? 'paused' : 'downloading' })
              },
              cancel: async () => { fixture.publish({ phase: 'cancelled', percent: null }) },
              retry: async () => { fixture.retries += 1 },
              subscribe(listener: (state: Presentation) => void) { listeners.add(listener); return () => listeners.delete(listener) },
            },
          })
        })
        const tripwire = watchConsole(page)
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
        await expect.poll(() => page.evaluate(() => (window as FixtureWindow).updateFixture.listeners.size)).toBe(1)
        const publish = (state: Presentation) => page.evaluate((value) => { (window as FixtureWindow).updateFixture.publish(value) }, state)
        const installs = () => page.evaluate(() => (window as FixtureWindow).updateFixture.installs)
        const zh = locale === 'zh-CN'
        const update = page.locator('[data-verboo-update]')

        await publish({ phase: 'downloading', percent: 58 })
        const progress = update.getByRole('progressbar')
        await expect.poll(() => progress.getAttribute('aria-valuenow')).toBe('58')
        await update.getByRole('button', { name: zh ? '暂停下载' : 'Pause download' }).click()
        await expect.poll(() => progress.getAttribute('aria-label')).toBe(zh ? '下载已暂停' : 'Download paused')
        await update.getByRole('button', { name: zh ? '继续下载' : 'Resume download' }).click()
        await expect.poll(() => progress.getAttribute('aria-label')).toBe(zh ? '正在下载更新' : 'Downloading update')
        await update.getByRole('button', { name: zh ? '取消下载' : 'Cancel download' }).click()
        await update.waitFor({ state: 'hidden' })

        expect(await installs()).toEqual([])
        await publish({ phase: 'ready', percent: 100 })
        const restart = zh ? '立即重启' : 'Restart now'
        await update.getByRole('button', { name: restart, exact: true }).click()
        const dialog = page.getByRole('dialog', { name: zh ? '立即重启？' : 'Restart now?' })
        await dialog.waitFor()
        expect(await installs()).toEqual([false])
        await dialog.getByRole('button', { name: restart, exact: true }).click()
        await expect.poll(installs).toEqual([false, true])

        await publish({ phase: 'error', percent: null })
        await update.getByRole('button', { name: zh ? '重试' : 'Try again', exact: true }).click()
        await expect.poll(() => page.evaluate(() => (window as FixtureWindow).updateFixture.retries)).toBe(1)
        expect(tripwire.pageErrors).toEqual([])
      } finally { await browser.close() }
    } finally {
      await scaffold.close()
      await new Promise<void>(resolve => platform.close(() => { resolve() }))
      await rm(directory, { recursive: true, force: true })
    }
  })
})
