import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as ProductSettings from '../src/index.ts'

it('loads the Host settings entry for the signed desktop profile', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(ProductSettings, { firstUseTourSeen: true })
  const defaults = ProductSettings.Config({})
  expect(defaults.minimumPaneWidth).toBe(360)
  expect([defaults.cloudRetryMs, defaults.cloudAskMs, defaults.serverBrowserAbsentMs]).toEqual([2000, 30000, 30000])
  expect(defaults.backgroundReads).toBe(3)
  expect(ProductSettings.Config.dict?.firstUseTourSeen?.meta.volatile).toBe(true)
  expect([defaults.cloudTipDismissed.get(), ProductSettings.Config.dict?.cloudTipDismissed?.meta.volatile]).toEqual([false, true])
  expect([defaults.pinnedServers.get(), ProductSettings.Config.dict?.pinnedServers?.meta.volatile]).toEqual([{}, true])
  expect(ProductSettings.Config.dict?.staminaDebug?.meta.volatile).toBe(true)
})
