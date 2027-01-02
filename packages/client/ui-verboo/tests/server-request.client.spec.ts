// @vitest-environment jsdom
/** A request of a conversation on a server waits in place of its message field until someone answers it. */
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createScope, scopeOf } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ServerRequest, ServerRequestOutcome } from '@deepseek-ai/dsh-browser-use-verboo-server/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { showServerRequests, type PendingServerRequest } from '../src/client/server-request.ts'

const talk = 'talk' as SessionId
const request: ServerRequest = { kind: 'page', step: 'captcha', message: 'Resolva o captcha' }

type Answer = Promise<ServerRequestOutcome | null>
type Listener = (this: Context, event: { request: ServerRequest; signal?: AbortSignal }, next: () => Answer) => Answer
interface Entry {
  select(props: { pendingInteraction: unknown }): PendingServerRequest | null
  inject(sessionId: SessionId): { saveSecret(item: object): Promise<unknown>; showPage(): void }
}

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const pending = new Map<PendingServerRequest, () => Promise<void>>()
  const answerVaultRequest = vi.fn(async () => ({ ok: true, value: { ok: true, data: null } }))
  let listener: Listener | undefined
  let entry: Entry | undefined
  ctx.provide('remote', { verboo: { answerVaultRequest }, $on: (_event: string, one: Listener) => { listener = one; return () => {} } } as never)
  ctx.provide('sessions', { scopeOf } as never)
  ctx.provide('slots', { inject: (_name: string, mount: () => void) => { mount() }, register: (one: Entry) => { entry = one; return () => {} } } as never)
  ctx.provide('uiSession', {
    registerPendingInteraction: (precedence: (one: PendingServerRequest) => number) => (
      one: PendingServerRequest, delegate: () => Promise<void>,
    ) => {
      expect(precedence(one)).toBe(1)
      pending.set(one, delegate)
      return () => { pending.delete(one) }
    },
  } as never)
  await ctx.plugin({ apply: showServerRequests })
  if (listener === undefined || entry === undefined) throw new Error('nothing was registered')
  const scope = createScope(ctx, talk).ctx
  const ask = (signal?: AbortSignal, own: Context = scope) => (
    listener!.call(own, { request, ...signal === undefined ? {} : { signal } }, async () => null)
  )
  const open = () => [...pending.keys()]
  return { ctx, entry, answerVaultRequest, ask, open, release: () => [...pending.values()].map(run => run()) }
}

it('waits in the conversation that asked', async () => {
  const f = await fixture()
  const first = f.ask()
  const second = f.ask()
  const [one, two] = f.open()
  expect(one).toMatchObject({ kind: 'server-request', sessionId: talk, request })
  expect(one?.key).not.toBe(two?.key)
  expect(f.entry.select({ pendingInteraction: one })).toBe(one)
  expect(f.entry.select({ pendingInteraction: { kind: 'approval' } })).toBeNull()
  expect(f.entry.select({ pendingInteraction: undefined })).toBeNull()
  one?.answer('done')
  two?.answer('declined')
  expect(await Promise.all([first, second])).toEqual(['done', 'declined'])
  expect(f.open()).toEqual([])
})

it('ends with the wait of the assistant, and is left to others when this window closes', async () => {
  const f = await fixture()
  const stop = new AbortController()
  const first = f.ask(stop.signal)
  stop.abort()
  expect(await first).toBeNull()
  expect(await f.ask(stop.signal)).toBeNull()
  const last = f.ask(new AbortController().signal)
  await Promise.all(f.release())
  expect(await last).toBeNull()
  expect(f.open()).toEqual([])
  // Another application of the same account has this conversation.
  expect(await f.ask(undefined, f.ctx)).toBeNull()
})

it('saves the secret on the server of the conversation and shows its page', async () => {
  const f = await fixture()
  const actions = f.entry.inject(talk)
  expect(await actions.saveSecret({ kind: 'key' })).toEqual({ ok: true, data: null })
  expect(f.answerVaultRequest).toHaveBeenCalledWith(talk, { kind: 'key' })
  actions.showPage()
  const show = vi.fn()
  f.ctx.provide('serverBrowserPanel', { show })
  actions.showPage()
  expect(show).toHaveBeenCalledExactlyOnceWith(talk)
})
