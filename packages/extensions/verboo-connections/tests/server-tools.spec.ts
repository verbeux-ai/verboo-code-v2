import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import type { VerbooProduct } from '@deepseek-ai/dsh-api-verboo-product'
import type { CloudServer, CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import * as ServerTools from '../src/server-tools.ts'

const contexts: Context[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const shop: CloudServer = {
  id: '00000000-0000-4000-8000-000000000501' as CloudServerId, name: 'Loja <b>', status: 'running', address: '203.0.113.7',
  plan: { name: 'Start', vcpu: 2, memoryGb: 3, diskGb: 30 }, expiresAt: '2027-01-24T12:00:00Z', renewable: true,
}
const lab: CloudServer = { ...shop, id: '00000000-0000-4000-8000-000000000502' as CloudServerId, name: '<>', status: 'stopped', address: null, plan: null }

async function mount(servers: CloudServer[] = [shop]) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const agentBilling = vi.fn().mockResolvedValue({ ok: true, data: {
    isCurrent: async () => true,
    watchOwner: (signal: AbortSignal) => new Promise((resolve) => { signal.addEventListener('abort', () => { resolve(false) }, { once: true }) }),
  } })
  const getServers = vi.fn<VerbooProduct['getServers']>().mockResolvedValue({ ok: true, data: { enabled: true, canBuy: false, waiting: 0, servers } })
  const controlServer = vi.fn<VerbooProduct['controlServer']>().mockResolvedValue({ ok: true, data: null })
  const hasServers = vi.fn<VerbooProduct['hasServers']>().mockResolvedValue(true)
  ctx.provide('verbooProduct', { agentBilling, getServers, controlServer, hasServers } as never)
  const approval = vi.fn<ApprovalService['request']>().mockResolvedValue('allowed-once')
  const access = { approval: 'ask', mode: 'workspace-write' }
  ctx.provide('approval', { request: approval, overrideOf: () => access.approval } as never)
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: access.mode }) } as never)
  await ctx.plugin(ServerTools, 10_000).await()
  const run = async (args: Record<string, unknown>) => {
    const definition = ctx.tools.get('vps')
    if (definition === undefined) throw new Error('Missing vps')
    return definition.execute(args, {
      callId: 'call-test', rootCallId: 'call-root', token: 'token-test', name: 'vps', arguments: args,
      agent: { session: { append: () => undefined } }, signal: new AbortController().signal,
    } as never)
  }
  return { ctx, run, agentBilling, getServers, controlServer, hasServers, approval, access }
}

