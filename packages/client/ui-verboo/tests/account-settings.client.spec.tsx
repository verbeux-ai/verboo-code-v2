// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { AccountSettings } from '../src/client/AccountSettings.tsx'
import { PreferencesPage } from '../src/client/Pages.tsx'
import { pt } from '../src/client/locales.ts'
import { initialProductSnapshot } from '../src/client/model.ts'

const copy: Readonly<Record<string, string>> = pt

afterEach(cleanup)

type SettingsProps = ComponentProps<typeof AccountSettings>['props']
const settingsProfile = { id: 'user-a', name: 'Ana', email: 'ana@example.test', hasPassword: true, publicProfile: false }

function settingsFixture(hasPassword = true) {
  const profile = { ...settingsProfile, hasPassword }
  const t: SettingsProps['t'] = key => copy[key] ?? key
  const props = {
    t,
    getProfileSettings: vi.fn<SettingsProps['getProfileSettings']>().mockResolvedValue({ ok: true, data: profile }),
    updateProfileSettings: vi.fn<SettingsProps['updateProfileSettings']>(),
    updateAccountPassword: vi.fn<SettingsProps['updateAccountPassword']>(),
  }
  return { props, profile }
}

it('saves a profile change for the displayed account and validates password confirmation', async () => {
  const profile = { id: 'user-a', name: 'Ana', email: 'ana@example.test', hasPassword: true, publicProfile: false }
  const updateProfileSettings = vi.fn().mockResolvedValue({ ok: true, data: { ...profile, name: 'Ana Maria' } })
  const updateAccountPassword = vi.fn().mockResolvedValue({ ok: true })
  type SettingsProps = ComponentProps<typeof AccountSettings>['props']
  const props = {
    t: key => copy[key] ?? key,
    getProfileSettings: vi.fn().mockResolvedValue({ ok: true, data: profile }),
    updateProfileSettings, updateAccountPassword,
  } satisfies Partial<SettingsProps>
  render(<AccountSettings props={props as SettingsProps} owner="user-a" />)
  fireEvent.change(await screen.findByLabelText('Nome'), { target: { value: 'Ana Maria' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
  await waitFor(() => { expect(updateProfileSettings).toHaveBeenCalledWith({ owner: 'user-a', name: 'Ana Maria' }) })
  await screen.findByText('Alterações salvas.')
  expect(screen.queryByLabelText('Senha atual')).toBeNull()
  const trigger = screen.getByRole('button', { name: 'Alterar senha' })
  fireEvent.click(trigger)
  const dialog = within(screen.getByRole('dialog', { name: 'Alterar senha' }))
  fireEvent.change(dialog.getByLabelText('Senha atual'), { target: { value: 'old-password' } })
  fireEvent.change(dialog.getByLabelText('Nova senha (mínimo de 8 caracteres)'), { target: { value: 'password-one' } })
  fireEvent.change(dialog.getByLabelText('Confirme a nova senha'), { target: { value: 'password-two' } })
  fireEvent.click(dialog.getByRole('button', { name: 'Salvar senha' }))
  expect(dialog.getByRole('alert').textContent).toBe('As senhas não coincidem.')
  expect(updateAccountPassword).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(trigger)
  const reopened = within(screen.getByRole('dialog', { name: 'Alterar senha' }))
  const currentPassword = reopened.getByLabelText<HTMLInputElement>('Senha atual')
  expect(currentPassword.value).toBe('')
  expect(reopened.queryByRole('alert')).toBeNull()
  fireEvent.change(currentPassword, { target: { value: 'old-password' } })
  fireEvent.change(reopened.getByLabelText('Nova senha (mínimo de 8 caracteres)'), { target: { value: 'password-one' } })
  fireEvent.change(reopened.getByLabelText('Confirme a nova senha'), { target: { value: 'password-one' } })
  fireEvent.click(reopened.getByRole('button', { name: 'Salvar senha' }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(updateAccountPassword).toHaveBeenCalledWith({ owner: 'user-a', currentPassword: 'old-password', newPassword: 'password-one' })
})

it('offers retry after a mismatched profile or a failed read', async () => {
  const { props, profile } = settingsFixture()
  props.getProfileSettings
    .mockResolvedValueOnce({ ok: true, data: { ...profile, id: 'other-account' } })
    .mockRejectedValueOnce(new Error('Fixture request failed'))
  render(<AccountSettings props={props} owner={profile.id} />)
  expect(screen.getByRole('status').textContent).toBe(pt.loading)
  await screen.findByText(pt.settingsReadFailed)
  expect(screen.queryByLabelText(pt.settingsEmail)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: pt.retry }))
  await screen.findByText(pt.settingsReadFailed)
  fireEvent.click(screen.getByRole('button', { name: pt.retry }))
  expect((await screen.findByLabelText<HTMLInputElement>(pt.settingsEmail)).value).toBe(profile.email)
  expect(props.getProfileSettings).toHaveBeenCalledTimes(3)
})

it.each(['resolves', 'rejects'] as const)('keeps the new account visible when the previous read %s', async (outcome) => {
  const { props, profile } = settingsFixture()
  const previous = Promise.withResolvers<Awaited<ReturnType<SettingsProps['getProfileSettings']>>>()
  const next = { ...profile, id: 'user-b', name: 'Beatriz', email: 'beatriz@example.test' }
  props.getProfileSettings
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({ ok: true, data: next })
  const view = render(<AccountSettings key={profile.id} props={props} owner={profile.id} />)
  view.rerender(<AccountSettings key={next.id} props={props} owner={next.id} />)
  await screen.findByDisplayValue(next.email)
  await act(async () => {
    if (outcome === 'resolves') previous.resolve({ ok: true, data: profile })
    else previous.reject(new Error('Previous fixture request failed'))
    await previous.promise.catch(() => undefined)
  })
  expect(screen.getByDisplayValue(next.email)).toBeTruthy()
  expect(screen.queryByDisplayValue(profile.email)).toBeNull()
  expect(screen.queryByText(pt.settingsReadFailed)).toBeNull()
})

it('reflects profile visibility only after the authenticated write succeeds', async () => {
  const { props, profile } = settingsFixture()
  props.updateProfileSettings
    .mockResolvedValueOnce({ ok: true, data: { ...profile, id: 'other-account', publicProfile: true } })
    .mockRejectedValueOnce(new Error('Fixture write failed'))
    .mockResolvedValueOnce({ ok: true, data: { ...profile, publicProfile: true } })
  render(<AccountSettings props={props} owner={profile.id} />)
  const toggle = await screen.findByRole('switch', { name: pt.settingsPublicProfile })
  fireEvent.click(toggle)
  await screen.findByText(pt.settingsSaveFailed)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  await screen.findByText(pt.settingsSaveFailed)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  await screen.findByText(pt.settingsSaved)
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(props.updateProfileSettings).toHaveBeenLastCalledWith({ owner: profile.id, publicProfile: true })
})

it('keeps one password creation pending and clears its fields after a refused response', async () => {
  const { props, profile } = settingsFixture(false)
  const pending = Promise.withResolvers<Awaited<ReturnType<SettingsProps['updateAccountPassword']>>>()
  props.updateAccountPassword.mockReturnValueOnce(pending.promise)
  render(<AccountSettings props={props} owner={profile.id} />)
  fireEvent.click(await screen.findByRole('button', { name: pt.settingsCreatePassword }))
  const dialog = within(screen.getByRole('dialog', { name: pt.settingsCreatePassword }))
  expect(dialog.queryByLabelText(pt.settingsCurrentPassword)).toBeNull()
  const password = dialog.getByLabelText<HTMLInputElement>(pt.settingsNewPassword)
  const confirmation = dialog.getByLabelText<HTMLInputElement>(pt.settingsConfirmPassword)
  fireEvent.change(password, { target: { value: 'fixture-password' } })
  fireEvent.change(confirmation, { target: { value: 'fixture-password' } })
  fireEvent.click(dialog.getByRole('button', { name: pt.settingsSavePassword }))
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.submit(password.form!)
  expect(screen.getByRole('dialog', { name: pt.settingsCreatePassword })).toBeTruthy()
  expect(props.updateAccountPassword).toHaveBeenCalledExactlyOnceWith({ owner: profile.id, newPassword: 'fixture-password' })
  await act(async () => {
    pending.resolve({ ok: false, code: 'failed' })
    await pending.promise
  })
  expect(dialog.getByRole('alert').textContent).toBe(pt.settingsSaveFailed)
  expect(password.value).toBe('')
  expect(confirmation.value).toBe('')
})

it('reports an incorrect current password and recovers after a rejected transport', async () => {
  const { props, profile } = settingsFixture()
  props.updateAccountPassword
    .mockResolvedValueOnce({ ok: false, code: 'incorrect_password' })
    .mockRejectedValueOnce(new Error('Fixture password transport rejected'))
  render(<AccountSettings props={props} owner={profile.id} />)
  fireEvent.click(await screen.findByRole('button', { name: pt.settingsChangePassword }))
  const dialog = within(screen.getByRole('dialog', { name: pt.settingsChangePassword }))
  for (const message of [pt.settingsPasswordInvalid, pt.settingsSaveFailed]) {
    fireEvent.change(dialog.getByLabelText(pt.settingsCurrentPassword), { target: { value: 'fixture-current' } })
    fireEvent.change(dialog.getByLabelText(pt.settingsNewPassword), { target: { value: 'fixture-password' } })
    fireEvent.change(dialog.getByLabelText(pt.settingsConfirmPassword), { target: { value: 'fixture-password' } })
    fireEvent.click(dialog.getByRole('button', { name: pt.settingsSavePassword }))
    await dialog.findByText(message)
  }
})

it('organizes settings into tabs and lets users preview and change conversation width', async () => {
  const setFontSize = vi.fn()
  const setConversationWidth = vi.fn().mockResolvedValue(false)
  type PreferencesProps = ComponentProps<typeof PreferencesPage>
  const props = {
    t: key => copy[key] ?? key,
    useProduct: select => select(initialProductSnapshot()),
    usePreferences: select => select({
      theme: 'dark', fontSizes: { text: 14, code: 11, terminal: 13 }, locale: 'pt',
      conversationWidth: 'standard', canSetConversationWidth: true, languages: [{ id: 'pt', label: 'Português' }],
    }),
    selectPanel: vi.fn(), setTheme: vi.fn(), setLocale: vi.fn(), setFontSize, setConversationWidth, help: vi.fn(),
    getProfileSettings: vi.fn(), updateProfileSettings: vi.fn(), updateAccountPassword: vi.fn(),
    signOut: vi.fn(), signOutAll: vi.fn(), openShortcuts: vi.fn(),
  } satisfies Partial<PreferencesProps>
  const viewTour = vi.fn()
  const view = render(<PreferencesPage {...props as PreferencesProps} />)
  fireEvent.click(screen.getByRole('button', { name: 'Geral' }))
  expect(screen.getByLabelText('Idioma')).toBeTruthy()
  expect(screen.queryByRole('button', { name: pt.settingsViewTour })).toBeNull()
  view.rerender(<PreferencesPage {...props as PreferencesProps} viewTour={viewTour} />)
  fireEvent.click(screen.getByRole('button', { name: pt.settingsViewTour }))
  expect(viewTour).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Aparência' }))
  expect(screen.getByRole('button', { name: 'Escura' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: pt.light }))
  expect(props.setTheme).toHaveBeenCalledExactlyOnceWith('light')
  const slider = screen.getByRole('slider', { name: 'Tamanho da fonte' })
  expect(slider.getAttribute('aria-valuetext')).toBe('Médio')
  fireEvent.change(slider, { target: { value: '4' } })
  expect(setFontSize).toHaveBeenCalledWith('text', 22)
  expect(setFontSize).toHaveBeenCalledWith('code', 16)
  expect(setFontSize).toHaveBeenCalledWith('terminal', 20)
  setFontSize.mockClear()
  fireEvent.change(slider, { target: { value: '1.5' } })
  expect(setFontSize).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: pt.settingsRestoreSizes }))
  expect(setFontSize.mock.calls).toEqual([['text', 14], ['code', 11], ['terminal', 13]])
  expect(screen.queryByLabelText('Idioma')).toBeNull()
  expect(screen.getByRole('heading', { name: 'Prévia ao vivo' })).toBeTruthy()
  const wide = screen.getByRole('button', { name: 'Ampla' })
  fireEvent.click(wide)
  expect(wide.getAttribute('aria-pressed')).toBe('true')
  expect(setConversationWidth).toHaveBeenCalledWith('wide')
  await screen.findByRole('alert')
  expect(screen.getByRole('button', { name: 'Padrão' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: pt.settingsWidthStandard }))
  expect(setConversationWidth).toHaveBeenCalledTimes(1)
  setConversationWidth.mockResolvedValueOnce(true)
  fireEvent.click(wide)
  await waitFor(() => { expect(wide.hasAttribute('disabled')).toBe(false) })
  expect(screen.queryByRole('alert')).toBeNull()
  setConversationWidth.mockRejectedValueOnce(new Error('preferences unavailable'))
  fireEvent.click(screen.getByRole('button', { name: pt.settingsWidthNarrow }))
  expect((await screen.findByRole('alert')).textContent).toContain(pt.settingsSaveFailed)
})
