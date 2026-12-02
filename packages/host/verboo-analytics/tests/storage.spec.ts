import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AnalyticsStorageStore } from '../src/storage.ts'

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'verboo-analytics-storage-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  })
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yml'), watch: false })
  return { credentials: ctx.credentials, store: new AnalyticsStorageStore(ctx.credentials) }
}

it('starts empty and keeps a legacy first-open observation when the account changes', async () => {
  const { store } = await fixture()
  expect(await store.read()).toEqual({ version: 1, activeOwner: '', contexts: [], pending: [], lost: 0 })
  const original = await store.select(undefined)
  const firstOpen = randomUUID()
  await store.update((state) => {
    delete state.installationFirstOpenEventId
    const legacyIdentity = state.contexts[0]!
    legacyIdentity.firstOpenEventId = firstOpen
  })
  const authenticated = await store.select('fixture-account')
  expect(authenticated.identity.owner).toBe('fixture-account')
  expect(authenticated.identity.firstOpenEventId).toBeNull()
  expect(authenticated.installationSecret).toBe(original.installationSecret)
  expect((await store.read()).installationFirstOpenEventId).toBe(firstOpen)
})

it('keeps stored analytics owners intact at the identity capacity', async () => {
  const { store } = await fixture()
  await store.select('fixture-existing')
  await store.update((state) => {
    const identity = state.contexts[0]!
    for (let index = 1; index < 32; index++) {
      state.contexts.push({ ...identity, owner: `fixture-account-${index}` })
    }
  })
  const previous = await store.read()
  await expect(store.select('fixture-over-capacity')).rejects.toThrow('product_analytics_context_capacity')
  expect(await store.read()).toEqual(previous)
  expect((await store.select('fixture-existing')).identity.owner).toBe('fixture-existing')
})

it('withholds an identity if the credential provider skips the mutation', async () => {
  const { store, credentials } = await fixture()
  vi.spyOn(credentials, 'modifyRecord').mockResolvedValueOnce(undefined)
  await expect(store.select('fixture-account')).rejects.toThrow('product_analytics_identity_unavailable')
  expect((await store.read()).contexts).toEqual([])
})
