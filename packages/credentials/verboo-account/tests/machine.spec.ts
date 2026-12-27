/** The engine on a customer's server has a permanent session and no credential. */
import { release } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type { AccountBonusOrderId, AccountUserId, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import LlmRuntime from '@deepseek-ai/dsh-llm'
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

it('is what the shipped entry mounts in machine mode, with the plan models and without the credits ones', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('credentials', {} as never)
  ctx.provide('authorization', {} as never)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(AccountProduct, {
    machine: true, apiOrigin: 'http://127.0.0.1:1', routerBaseURL: 'http://127.0.0.1:1/v1', allowLoopbackHttp: true,
  })
  expect(ctx.deepseekAccount).toBeInstanceOf(MachineAccount)
  const providers = ctx.llm.listProviders().map(({ id }) => id)
  expect(providers).toContain('deepseek-account')
  expect(providers).not.toContain(AccountProduct.CREDITS_PROVIDER)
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
