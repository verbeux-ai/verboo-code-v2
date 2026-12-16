// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountCredentialRevision, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import { Feedback, PreferencesPage } from '../src/client/Pages.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import { pt } from '../src/client/locales.ts'

type Props = ComponentProps<typeof PreferencesPage>
const labels: Readonly<Record<string, string>> = pt
const key = 'dsh.verboo.notifications.v1'
const owner = 'account-a' as AccountUserId
const t: Props['t'] = name => labels[name] ?? name

function fixture() {
  const state = initialProductSnapshot()
  const signOut = vi.fn<Props['signOut']>().mockResolvedValue(true)
  const signOutAll = vi.fn<Props['signOutAll']>().mockResolvedValue(true)
  const props: Props = {
    t, signOut, signOutAll,
    useProduct: select => select(state),
    usePreferences: select => select({
      theme: 'system', locale: 'pt', languages: [{ id: 'pt', label: 'Português' }, { id: 'en', label: 'English' }],
      fontSizes: { text: 14, code: 12, terminal: 12 }, conversationWidth: 'standard', canSetConversationWidth: true,
    }),
    selectPanel: vi.fn(), setLocale: vi.fn(), setTheme: vi.fn(), setFontSize: vi.fn(),
    setConversationWidth: vi.fn(), openShortcuts: vi.fn(), help: vi.fn(),
    getProfileSettings: vi.fn().mockResolvedValue({
      ok: true, data: { id: owner, name: 'Ana', email: 'ana@example.test', hasPassword: true, publicProfile: false },
    }),
    updateProfileSettings: vi.fn(), updateAccountPassword: vi.fn(),
  }
  const signIn = () => {
    state.profile = { id: owner, name: 'Ana', contact: 'ana@example.test' }
    state.view = {
      status: 'credential-stored', credentialRevision: 'revision' as AccountCredentialRevision,
      links: { usageUrl: 'https://example.test/usage', topUpUrl: 'https://example.test/credits' }, attempt: null,
    }
  }
  return { props, state, signIn, signOut, signOutAll }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
})

const click = (label: string) => { fireEvent.click(screen.getByRole('button', { name: label })) }

it('keeps settings usable without local storage or a native notification command', () => {
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('Storage denied') })
  vi.stubGlobal('__VERBOO_DESKTOP__', undefined)
  const f = fixture()
  render(<PreferencesPage {...f.props} />)
  click(pt.signOut)
  expect(screen.queryByRole('dialog')).toBeNull()
  click(pt.settingsManageConnections)
  expect(f.props.selectPanel).toHaveBeenCalledWith('verboo.connections')
  click(pt.settingsGeneral)
  const notify = screen.getByRole<HTMLButtonElement>('switch', { name: pt.settingsNotifications })
  expect(notify.disabled).toBe(true)
  expect(notify.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByRole('switch', { name: pt.settingsBetaUpdates })).toBeNull()
  expect(get).toHaveBeenCalledWith(key)
  fireEvent.change(screen.getByLabelText(pt.language), { target: { value: 'en' } })
  expect(f.props.setLocale).toHaveBeenCalledExactlyOnceWith('en')
  click(pt.settingsEditShortcuts)
  click(pt.help)
  expect(f.props.openShortcuts).toHaveBeenCalledOnce()
  expect(f.props.help).toHaveBeenCalledOnce()
  click(pt.close)
  expect(f.props.selectPanel).toHaveBeenLastCalledWith(null)
})

