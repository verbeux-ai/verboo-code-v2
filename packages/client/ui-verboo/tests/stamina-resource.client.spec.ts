// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { ResourceRegistry } from '@deepseek-ai/dsh-client-resources/src/client/resources.ts'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { StaminaStatus, PlanId } from '@deepseek-ai/dsh-api-verboo-product/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createStaminaResource, staminaAddress } from '../src/client/stamina-resource.ts'
import { createSubscriptionUsageResource, subscriptionUsageAddress } from '../src/client/subscription-usage-resource.ts'
import { createUsageWindowsResource, usageWindowsAddress } from '../src/client/usage-windows-resource.ts'

const reading: StaminaStatus = {
  groupId: '00000000-0000-4000-8000-000000000001' as PlanId, groupName: 'Unlimited',
  remainingPercent: 50, nextOutputTps: 67, recovering: false,
  fullAt: null, accountingPending: false, asOf: '2026-11-04T15:00:00Z',
}
function owner(id: string): Parameters<typeof staminaAddress>[0] {
  return {
    view: { status: 'credential-stored', credentialRevision: id as AccountCredentialRevision, attempt: null, links: { usageUrl: '', topUpUrl: '' } },
    profile: { id: id as AccountUserId, name: id, contact: null },
  }
}
let visible = 'visible'
let online = true
const releases: Array<() => void> = []
beforeEach(() => {
  vi.useFakeTimers()
  visible = 'visible'
  online = true
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible as DocumentVisibilityState)
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
})
afterEach(async () => {
  while (releases.length) releases.pop()!()
  await vi.advanceTimersByTimeAsync(0)
  vi.restoreAllMocks()
  vi.useRealTimers()
})
function fixture() {
  const account = createSnapshotStore(owner('account-a'))
  const read = vi.fn<ClientRemote['verboo']['getStamina']>().mockResolvedValue({ ok: true, value: { ok: true, data: [reading] } })
  const stamina = createStaminaResource(read, account, 2000)
  const registry = new ResourceRegistry(new Context())
  releases.push(registry.register(stamina.provider))
  const source = registry.source(staminaAddress(account.getSnapshot()))
  return { account, read, stamina, registry, source, hold: () => { releases.push(source.subscribe(() => {})) } }
}

