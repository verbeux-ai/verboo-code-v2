/** The engine on a customer's server has a permanent session and no credential. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { release } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type { AccountBonusOrderId, AccountUserId, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import * as AccountProduct from '../src/index.ts'
import { MachineAccount } from '../src/machine.ts'

async function machine() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MachineAccount, {
    machine: true, apiOrigin: 'http://127.0.0.1:8077', routerBaseURL: 'http://127.0.0.1:8077/v1', allowLoopbackHttp: true,
  })
  return ctx.deepseekAccount
}
const client = { version: '1', locale: 'en', timezoneOffsetSeconds: 0 }

it('is always signed in and offers no account action', async () => {
  const account = await machine()
  const state = await account.getState()
  expect(state).toMatchObject({ status: 'credential-stored', attempt: null })
  await expect(account.startSignIn(client, 'http://127.0.0.1:3080', 'web')).resolves.toEqual(state)
  await expect(account.cancelSignIn('attempt' as SignInAttemptId)).resolves.toEqual(state)
  await expect(account.signOut(client)).resolves.toEqual(state)
  await expect(account.getProfile(client)).resolves.toEqual({ status: 'ready', value: { id: null, name: null, contact: null } })
  await expect(account.getBalance(client)).resolves.toEqual({ status: 'failed' })
  await expect(account.getUnnotifiedBonuses(client)).resolves.toBeNull()
  await expect(account.ackBonusNotified('owner' as AccountUserId, 'bonus' as AccountBonusOrderId, client)).resolves.toBe(false)
  await expect(account.getDeviceIdentity()).resolves.toEqual({ osVersion: release() })
})

it('gives its placeholder to the local model proxy only and keeps it after a refusal', async () => {
  const account = await machine()
  await expect(account.resolveToken('http://127.0.0.1:8077/v1/chat/completions')).resolves.toBe('machine')
  await expect(account.resolveToken('https://code.verboo.ai/router/v1/models')).resolves.toBeUndefined()
  await account.rejectToken('machine')
  await expect(account.resolveToken('http://127.0.0.1:8077/v1/models')).resolves.toBe('machine')
  await expect(account.getPlatformSession()).resolves.toEqual({
    origin: 'http://127.0.0.1:8077', token: 'machine', userId: null, sessionId: 'machine',
  })
})

it('pays with the credits of its owner through the proxy, which alone has the key', async () => {
  const model = {
    id: 'paid', name: 'Paid', contextWindow: 65_536, inputUsdPerMillion: '1', cachedInputUsdPerMillion: '0.1', outputUsdPerMillion: '2',
  }
  const seen: string[] = []
  let balanceUsd = '0'
  let status = 200
  const server = createServer((req, res) => {
    req.resume()
    seen.push(`${req.method} ${req.url} ${req.headers.authorization}`)
    if (req.url === '/api/me/token-wallet') res.end(JSON.stringify({ data: { balanceUsd } }))
    else if (req.url === '/api/me/token-wallet/token-models') res.end(JSON.stringify({ data: [model] }))
    else if (status !== 200) res.writeHead(status).end('{}')
    else {
      const chunk = { id: 'x', object: 'chat.completion.chunk', created: 1, model: 'paid' }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
        .end(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { content: 'paid reply' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
    }
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => { server.closeAllConnections(); server.close() })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('credentials', {} as never)
  ctx.provide('authorization', {} as never)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(AccountProduct, { machine: true, apiOrigin: origin, routerBaseURL: `${origin}/v1`, allowLoopbackHttp: true })
  expect(ctx.deepseekAccount).toBeInstanceOf(MachineAccount)
  expect(ctx.llm.listProviders().map(({ id }) => id)).toContain('deepseek-account')
  const offered = async () => (await ctx.llm.listModels(AccountProduct.CREDITS_PROVIDER)).map(({ id }) => id)
  const ask = async () => {
    const chunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream({ provider: AccountProduct.CREDITS_PROVIDER, model: 'paid', messages: [] })) chunks.push(chunk)
    return chunks
  }

  await expect(offered()).resolves.toEqual([])
  // Credits added on the computer reach the server without waiting for the catalog to age.
  balanceUsd = '5'
  await expect(offered()).resolves.toEqual(['paid'])
  seen.length = 0
  await expect(offered()).resolves.toEqual(['paid'])
  await expect(ask()).resolves.toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'paid reply' }))
  expect(seen).toEqual(['POST /credits/v1/chat/completions Bearer machine'])

  const refusals = { 401: 'VERBOO_CREDITS_KEY_REJECTED', 402: 'VERBOO_CREDITS_BALANCE', 428: 'VERBOO_CREDITS_TERMS' }
  for (const [code, failure] of Object.entries(refusals)) {
    status = Number(code)
    seen.length = 0
    expect((await ask()).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: failure } } })
    // The proxy forgets a refused key, so the same message is worth one more try.
    expect(seen).toHaveLength(status === 401 ? 2 : 1)
  }
})

it('reports one unchanging state until the observer leaves', async () => {
  const account = await machine()
  const left = new AbortController()
  const seen: string[] = []
  const watching = (async () => { for await (const state of account.watch(left.signal)) seen.push(state.status) })()
  await expect.poll(() => seen).toEqual(['credential-stored'])
  left.abort()
  await watching
  for await (const state of account.watch(left.signal)) seen.push(state.status)
  expect(seen).toEqual(['credential-stored'])
})
