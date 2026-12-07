import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ComposerBlockRegistry } from '../src/client/input/blocks.ts'

const SESSION = 'blocked-session' as SessionId

describe('ComposerBlockRegistry', () => {
  it('keeps separate ownership for a send block and a full composer lock', () => {
    const registry = new ComposerBlockRegistry()
    const trial = Symbol('trial')
    const store = registry.storeFor(SESSION)
    registry.set(SESSION, { reason: 'trial balance', sendOnly: true }, trial)
    expect(store.getSnapshot()).toEqual({ reason: 'trial balance', sendOnly: true })
    registry.set(SESSION, { reason: 'select a model first' })
    expect(store.getSnapshot()).toEqual({ reason: 'select a model first' })
    registry.set(SESSION, undefined)
    expect(store.getSnapshot()).toEqual({ reason: 'trial balance', sendOnly: true })
    registry.set(SESSION, undefined, trial)
    expect(store.getSnapshot()).toBeUndefined()
  })

  it('republishes only when the copy changes', () => {
    const registry = new ComposerBlockRegistry()
    const listener = vi.fn()
    const store = registry.storeFor(SESSION)
    store.subscribe(listener)

    registry.set(SESSION, { reason: 'select a model first' })
    expect(store.getSnapshot()).toEqual({ reason: 'select a model first' })
    expect(listener).toHaveBeenCalledTimes(1)

    // Identical copy: no publication at all.
    registry.set(SESSION, { reason: 'select a model first' })
    expect(listener).toHaveBeenCalledTimes(1)

    registry.set(SESSION, undefined)
    expect(store.getSnapshot()).toBeUndefined()

    registry.forget(SESSION)
    expect(registry.storeFor(SESSION).getSnapshot()).toBeUndefined()
  })
})
