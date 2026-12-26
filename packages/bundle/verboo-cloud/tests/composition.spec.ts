/** The server composition mounts its own providers and keeps the account service out of reach. */
import { readFileSync } from 'node:fs'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as CloudBundle from '../src/index.ts'

const read = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const patch = read('cordis.patch.yml')
/** Top-level rows by id, each with the text it declares. */
const rows = new Map(patch.split(/^- /m).slice(1).map(row => [/^id: (\S+)/.exec(row)?.[1], row]))

it('loads the declarative server layer as a Cordis plugin', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const fiber = await ctx.plugin(CloudBundle)
  await expect(fiber.dispose()).resolves.toBeUndefined()
})

it('depends on every package it mounts', () => {
  const manifest = JSON.parse(read('package.json')) as { dependencies: Record<string, string> }
  const mounted = [...patch.matchAll(/^\s+name: '([^']+)'$/gm)].map(match => match[1]!)
  expect(mounted.length).toBeGreaterThan(0)
  for (const name of mounted) expect(manifest.dependencies).toHaveProperty([name])
})

it('sends every account request to the model proxy', () => {
  for (const id of ['verboo-account', 'verboo-product', 'verboo-product-analytics']) {
    expect(rows.get(id)).toContain('apiOrigin: !!js new URL(process.env.VERBOO_ROUTER_BASE_URL).origin')
  }
  expect(patch).not.toContain('https://')
  expect(rows.get('verboo-account')).toContain('machine: true')
})

it('replaces the providers that act on the engine itself', () => {
  for (const id of ['fs-sandbox', 'subprocess', 'sandbox']) expect(rows.get(id)).toContain('disabled: true')
})