describe('account-scoped stamina resource', () => {
  it('publishes a changed account reading to both chat subscribers', async () => {
    const f = fixture()
    const otherChat = f.registry.source(staminaAddress(f.account.getSnapshot()))
    f.hold()
    releases.push(otherChat.subscribe(() => {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(f.read).toHaveBeenCalledOnce()
    const decreased = { ...reading, remainingPercent: 35 }
    f.read.mockResolvedValueOnce({ ok: true, value: { ok: true, data: [decreased] } })
    await vi.advanceTimersByTimeAsync(2000)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'live', value: [decreased] })
    expect(otherChat.getSnapshot()).toMatchObject({ status: 'live', value: [decreased] })
  })
  it('shares one in-flight read between the composer and My plan', async () => {
    const f = fixture()
    const pending = Promise.withResolvers<Awaited<ReturnType<ClientRemote['verboo']['getStamina']>>>()
    f.read.mockReturnValueOnce(pending.promise)
    f.hold()
    f.hold()
    f.stamina.refresh()
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.read).toHaveBeenCalledOnce()
    pending.resolve({ ok: true, value: { ok: true, data: [reading] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'live', value: [reading] })
  })
  it('retains the last valid reading during failure and clears the notice after recovery', async () => {
    const f = fixture()
    f.hold()
    await vi.advanceTimersByTimeAsync(0)
    f.read.mockResolvedValueOnce({ ok: true, value: { ok: false, code: 'unavailable' } })
    await vi.advanceTimersByTimeAsync(2000)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'failed', value: [reading] })
    f.stamina.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'live', value: [reading], failure: undefined })
  })
  it('preserves the last reading through rejected calls and Host protocol failures', async () => {
    const f = fixture()
    f.hold()
    await vi.advanceTimersByTimeAsync(0)
    f.read.mockRejectedValueOnce(new Error('unstructured read failure'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(f.source.getSnapshot()).toMatchObject({
      status: 'failed', value: [reading], failure: { details: { reason: 'contract_error' } },
    })
    const transport = new RemoteError('verboo/stamina-unavailable', 'Host disconnected', { reason: 'offline' })
    f.read.mockResolvedValueOnce({ ok: false, error: transport })
    f.stamina.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'failed', value: [reading], failure: transport })
    await vi.advanceTimersByTimeAsync(2000)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'live', value: [reading], failure: undefined })
  })
  it('hides a disabled selection instead of treating it as full stamina', async () => {
    const f = fixture()
    f.read.mockResolvedValue({ ok: true, value: { ok: true, data: [] } })
    f.hold()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'live', value: [] })
  })
  it('stops reads while hidden or offline and resumes when visible and online', async () => {
    const f = fixture()
    visible = 'hidden'
    f.hold()
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.read).not.toHaveBeenCalled()
    visible = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(f.read).toHaveBeenCalledOnce()
    online = false
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.source.getSnapshot()).toMatchObject({ status: 'failed', value: [reading], failure: { details: { reason: 'offline' } } })
    online = true
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(f.read).toHaveBeenCalledTimes(2)
    expect(f.source.getSnapshot().status).toBe('live')
  })
  it.each(['resolved', 'rejected'] as const)('discards a read that %s while hidden and resumes on visibility', async (result) => {
    const f = fixture()
    const pending = Promise.withResolvers<Awaited<ReturnType<ClientRemote['verboo']['getStamina']>>>()
    f.read.mockReturnValueOnce(pending.promise)
    f.hold()
    await vi.advanceTimersByTimeAsync(0)
    const signal = f.read.mock.calls[0]?.[0]
    visible = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(signal?.aborted).toBe(true)
    if (result === 'resolved') {
      pending.resolve({ ok: true, value: { ok: true, data: [{ ...reading, remainingPercent: 5 }] } })
    } else {
      pending.reject(new Error('hidden read interrupted'))
    }
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.source.getSnapshot().value).toBeUndefined()
    expect(f.source.getSnapshot().failure).toBeUndefined()
    expect(f.read).toHaveBeenCalledOnce()
    visible = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(f.source.getSnapshot()).toMatchObject({ status: 'live', value: [reading] })
  })

  it('ignores unchanged identity updates and a read rejected after the identity changes', async () => {
    const f = fixture()
    const pending = Promise.withResolvers<Awaited<ReturnType<ClientRemote['verboo']['getStamina']>>>()
    f.read.mockReturnValueOnce(pending.promise)
    f.hold()
    await vi.advanceTimersByTimeAsync(0)
    const signal = f.read.mock.calls[0]?.[0]
    f.account.set(owner('account-a'))
    expect(signal?.aborted).toBe(false)
    f.account.set(owner('account-b'))
    expect(signal?.aborted).toBe(true)
    pending.reject(new Error('old account read interrupted'))
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.source.getSnapshot().value).toBeUndefined()
    expect(f.source.getSnapshot().failure).toBeUndefined()
  })
  it('aborts and discards an earlier account response before opening the next account', async () => {
    const f = fixture()
    const pending = Promise.withResolvers<Awaited<ReturnType<ClientRemote['verboo']['getStamina']>>>()
    f.read.mockReturnValueOnce(pending.promise)
    f.hold()
    await vi.advanceTimersByTimeAsync(0)
    const oldSignal = f.read.mock.calls[0]![0]
    f.account.set(owner('account-b'))
    expect(oldSignal!.aborted).toBe(true)
    const next = f.registry.source(staminaAddress(f.account.getSnapshot()))
    expect(next.getSnapshot().value).toBeUndefined()
    pending.resolve({ ok: true, value: { ok: true, data: [reading] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(f.source.getSnapshot().value).toBeUndefined()
    releases.push(next.subscribe(() => {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(next.getSnapshot()).toMatchObject({ status: 'live', value: [reading] })
  })
  it('cancels pending reads and releases timers on plugin unload', async () => {
    const f = fixture()
    const entered = Promise.withResolvers<undefined>()
    f.read.mockImplementationOnce(signal => new Promise((resolve) => {
      signal!.addEventListener('abort', () => { resolve({ ok: true, value: { ok: false, code: 'account_changed' } }) }, { once: true })
      entered.resolve(undefined)
    }))
    f.hold()
    await entered.promise
    while (releases.length) releases.pop()!()
    expect(f.read.mock.calls[0]![0]!.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(10000)
    f.stamina.refresh()
    window.dispatchEvent(new Event('online'))
    expect(f.read).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect(f.source.getSnapshot().status).toBe('none')
  })
  it('never creates a resource address before account identity is known', () => {
    expect(staminaAddress({ view: null, profile: null })).toBe('')
    expect(staminaAddress({ ...owner('a'), profile: null })).toBe('')
    expect(staminaAddress({ ...owner('a'), view: { ...owner('a').view!, status: 'signed-out' } })).toBe('')
  })
})

describe('account-scoped plan allowance', () => {
  it('shows the last reading through offline and Host failures and resumes for the same account', async () => {
    const account = createSnapshotStore(owner('account-a'))
    const read = vi.fn<ClientRemote['verboo']['getUsageWindows']>().mockResolvedValue({
      ok: true, value: { ok: true, data: [] },
    })
    const resource = createUsageWindowsResource(read, account, 2000)
    const registry = new ResourceRegistry(new Context())
    releases.push(registry.register(resource.provider))
    const source = registry.source(usageWindowsAddress(account.getSnapshot()))
    releases.push(source.subscribe(() => {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toMatchObject({ status: 'live', value: [] })
    const connection = new RemoteError('verboo/usage-windows-unavailable', 'Disconnected', { reason: 'offline' })
    for (const [next, reason] of [
      [{ ok: true, value: { ok: false, code: 'unavailable' } }, 'unavailable'],
      [{ ok: false, error: connection }, 'offline'],
    ] as const) {
      read.mockResolvedValueOnce(next)
      resource.refresh()
      await vi.advanceTimersByTimeAsync(0)
      expect(source.getSnapshot()).toMatchObject({ status: 'failed', value: [], failure: { details: { reason } } })
    }
    read.mockRejectedValueOnce(new Error('incomplete reply'))
    resource.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toMatchObject({ status: 'failed', value: [], failure: { details: { reason: 'contract_error' } } })
    online = false
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(10000)
    expect(read).toHaveBeenCalledTimes(4)
    expect(source.getSnapshot()).toMatchObject({ failure: { details: { reason: 'offline' } } })
    online = true
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toMatchObject({ status: 'live', value: [], failure: undefined })
    account.set(owner('account-b'))
    await vi.advanceTimersByTimeAsync(10000)
    expect(read).toHaveBeenCalledTimes(5)
    expect(registry.source(usageWindowsAddress(account.getSnapshot())).getSnapshot().value).toBeUndefined()
  })
})

describe('account-scoped external subscription usage', () => {
  it('retains the last reading through an unreported refresh and clears it on account handoff', async () => {
    const account = createSnapshotStore(owner('account-a'))
    const reading = { asOf: '2026-11-04T15:00:00Z', unlimited: false, usedPercent: 85 }
    const read = vi.fn<ClientRemote['llmOpenaiAccount']['usage']>().mockResolvedValue({ ok: true, value: reading })
    const resource = createSubscriptionUsageResource(read, account, 2000)
    const registry = new ResourceRegistry(new Context())
    releases.push(registry.register(resource.provider))
    const source = registry.source(subscriptionUsageAddress(account.getSnapshot()))
    releases.push(source.subscribe(() => {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toMatchObject({ status: 'live', value: reading })
    read.mockResolvedValueOnce({ ok: true, value: undefined })
    resource.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toMatchObject({ status: 'failed', value: reading, failure: { details: { reason: 'unreported' } } })
    const connection = new RemoteError('verboo/subscription-usage-unavailable', 'Disconnected', { reason: 'offline' })
    read.mockResolvedValueOnce({ ok: false, error: connection })
    resource.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toMatchObject({ status: 'failed', value: reading, failure: connection })
    read.mockRejectedValueOnce(new Error('incomplete reply'))
    resource.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toMatchObject({ status: 'failed', value: reading, failure: { details: { reason: 'contract_error' } } })
    online = false
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(10000)
    expect(read).toHaveBeenCalledTimes(4)
    expect(source.getSnapshot()).toMatchObject({ failure: { details: { reason: 'offline' } } })
    account.set(owner('account-b'))
    online = true
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(4)
    expect(registry.source(subscriptionUsageAddress(account.getSnapshot())).getSnapshot().value).toBeUndefined()
  })

  it.each([usageWindowsAddress, subscriptionUsageAddress])('only addresses a verified credential and profile', (address) => {
    const signedIn = owner('account/%')
    expect(address(signedIn)).toContain('/account%2F%25/account%2F%25')
    expect(address({ view: null, profile: null })).toBe('')
    const { credentialRevision: _revision, ...legacyView } = signedIn.view!
    expect(address({ view: legacyView, profile: signedIn.profile })).toBe('')
    expect(address({ view: signedIn.view, profile: null })).toBe('')
    expect(address({ view: signedIn.view, profile: { ...signedIn.profile!, id: null } })).toBe('')
  })
})