it('asks for notification permission once at a time and keeps the last confirmed preference on a storage failure', async () => {
  const f = fixture()
  const initial = Promise.withResolvers<boolean>()
  const permission = vi.fn<() => Promise<boolean>>()
    .mockReturnValueOnce(initial.promise)
    .mockRejectedValueOnce(new Error('Native permission call failed'))
    .mockResolvedValueOnce(true)
  vi.stubGlobal('__VERBOO_DESKTOP__', { notificationPermission: permission })
  render(<PreferencesPage {...f.props} />)
  click(pt.settingsGeneral)
  const notify = screen.getByRole<HTMLButtonElement>('switch', { name: pt.settingsNotifications })
  fireEvent.click(notify)
  expect(notify.disabled).toBe(true)
  fireEvent.click(notify)
  await act(async () => { initial.resolve(false); await initial.promise })
  expect(permission).toHaveBeenCalledOnce()
  expect(notify.disabled).toBe(false)
  expect(screen.getByRole('alert').textContent).toBe(pt.settingsNotificationsFailed)
  fireEvent.click(notify)
  await waitFor(() => { expect(notify.disabled).toBe(false) })
  expect(notify.getAttribute('aria-checked')).toBe('false')
  expect(localStorage.getItem(key)).toBeNull()
  fireEvent.click(notify)
  await waitFor(() => { expect(notify.getAttribute('aria-checked')).toBe('true') })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(localStorage.getItem(key)).toBe('on')
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('Could not store the preference') })
  fireEvent.click(notify)
  expect(notify.getAttribute('aria-checked')).toBe('true')
  expect(screen.getByRole('alert').textContent).toBe(pt.settingsNotificationsFailed)
  fireEvent.click(notify)
  expect(notify.getAttribute('aria-checked')).toBe('false')
  expect(localStorage.getItem(key)).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('places the desktop Beta opt-in after notifications and displays the saved preference', async () => {
  let optedIn = false
  const getBeta = vi.fn(async () => optedIn)
  const setBeta = vi.fn(async (enabled: boolean) => { optedIn = enabled })
  const updates = { getBeta, setBeta }
  vi.stubGlobal('__VERBOO_UPDATE__', updates)
  const f = fixture()
  const view = render(<PreferencesPage {...f.props} />)
  click(pt.settingsGeneral)
  const beta = screen.getByRole<HTMLButtonElement>('switch', { name: pt.settingsBetaUpdates })
  expect(screen.getAllByRole('switch').at(-1)).toBe(beta)
  expect(beta.getAttribute('aria-checked')).toBe('false')
  await waitFor(() => { expect(beta.disabled).toBe(false) })
  fireEvent.click(beta)
  await waitFor(() => { expect(beta.getAttribute('aria-checked')).toBe('true') })
  expect(setBeta).toHaveBeenCalledWith(true)
  expect(setBeta.mock.contexts[0]).toBe(updates)
  view.unmount()
  render(<PreferencesPage {...f.props} />)
  click(pt.settingsGeneral)
  await waitFor(() => {
    expect(screen.getByRole('switch', { name: pt.settingsBetaUpdates }).getAttribute('aria-checked')).toBe('true')
  })
})

it('keeps the last confirmed Beta setting when the native write fails', async () => {
  const getBeta = vi.fn(async () => true)
  const setBeta = vi.fn(async () => { throw new Error('Settings are read-only') })
  vi.stubGlobal('__VERBOO_UPDATE__', { getBeta, setBeta })
  render(<PreferencesPage {...fixture().props} />)
  click(pt.settingsGeneral)
  const beta = screen.getByRole<HTMLButtonElement>('switch', { name: pt.settingsBetaUpdates })
  await waitFor(() => { expect(beta.disabled).toBe(false) })
  fireEvent.click(beta)
  expect((await screen.findByRole('alert')).textContent).toBe(pt.settingsBetaUpdatesFailed)
  expect(beta.disabled).toBe(false)
  expect(beta.getAttribute('aria-checked')).toBe('true')
})

it.each(['resolve', 'reject'] as const)('ignores Beta preference requests that %s after leaving settings', async (outcome) => {
  const initial = Promise.withResolvers<boolean>()
  vi.stubGlobal('__VERBOO_UPDATE__', {
    getBeta: vi.fn().mockReturnValueOnce(initial.promise).mockRejectedValueOnce(new Error('Current settings unavailable')),
    setBeta: vi.fn(),
  })
  render(<PreferencesPage {...fixture().props} />)
  click(pt.settingsGeneral)
  click(pt.settingsAccount)
  await act(async () => {
    if (outcome === 'resolve') initial.resolve(true)
    else initial.reject(new Error('Retired request'))
    await initial.promise.catch(() => undefined)
  })
  click(pt.settingsGeneral)
  expect((await screen.findByRole('alert')).textContent).toBe(pt.settingsBetaUpdatesFailed)
  expect(screen.getByRole<HTMLButtonElement>('switch', { name: pt.settingsBetaUpdates }).disabled).toBe(true)
})

