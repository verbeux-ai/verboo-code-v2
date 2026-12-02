// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../src/client/index.ts'
import type { DesktopUpdateIndicatorInjected } from '../src/client/DesktopUpdateIndicator.tsx'
import type { DesktopUpdatePresentation } from '../src/types.ts'

const disposers: Array<() => void> = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  vi.unstubAllGlobals()
})

it('registers only the localized desktop update row for a product-owned settings UI', async () => {
  const unsubscribe = vi.fn()
  let report: ((state: DesktopUpdatePresentation) => void) | undefined
  const subscribe = vi.fn((listener: (state: DesktopUpdatePresentation) => void) => {
    report = listener
    return unsubscribe
  })
  const restart = vi.fn(async () => {})
  const dismiss = vi.fn(async () => {})
  vi.stubGlobal('__VERBOO_DESKTOP__', {
    protocolVersion: 1,
    updates: { subscribe, status: async () => ({ phase: 'idle' }), restart, dismiss },
  })
  const registerLocale = vi.fn(() => vi.fn())
  const registerSlot = vi.fn((_options: { inject(): DesktopUpdateIndicatorInjected }, _component: unknown) => undefined)
  const ctx = new Context()
  Object.defineProperties(ctx, {
    locale: { value: { register: registerLocale } },
    slots: { value: { inject: (_name: string, callback: () => void) => { callback() }, register: registerSlot } },
    effect: { value: (callback: () => (() => void) | undefined) => {
      const dispose = callback()
      if (dispose) disposers.push(dispose)
    } },
  })

  apply(ctx, { updateOnly: true })

  expect(registerLocale).toHaveBeenCalledOnce()
  expect(registerSlot).toHaveBeenCalledOnce()
  expect(registerSlot.mock.calls[0]?.[0]).toMatchObject({ name: 'sidebar.footer.row', locale: 'settings' })
  expect(subscribe).toHaveBeenCalledOnce()
  const registration = registerSlot.mock.calls[0]?.[0]
  if (registration === undefined) throw new Error('Missing desktop update slot registration')
  const injected = registration.inject()
  report?.({ phase: 'ready', version: '2.0.0' })
  injected.restartDesktopUpdate()
  injected.dismissDesktopUpdate()
  expect(restart).toHaveBeenCalledOnce()
  expect(dismiss).toHaveBeenCalledExactlyOnceWith('2.0.0')
  await Promise.resolve()
  disposers.splice(0).forEach((dispose) => { dispose() })
  expect(unsubscribe).toHaveBeenCalledOnce()
})