describe('server tool', () => {
  it('is offered only while the account is known to have a server', async () => {
    const f = await mount()
    const offered = async () => {
      const tools = await f.ctx.tools.resolve({ agent: undefined, modelSelection: {}, signal: new AbortController().signal } as never)
      const names = [...tools.view(undefined).keys()]
      tools.dispose()
      return names
    }
    expect(await offered()).toContain('vps')
    f.hasServers.mockResolvedValueOnce(false)
    expect(await offered()).not.toContain('vps')
    f.hasServers.mockRejectedValueOnce(new Error('account storage unavailable'))
    expect(await offered()).not.toContain('vps')
  })

  it('lists servers with names reduced to plain labels, without asking', async () => {
    const f = await mount([shop, lab])
    expect(await f.run({ action: 'status' })).toEqual({ ok: true, truncated: false, servers: [
      { serverId: shop.id, name: 'Loja b', status: 'running', address: '203.0.113.7', plan: shop.plan, paidUntil: shop.expiresAt },
      { serverId: lab.id, name: 'VPS', status: 'stopped', address: null, plan: null, paidUntil: lab.expiresAt },
    ] })
    expect(f.approval).not.toHaveBeenCalled()
  })

  it('starts the only server without a prompt', async () => {
    const f = await mount([lab])
    expect(await f.run({ action: 'start' })).toMatchObject({ ok: true, queued: 'start' })
    expect(f.controlServer).toHaveBeenCalledExactlyOnceWith(lab.id, 'start', null, expect.any(AbortSignal))
    expect(f.approval).not.toHaveBeenCalled()
  })

  it.each([
    ['stop', null, /Desligar «Loja b» \(203\.0\.113\.7\)/], ['restart', null, /Reiniciar «Loja b»/],
    ['reinstall', shop.name, /será apagado para sempre/],
  ])('confirms %s with its consequence before sending it', async (action, name, text) => {
    const f = await mount([shop, lab])
    expect(await f.run({ action, serverId: shop.id })).toMatchObject({ ok: true, queued: action })
    expect(f.approval.mock.calls[0]![0].displayReason?.pt).toMatch(text)
    expect(f.controlServer).toHaveBeenCalledExactlyOnceWith(shop.id, action, name, expect.any(AbortSignal))
  })

  it('stops and restarts without a prompt under full access, but never erases', async () => {
    const f = await mount()
    f.access.approval = 'never'
    f.access.mode = 'danger-full-access'
    for (const action of ['stop', 'restart']) expect(await f.run({ action })).toMatchObject({ ok: true, queued: action })
    expect(await f.run({ action: 'reinstall' })).toEqual({ ok: false, code: 'confirm_on_servers_page' })
    expect(f.approval).not.toHaveBeenCalled()
    expect(f.controlServer).toHaveBeenCalledTimes(2)
  })

  it('still asks when prompts are off without full access', async () => {
    const f = await mount()
    f.access.approval = 'never'
    f.approval.mockResolvedValueOnce('rejected')
    expect(await f.run({ action: 'stop' })).toEqual({ ok: false, code: 'not_approved' })
    expect(f.controlServer).not.toHaveBeenCalled()
  })

  it('names a server that has no address yet', async () => {
    const f = await mount([lab])
    await f.run({ action: 'reinstall' })
    expect(f.approval.mock.calls[0]![0].reason).toMatch(/^Erase and reinstall «VPS»\? /)
  })

  it('sends nothing when the user declines or the confirmation expires', async () => {
    const f = await mount()
    f.approval.mockResolvedValueOnce('rejected')
    expect(await f.run({ action: 'reinstall' })).toEqual({ ok: false, code: 'not_approved' })
    vi.useFakeTimers()
    f.approval.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 10_000)
      return 'allowed-once'
    })
    expect(await f.run({ action: 'reinstall' })).toEqual({ ok: false, code: 'confirmation_expired' })
    expect(f.controlServer).not.toHaveBeenCalled()
  })

  it('never guesses between servers and rejects unknown or unfinished ones', async () => {
    const f = await mount([shop, lab])
    expect(await f.run({ action: 'stop' })).toMatchObject({ ok: false, code: 'server_required', servers: [{ serverId: shop.id }, { serverId: lab.id }] })
    expect(await f.run({ action: 'stop', serverId: 'other' })).toEqual({ ok: false, code: 'not_found' })
    const none = await mount([])
    expect(await none.run({ action: 'start' })).toEqual({ ok: false, code: 'not_found' })
    const creating = await mount([{ ...shop, status: 'creating' }])
    expect(await creating.run({ action: 'restart' })).toMatchObject({ ok: false, code: 'server_not_ready' })
    for (const mounted of [f, none, creating]) expect(mounted.controlServer).not.toHaveBeenCalled()
  })

  it('returns only safe codes from account, read and command failures', async () => {
    const f = await mount()
    f.controlServer.mockResolvedValueOnce({ ok: false, code: 'request_failed' })
    expect(await f.run({ action: 'start' })).toEqual({ ok: false, code: 'request_failed' })
    f.getServers.mockResolvedValueOnce({ ok: false, code: 'unavailable' })
    expect(await f.run({ action: 'status' })).toEqual({ ok: false, code: 'unavailable' })
    f.agentBilling.mockResolvedValueOnce({ ok: false, code: 'signed_out' })
    expect(await f.run({ action: 'status' })).toEqual({ ok: false, code: 'signed_out' })
  })

  it('renders its result as text', async () => {
    const f = await mount()
    expect(f.ctx.tools.get('vps')?.output?.render({}, { ok: true })).toEqual([{ type: 'text', text: '{"ok":true}' }])
  })
})
