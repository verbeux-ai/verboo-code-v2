// @vitest-environment jsdom
/**
 * The Claude dialog sends the reader to their browser to approve the sign-in,
 * says how to install the program that signs in, and reports why a sign-in failed.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ClaudeConnectionStatus, ClaudeSignInFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type { CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'
import { ClaudeConnectionOverlay, type ClaudeConnectionActions } from '../src/client/ClaudeConnection.tsx'
import type { CloudQuestioned } from '../src/client/cloud.ts'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const PAGE = 'https://platform.claude.com/oauth/authorize?state=fixture'
const COMMAND = 'curl -fsSL https://platform.claude.com/install/ant.sh | sh'
const cloud: CloudQuestioned = {
  offered: false, servers: [], place: null, next: null, state: 'connecting', change: null, asked: null,
}
const signedOut: ClaudeConnectionStatus = { connected: false, installed: true }
const signedIn: ClaudeConnectionStatus = { connected: true, installed: true }
const copy = ((key: string) => (en as Readonly<Record<string, string>>)[key] ?? key) as Parameters<typeof ClaudeConnectionOverlay>[0]['t']

function dialog(initial: ClaudeConnectionStatus, overrides: Partial<ClaudeConnectionActions> = {}, servers: CloudQuestioned['servers'] = []) {
  const actions = {
    signIn: vi.fn<ClaudeConnectionActions['signIn']>(async () => null),
    signOut: vi.fn<ClaudeConnectionActions['signOut']>(async () => true),
    recheck: vi.fn<ClaudeConnectionActions['recheck']>(async () => {}),
    openPage: vi.fn(), close: vi.fn(), ...overrides,
  }
  const view = (status: ClaudeConnectionStatus, open = true) => <ClaudeConnectionOverlay t={copy} claudeConnection={actions}
    useClaudeStatus={select => select(status)} useClaudeDialogOpen={select => select({ open })}
    useCloud={select => select({ ...cloud, servers })} />
  const mounted = render(view(initial))
  return { actions, show: (status: ClaudeConnectionStatus, open?: boolean) => { mounted.rerender(view(status, open)) } }
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

it('renders nothing while it is closed', () => {
  dialog(signedOut).show(signedOut, false)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('waits for the browser, can open the page again, and closes when it is connected', async () => {
  const outcome = Promise.withResolvers<ClaudeSignInFailure | null>()
  const { actions, show } = dialog(signedOut, { signIn: vi.fn<ClaudeConnectionActions['signIn']>((_signal, onApprove) => {
    onApprove(PAGE)
    return outcome.promise
  }) })
  expect(screen.getByText(en.claudeConnectDescription)).toBeTruthy()
  fireEvent.click(button(en.claudeSignIn))
  expect(screen.getByRole('status').textContent).toBe(en.claudeWaiting)
  fireEvent.click(button(en.claudeOpenAgain))
  expect(actions.openPage).toHaveBeenCalledExactlyOnceWith(PAGE)
  // The stored status can change before the outcome returns.
  show(signedIn)
  expect(screen.getByRole('status')).toBeTruthy()
  await act(async () => { outcome.resolve(null) })
  expect(actions.close).toHaveBeenCalledOnce()
})

it.each<[ClaudeSignInFailure, string]>([
  ['not-completed', en.claudeNotCompleted], ['rejected', en.claudeRejected], ['no-models', en.claudeNoModels],
])('explains %s and allows another attempt', async (reason, message) => {
  const { actions } = dialog(signedOut, { signIn: async () => reason })
  fireEvent.click(button(en.claudeSignIn))
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(button(en.claudeSignIn).disabled).toBe(false)
  expect(actions.close).not.toHaveBeenCalled()
})

it('ends the sign-in when it closes', async () => {
  const outcome = Promise.withResolvers<ClaudeSignInFailure | null>()
  const signIn = vi.fn<ClaudeConnectionActions['signIn']>((_signal, onApprove) => {
    onApprove(PAGE)
    return outcome.promise
  })
  const { actions, show } = dialog(signedOut, { signIn })
  fireEvent.click(button(en.claudeSignIn))
  fireEvent.click(button(en.cancel))
  expect(actions.close).toHaveBeenCalledOnce()
  show(signedOut, false)
  expect(signIn.mock.lastCall?.[0].aborted).toBe(true)
  await act(async () => { outcome.resolve('not-completed') })
  show(signedOut)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button(en.claudeSignIn)).toBeTruthy()
})

it('says how to install the missing program and checks again', async () => {
  const written = vi.fn(async () => {})
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText: written } }))
  const { actions, show } = dialog({ connected: false, installed: false, installCommand: COMMAND })
  expect(screen.getByText(en.claudeInstallDescription)).toBeTruthy()
  expect(screen.getByText(COMMAND)).toBeTruthy()
  fireEvent.click(button(en.claudeCopyCommand))
  await screen.findByRole('button', { name: en.claudeCommandCopied })
  expect(written).toHaveBeenCalledExactlyOnceWith(COMMAND)
  fireEvent.click(button(en.claudeInstallGuide))
  expect(actions.openPage).toHaveBeenCalledExactlyOnceWith('https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart')
  fireEvent.click(button(en.claudeInstallRecheck))
  expect((await screen.findByRole('alert')).textContent).toBe(en.claudeInstallMissing)
  show(signedOut)
  expect(button(en.claudeSignIn)).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('moves to the installation when the program disappeared', async () => {
  const { show } = dialog(signedOut, { signIn: async () => {
    act(() => { show({ connected: false, installed: false }) })
    return 'not-installed'
  } })
  fireEvent.click(button(en.claudeSignIn))
  await screen.findByText(en.claudeInstallDescription)
  // This system has no one-line installer.
  expect(screen.queryByRole('button', { name: en.claudeCopyCommand })).toBeNull()
  show(signedOut)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('offers to sign in again or to disconnect', async () => {
  const { actions } = dialog(signedIn)
  expect(screen.getByText(en.claudeConnectedDescription)).toBeTruthy()
  fireEvent.click(button(en.claudeSignInAgain))
  await vi.waitFor(() => { expect(actions.close).toHaveBeenCalledOnce() })
  expect(actions.signIn).toHaveBeenCalledOnce()
})

it('closes once the sign-in is removed', async () => {
  const { actions } = dialog(signedIn)
  fireEvent.click(button(en.disconnect))
  await vi.waitFor(() => { expect(actions.close).toHaveBeenCalledOnce() })
})

it('stays open when the sign-in could not be removed', async () => {
  const { actions } = dialog(signedIn, { signOut: async () => false })
  fireEvent.click(button(en.disconnect))
  expect((await screen.findByRole('alert')).textContent).toBe(en.claudeDisconnectFailed)
  expect(actions.close).not.toHaveBeenCalled()
})

it('says that Claude stays on this computer only to an account with a server', () => {
  dialog(signedIn)
  expect(screen.queryByText(en.claudeCloud)).toBeNull()
  cleanup()
  dialog(signedOut, {}, [{ id: 'one' as CloudServerId, name: 'Loja', status: 'running' }])
  expect(screen.getByText(en.claudeCloud)).toBeTruthy()
})
