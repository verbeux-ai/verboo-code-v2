/** Explicit patch overlays bypass bundle admission and must not import an absent native provider. */
import { readFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import Loader, { interpolate, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import { load } from 'js-yaml'
import { expect, it, vi } from 'vitest'

it.each([
  ['darwin', false, true],
  ['win32', false, true],
  ['linux', false, true],
  ['darwin', true, true],
  ['win32', true, false],
  ['linux', true, false],
])('loads the provider on %s (Desktop: %s, legacy bundle: %s)', async (platform, desktop, legacy) => {
  const patch = load(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), {
    schema: entryListSchema,
  }) as { insert: EntryOptions[] }[]
  const desktopPatch = load(await readFile(new URL('../../../../apps/desktop/tauri/desktop.patch.yml', import.meta.url), 'utf8'), {
    schema: entryListSchema,
  }) as { insert?: EntryOptions[] }[]
  const rows = [
    ...(legacy ? patch[0]!.insert : []),
    ...(desktop ? desktopPatch.flatMap(entry => entry.insert ?? []) : []),
  ]
  const ctx = new Context()
  await ctx.plugin(Loader)
  if (!ctx.loader.internal) throw new Error('Loader module importer is unavailable')
  const imported = vi.spyOn(ctx.loader.internal, 'import').mockImplementation(async (name: string) => {
    if (platform !== 'darwin' && name === '@deepseek-ai/dsh-experimental-cua-macos') {
      throw new Error('native provider is absent from this installation')
    }
    return { name, apply: () => {} }
  })
  try {
    for (const row of rows) {
      await ctx.loader.create({ ...row, disabled: Boolean(interpolate({ process: { platform, env: { VERBOO_TAURI_COMPUTER_USE: desktop ? '1' : '0' } } }, row.disabled)) })
    }
    await ctx.loader.await()
    const imports = imported.mock.calls.map(call => call[0])
    expect(imports.includes('@deepseek-ai/dsh-cua')).toBe(platform === 'darwin' && !desktop)
    expect(imports.includes('@deepseek-ai/dsh-experimental-computer-use-cua-driver-native')).toBe(desktop)
    expect(imports.filter(name => name === '@deepseek-ai/dsh-computer-use')).toHaveLength(1)
    expect(imports.includes('@deepseek-ai/dsh-experimental-cua-macos')).toBe(platform === 'darwin' && !desktop)
  } finally {
    await ctx.fiber.dispose()
    imported.mockRestore()
  }
})
