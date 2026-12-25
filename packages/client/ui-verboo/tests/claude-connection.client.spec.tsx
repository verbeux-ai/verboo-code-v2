// @vitest-environment jsdom
/**
 * The Claude dialog sends one pasted key to the Host, reports why a key was not
 * stored beside the field, and never shows a stored key.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ClaudeConnectFailure, ClaudeConnectResult } from '@deepseek-ai/dsh-api-remotes/client'
import { ClaudeConnectionOverlay, type ClaudeConnectionActions } from '../src/client/ClaudeConnection.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const KEY = 'sk-ant-api03-fixture'
const copy = ((key: string) => (en as Readonly<Record<string, string>>)[key] ?? key) as Parameters<typeof ClaudeConnectionOverlay>[0]['t']

function dialog(connected: boolean, overrides: Partial<ClaudeConnectionActions> = {}) {
  const actions = {
    connect: vi.fn<ClaudeConnectionActions['connect']>(async () => ({ connected: true })),
    disconnect: vi.fn<ClaudeConnectionActions['disconnect']>(async () => true),
    openConsole: vi.fn(), close: vi.fn(), ...overrides,
  }
  const view = (open: boolean) => <ClaudeConnectionOverlay t={copy} claudeConnection={actions}
    useClaudeStatus={select => select({ connected })} useClaudeDialogOpen={select => select({ open })} />
  const mounted = render(view(true))
  return { actions, setOpen: (open: boolean) => { mounted.rerender(view(open)) } }
}

const field = () => screen.getByLabelText<HTMLInputElement>(en.claudeKeyLabel)
const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: en.connect })

it('renders nothing while it is closed', () => {
  dialog(false).setOpen(false)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('masks the key, sends it once and closes when it is stored', async () => {
  const { actions } = dialog(false)
  expect(field().type).toBe('password')
  expect(field().autocomplete).toBe('off')
  expect(submit().disabled).toBe(true)
  fireEvent.change(field(), { target: { value: KEY } })
  fireEvent.submit(field().form!)
  expect(submit().disabled).toBe(true)
  await vi.waitFor(() => { expect(actions.close).toHaveBeenCalledOnce() })
  expect(actions.connect).toHaveBeenCalledExactlyOnceWith(KEY, expect.any(AbortSignal))
})

it('closes even though the stored status changes before the answer returns', async () => {
  const close = vi.fn()
  const view = (connected: boolean) => <ClaudeConnectionOverlay t={copy} claudeConnection={actions}
    useClaudeStatus={select => select({ connected })} useClaudeDialogOpen={select => select({ open: true })} />
  const actions: ClaudeConnectionActions = {
    connect: async () => {
      act(() => { mounted.rerender(view(true)) })
      return { connected: true }
    },
    disconnect: async () => true, openConsole: () => {}, close,
  }
  const mounted = render(view(false))
  fireEvent.change(field(), { target: { value: KEY } })
  fireEvent.click(submit())
  await vi.waitFor(() => { expect(close).toHaveBeenCalledOnce() })
})

it.each<[ClaudeConnectFailure, string]>([
  ['malformed', en.claudeMalformed], ['subscription-token', en.claudeSubscriptionToken], ['rejected', en.claudeRejected],
  ['unverified', en.claudeUnverified], ['no-models', en.claudeNoModels], ['store-unavailable', en.claudeStoreUnavailable],
])('explains %s beside the field and allows another attempt', async (reason, message) => {
  const { actions } = dialog(false, { connect: async () => ({ connected: false, reason }) })
  fireEvent.change(field(), { target: { value: KEY } })
  fireEvent.click(submit())
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(field().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
  expect(submit().disabled).toBe(false)
  expect(actions.close).not.toHaveBeenCalled()
})

it('cancels the check when it closes and forgets the typed key', async () => {
  const pending = Promise.withResolvers<ClaudeConnectResult>()
  const connect = vi.fn<ClaudeConnectionActions['connect']>(() => pending.promise)
  const { actions, setOpen } = dialog(false, { connect })
  fireEvent.change(field(), { target: { value: KEY } })
  fireEvent.click(submit())
  setOpen(false)
  expect(connect.mock.lastCall?.[1].aborted).toBe(true)
  await act(async () => { pending.resolve({ connected: true }) })
  expect(actions.close).not.toHaveBeenCalled()
  setOpen(true)
  expect(field().value).toBe('')
})

it('opens the page that creates keys without submitting', () => {
  const { actions } = dialog(false)
  fireEvent.click(screen.getByRole('button', { name: en.claudeOpenConsole }))
  expect(actions.openConsole).toHaveBeenCalledOnce()
  expect(actions.connect).not.toHaveBeenCalled()
})

it('offers only removal once a key is stored', async () => {
  const { actions } = dialog(true)
  expect(screen.queryByLabelText(en.claudeKeyLabel)).toBeNull()
  expect(screen.getByText(en.claudeConnectedDescription)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.disconnect }))
  await vi.waitFor(() => { expect(actions.close).toHaveBeenCalledOnce() })
})

it('stays open when the key could not be removed', async () => {
  const { actions } = dialog(true, { disconnect: async () => false })
  fireEvent.click(screen.getByRole('button', { name: en.disconnect }))
  expect((await screen.findByRole('alert')).textContent).toBe(en.claudeDisconnectFailed)
  expect(actions.close).not.toHaveBeenCalled()
})
