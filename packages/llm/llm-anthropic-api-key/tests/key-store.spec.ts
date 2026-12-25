/** The key lives in one operating-system credential entry per installation. */
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import AnthropicApiKeyRoute from '../src/index.ts'
import { ApiKeyStore } from '../src/key-store.ts'

const opened = vi.hoisted(() => [] as unknown[][])
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    private value: string | null = null
    constructor(...args: unknown[]) { opened.push(args) }
    async getPassword(): Promise<string | null> { return this.value }
    async setPassword(value: string): Promise<void> { this.value = value }
    async deletePassword(): Promise<boolean> { this.value = null; return true }
  },
}))

afterEach(() => {
  opened.length = 0
  vi.unstubAllEnvs()
})

it('keeps one isolated entry per installation', async () => {
  const store = new ApiKeyStore('/home/a')
  await expect(store.read()).resolves.toBeUndefined()
  await store.write('sk-ant-api03-fixture')
  await expect(store.read()).resolves.toBe('sk-ant-api03-fixture')
  await store.remove()
  await expect(store.read()).resolves.toBeUndefined()
  await new ApiKeyStore('/home/b').read()
  expect(opened).toHaveLength(2)
  expect(opened[0]?.[0]).toBe('Verboo Code Anthropic API key')
  expect(opened[0]?.[1]).not.toBe(opened[1]?.[1])
  expect(JSON.stringify(opened)).not.toContain('/home')
})

it.each([
  ['the configured home', '/home/configured', '/home/configured'],
  ['the default home', undefined, join(homedir(), '.verboo-code')],
])('names the entry of a mounted route after %s', async (_name, configured, home) => {
  vi.stubEnv('DSH_DISABLE_OS_KEYRING', undefined)
  vi.stubEnv('DSH_HOME', configured)
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AnthropicApiKeyRoute)
    await expect(ctx.get('llmAnthropicApiKey')?.status()).resolves.toEqual({ connected: false })
    expect(opened.map(args => args[1])).toEqual([createHash('sha256').update(home).digest('hex')])
  } finally {
    await ctx.fiber.dispose()
  }
})