it('keeps the single-session confirmation open until the current sign-out succeeds', async () => {
  const f = fixture()
  f.signIn()
  const view = render(<PreferencesPage {...f.props} />)
  await screen.findByDisplayValue('ana@example.test')
  click(pt.signOut)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  click(pt.signOut)
  const dialog = within(screen.getByRole('dialog', { name: pt.signOutTitle }))
  fireEvent.click(dialog.getByRole('button', { name: pt.cancel }))
  expect(screen.queryByRole('dialog')).toBeNull()
  click(pt.signOut)
  const confirm = within(screen.getByRole('dialog', { name: pt.signOutTitle }))
    .getByRole<HTMLButtonElement>('button', { name: pt.confirmSignOut })
  f.state.busy = 'signout'
  f.state.actionFailed = 'sign-out'
  view.rerender(<PreferencesPage {...f.props} />)
  expect(confirm.disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toBe(pt.actionFailed)
  f.state.busy = null
  f.signOut.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  view.rerender(<PreferencesPage {...f.props} />)
  await act(async () => { fireEvent.click(confirm) })
  expect(screen.getByRole('dialog', { name: pt.signOutTitle })).toBeTruthy()
  await act(async () => { fireEvent.click(confirm) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(f.signOut).toHaveBeenCalledTimes(2)
})

it('uses the authenticated owner for sign-out on all devices and gives the request a single active confirmation', async () => {
  const f = fixture()
  const view = render(<PreferencesPage {...f.props} />)
  click(pt.settingsSignOutAll)
  const actions = () => within(screen.getByRole('dialog', { name: pt.settingsSignOutAllTitle }))
  fireEvent.click(actions().getByRole('button', { name: pt.settingsSignOutAll }))
  expect(f.signOutAll).not.toHaveBeenCalled()
  fireEvent.click(actions().getByRole('button', { name: pt.cancel }))
  click(pt.settingsSignOutAll)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  f.signIn()
  view.rerender(<PreferencesPage {...f.props} />)
  await screen.findByDisplayValue('ana@example.test')
  click(pt.settingsSignOutAll)
  const pending = Promise.withResolvers<boolean>()
  f.signOutAll.mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error('Confirmation transport failed')).mockResolvedValueOnce(true)
  const confirm = actions().getByRole<HTMLButtonElement>('button', { name: pt.settingsSignOutAll })
  fireEvent.click(confirm)
  expect(confirm.disabled).toBe(true)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(confirm.disabled).toBe(true)
  await act(async () => { pending.resolve(false); await pending.promise })
  expect(actions().getByRole('alert').textContent).toBe(pt.actionFailed)
  fireEvent.click(confirm)
  await waitFor(() => { expect(confirm.disabled).toBe(false) })
  expect(actions().getByRole('alert').textContent).toBe(pt.actionFailed)
  fireEvent.click(confirm)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(f.signOutAll.mock.calls).toEqual([[owner], [owner], [owner]])
})

it('renders and dismisses the appropriate product feedback without starting extra work', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const retryModel = vi.fn()
  const dismiss = vi.fn()
  const props = { t, useProduct: f.props.useProduct, retryModel, dismiss }
  const view = render(<Feedback {...props} />)
  expect(screen.queryByRole('alert')).toBeNull()
  Object.assign(f.state, { modelFailed: true, initializingModel: true, navigationFailed: true, browserBlocked: true, actionFailed: 'global' })
  view.rerender(<Feedback {...props} />)
  const retry = screen.getByRole<HTMLButtonElement>('button', { name: pt.retry })
  expect(retry.disabled).toBe(true)
  expect(screen.getByText(pt.popupsBlocked)).toBeTruthy()
  expect(screen.getByText(pt.actionFailed)).toBeTruthy()
  Object.assign(f.state, { initializingModel: false, browserBlocked: false, actionFailed: null, feedback: 'mcpSaved' })
  view.rerender(<Feedback {...props} />)
  expect(screen.getByText(pt.navigationFailed)).toBeTruthy()
  expect(screen.getByText(pt.mcpSaved)).toBeTruthy()
  fireEvent.click(retry)
  expect(retryModel).toHaveBeenCalledOnce()
  click(pt.dismiss)
  expect(dismiss).toHaveBeenCalledOnce()
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
  expect(dismiss).toHaveBeenCalledTimes(2)
})
