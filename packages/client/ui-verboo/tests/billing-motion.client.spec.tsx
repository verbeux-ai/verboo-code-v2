// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { billingMotionMs, useBillingPresence } from '../src/client/billing-motion.ts'

type PanelProps = { panel: string | null }

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps the outgoing panel during motion and cancels that exit when content returns', () => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const { result, rerender } = renderHook<string | null, PanelProps>(({ panel }) => useBillingPresence(panel),
    { initialProps: { panel: null } })
  expect(result.current).toBeNull()
  rerender({ panel: 'first' })
  rerender({ panel: null })
  expect(result.current).toBe('first')
  act(() => { vi.advanceTimersByTime(billingMotionMs - 1) })
  expect(result.current).toBe('first')
  rerender({ panel: 'new' })
  act(() => { vi.advanceTimersByTime(1) })
  expect(result.current).toBe('new')
  rerender({ panel: null })
  act(() => { vi.advanceTimersByTime(billingMotionMs) })
  expect(result.current).toBeNull()
})

it('removes dismissed billing content immediately for reduced motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const { result, rerender } = renderHook<string | null, PanelProps>(({ panel }) => useBillingPresence(panel),
    { initialProps: { panel: 'active' } })
  expect(result.current).toBe('active')
  rerender({ panel: null })
  expect(result.current).toBeNull()
})

it('uses the normal deadline on clients without matchMedia', () => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', undefined)
  const { result, rerender } = renderHook<string | null, PanelProps>(({ panel }) => useBillingPresence(panel),
    { initialProps: { panel: 'updating' } })
  rerender({ panel: null })
  expect(result.current).toBe('updating')
  act(() => { vi.advanceTimersByTime(billingMotionMs) })
  expect(result.current).toBeNull()
})
