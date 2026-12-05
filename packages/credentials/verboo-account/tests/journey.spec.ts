import { createHash, randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { MemoryCredentials } from '../../credentials/tests/memory.ts'
import { deploymentOf } from '../src/config.ts'
import { AccountRequestError, operation } from '../src/http.ts'
import { LoginJourney } from '../src/journey.ts'

const key = credentialKey('verboo-account', 'observations')
const contexts: Context[] = []

afterEach(async () => {
  try {
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  } finally {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  }
})

function observation(schemaVersion: 1 | 2) {
  const eventId = randomUUID()
  const journeyId = randomUUID()
  // A stored item can have formatting from an earlier release.
  const json = JSON.stringify({ journeyId, eventId, stage: 'login', outcome: 'started' }, null, 1)
  return { schemaVersion, release: 'fixture-original', json }
}

type Observation = ReturnType<typeof observation>

function queue(pending: Observation[], lost = 0): CredentialRecord {
  return { kind: 'grant', payload: { version: 1, lost, pending } }
}

async function credentials(initial: CredentialRecord) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemoryCredentials)
  await ctx.credentials.modifyRecord(key, () => Promise.resolve(initial))
  return { ctx, store: ctx.credentials }
}

function repeated(count: number, version: 1 | 2) {
  return Array.from({ length: count }, () => observation(version))
}

function bodyOf(observations: Observation[]) {
  return `{"schemaVersion":${observations[0]?.schemaVersion},"events":[${observations.map(row => row.json).join(',')}]}`
}

function accept(observations: Observation[]) {
  const receipts = observations.map((row) => {
    const item = JSON.parse(row.json) as { journeyId: string; eventId: string }
    return {
      eventId: item.eventId, journeyId: item.journeyId, clientApp: '',
      payloadSha256: createHash('sha256').update(`${row.schemaVersion}:${row.json}`).digest('hex'),
    }
  })
  return Response.json({ data: { receipts } }, { status: 202 })
}

it('keeps original event bytes across an idempotent retry and splits batches by size and version', async () => {
  const batches = [repeated(20, 1), repeated(1, 1), repeated(2, 2)]
  const { ctx, store } = await credentials(queue(batches.flat(), 2))
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 429 }))
  for (const batch of batches) fetch.mockResolvedValueOnce(accept(batch))
  vi.stubGlobal('fetch', fetch)
  new LoginJourney(ctx, deploymentOf({}))

  await vi.waitFor(async () => { expect(await store.readRecord(key)).toEqual(queue([], 2)) })
  expect(fetch.mock.calls.map(([, init]) => init?.body)).toEqual([
    bodyOf(batches[0]!), ...batches.map(bodyOf),
  ])
  for (const [url, init] of fetch.mock.calls) {
    expect(url).toBe('https://code.verboo.ai/api/journey/events')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
  }
})

it('keeps an unconfirmed observation for replay when a receipt is absent', async () => {
  const saved = queue([observation(2)])
  const { ctx, store } = await credentials(saved)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fetch = vi.fn(async () => accept([]))
  vi.stubGlobal('fetch', fetch)
  new LoginJourney(ctx, deploymentOf({}))

  await vi.waitFor(() => {
    expect(log).toHaveBeenCalledWith('[verboo-journey] collection_pending', {
      code: 'contract_error', status: undefined,
    })
  })
  expect(await store.readRecord(key)).toEqual(saved)
  expect(fetch).toHaveBeenCalledOnce()
})

it('reports a full observation queue without evicting any original event', async () => {
  const pending = repeated(1000, 1)
  const { ctx, store } = await credentials(queue(pending))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fetch = vi.fn(async () => new Response(null, { status: 422 }))
  vi.stubGlobal('fetch', fetch)
  const journey = new LoginJourney(ctx, deploymentOf({}))
  const identity = operation()
  journey.record(identity, 'failed', new AccountRequestError('unknown', 409))

  await vi.waitFor(async () => { expect(await store.readRecord(key)).toEqual(queue(pending, 1)) })
  const entry: unknown = log.mock.calls.find(([message]) => message === '[verboo-journey] collection_loss')?.[1]
  expect(typeof entry).toBe('string')
  expect(JSON.parse(String(entry))).toMatchObject({
    journeyId: identity.journeyId, operationId: identity.operationId,
    stage: 'login', outcome: 'failed', errorCode: 'unknown', httpStatus: 409,
  })
  expect(log).toHaveBeenCalledWith('[verboo-journey] collection_pending', { code: 'unknown', status: 422 })
})

it.each([
  { kind: 'api-key', key: 'fixture-incorrect-record-type' },
  { kind: 'grant', payload: { version: 3 } },
] satisfies CredentialRecord[])('leaves an unreadable $kind record in storage without posting it', async (broken) => {
  const { ctx, store } = await credentials(broken)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  new LoginJourney(ctx, deploymentOf({}))

  await vi.waitFor(() => {
    expect(log).toHaveBeenCalledWith('[verboo-journey] collection_pending', expect.objectContaining({
      code: 'contract_error',
    }))
  })
  expect(await store.readRecord(key)).toEqual(broken)
  expect(fetch).not.toHaveBeenCalled()
})

it('handles storage changing while a receipt is in flight without replacing the newer record', async () => {
  const pending = [observation(1)]
  const { ctx, store } = await credentials(queue(pending))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const response = Promise.withResolvers<Response>()
  const fetch = vi.fn<() => Promise<Response>>().mockReturnValue(response.promise)
  vi.stubGlobal('fetch', fetch)
  new LoginJourney(ctx, deploymentOf({}))

  try {
    await vi.waitFor(() => { expect(fetch).toHaveBeenCalledOnce() })
    const replacement = { kind: 'api-key', key: 'fixture-newer-record' } as const
    await store.modifyRecord(key, () => Promise.resolve(replacement))
    response.resolve(accept(pending))
    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledWith('[verboo-journey] collection_pending', {
        code: 'contract_error', status: undefined,
      })
    })
    expect(await store.readRecord(key)).toEqual(replacement)
  } finally {
    response.resolve(new Response(null, { status: 422 }))
  }
})
