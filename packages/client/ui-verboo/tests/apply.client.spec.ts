// @vitest-environment jsdom
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, onTestFinished, vi } from 'vitest'
import { bundleRoster, createClientTest, type TestClient } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountDetails, AccountUserId, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { ok, openStream } from '@deepseek-ai/dsh-remote-mock'
import type { ProductInjected } from '../src/client/contracts.ts'

const account: AccountView = {
  status: 'signed-out',
  attempt: null,
  links: { usageUrl: 'https://code.verboo.ai/pt/dashboard', topUpUrl: 'https://code.verboo.ai/pt/plans' },
}
const test = createClientTest({
  roster: bundleRoster(
    PROFILE_TEMPLATES.verboo!.bundles,
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../../apps/cli/package.json'),
    { get: (name: string) => name === 'profileContext' ? { name: 'verboo' } : undefined },
  ),
}, { mount: true })

/** Operations shared by the mounted onboarding seat and other product surfaces. */
function onboarding(client: TestClient): ProductInjected {
  const seat = client.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'verboo.onboarding')
  expect(seat).toBeDefined()
  const injected: object = seat!.inject!()
  return injected as ProductInjected
}

test('starts and cancels the first-account sign-in through the shipped client', async ({ mock, start }) => {
  const id = 'desktop-login' as SignInAttemptId
  const authorizeUrl = 'https://code.verboo.ai/oauth/authorize?state=desktop-login'
  mock.stream('account/watch', openStream([account]))
    .unary('account/startSignIn', ok({
      ...account,
      attempt: { id, phase: 'waiting-browser', authorizeUrl },
    }))
    .unary('account/cancelSignIn', ok({ ...account, attempt: { id, phase: 'cancelled' } }))

  const client = await start()
  const product = onboarding(client)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  const begin = vi.spyOn(links, 'begin').mockImplementation(() => {})
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().initialized).toBe(true) })
  product.start()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().view?.attempt?.id).toBe(id) })
  expect(begin).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => { expect(open).toHaveBeenCalledWith(authorizeUrl, { notice: false }) })

  product.cancel()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().view?.attempt?.phase).toBe('cancelled') })
  expect(mock.remote.account.cancelSignIn).toHaveBeenCalledWith(id)
}, 60_000)

test('initializes the model after a Desktop sign-in and clears account data on sign-out', async ({ mock, start }) => {
  const id = 'first-desktop-account' as SignInAttemptId
  const profile: AccountDetails['profile'] = {
    status: 'ready',
    value: { id: 'desktop-account' as AccountUserId, name: 'Desktop user', contact: null },
  }
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  mock.stream('account/watch', openStream([]))
    .unary('account/getProfile', ok(profile))
    .unary('account/signOut', ok(account))
    .unary('session/initializeDefaultModel', ok(undefined))
    .unary('verbooAnalytics/status', ok({ consent: null, pending: 0, lost: 0, failure: 'none' }))
    .unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [], catalog: [] } }))
    .unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [] } }))
    .unary('verbooMcp/list', ok({ ok: true, data: [] }))
    .unary('verboo/currentPurchase', ok({ ok: true, data: null }))
    .unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: '2026-11-05T12:00:00Z', trials: [] } }))
  const client = await start()
  const product = onboarding(client)
  await mock.streams.opened('account/watch', 1)
  await vi.waitFor(() => { expect(document.querySelector('[data-verboo-onboarding] [role="status"]')).toBeTruthy() })
  expect(document.querySelector('[data-verboo-onboarding] button')).toBeNull()
  mock.streams.push('account/watch', account)
  await vi.waitFor(() => { expect(document.querySelector('[data-verboo-onboarding] button')).toBeTruthy() })
  mock.streams.push('account/watch', { ...account, attempt: { id, phase: 'exchanging' } })
  const signedIn: AccountView = { ...account, status: 'credential-stored', attempt: { id, phase: 'succeeded' } }
  mock.streams.push('account/watch', signedIn)
  mock.streams.push('account/watch', signedIn)
  await vi.waitFor(() => {
    expect(product.hooks.product.getSnapshot()).toMatchObject({
      profile: profile.value,
      plans: { subscriptions: [], catalog: [] },
      initializingModel: false,
    })
  })
  expect(mock.remote.session.initializeDefaultModel).toHaveBeenCalledTimes(1)
  expect(mock.remote.account.getProfile).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => { expect(document.querySelector('[data-verboo-onboarding]')).toBeNull() })

  await expect(product.signOut()).resolves.toBe(true)
  expect(product.hooks.product.getSnapshot()).toMatchObject({
    view: account,
    profile: null,
    plans: null,
    connections: null,
  })
}, 60_000)
