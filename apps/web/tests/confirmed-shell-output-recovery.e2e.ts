/** Replay a Desktop recording with one real Bash call, a reasoning cutoff, and a completed text continuation. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, launchWebScaffold,
  seedSession, watchConsole, webSnapshotMode,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot, WEB_FIXTURE_TIME } from './support.ts'

const snapshotDirectory = fileURLToPath(new URL('../../../snapshots/web/confirmed-shell-output-recovery', import.meta.url))
const sessionFixture = 'session.v4.jsonl'
const seededId = 'confirmed-shell-output-recovery-e2e'
const mode = webSnapshotMode()

it.skipIf(mode === 'record')('restores a completed shell continuation without an output-limit warning', async () => {
  const recording = await readFile(join(snapshotDirectory, sessionFixture), 'utf8')
  const scaffold = await launchWebScaffold({})
  onTestFinished(() => scaffold.close())
  await seedSession(scaffold, recording, seededId, 'standard', { createdAt: WEB_FIXTURE_TIME })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  onTestFailed(() => saveFailureShot(page, seededId))
  await page.clock.setFixedTime(WEB_FIXTURE_TIME)
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const tree = page.getByRole('treeitem')
  await tree.first().click()
  await tree.nth(1).click()

  await page.getByText('O comando terminou e retornou o resultado esperado.', { exact: true }).waitFor()
  expect(await page.getByText('Output token limit reached', { exact: true }).count()).toBe(0)
  const snapshot = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
    .replaceAll(seededId, '{{seededId}}')
  await compareOrRefreshGolden(join(snapshotDirectory, 'ui.expected.md'), snapshot, mode)
  await assertFixtureInventory(snapshotDirectory, [sessionFixture, 'ui.expected.md'])
  expect(tripwire.pageErrors).toEqual([])
  expect(tripwire.warnings).toEqual([])
}, 120_000)
