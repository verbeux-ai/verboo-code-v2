// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectProfile } from '../src/client/view/ProjectProfile.tsx'
import { zh } from '../src/client/locales.ts'

type Props = ComponentProps<typeof ProjectProfile>

function fixture() {
  const services = {
    get: vi.fn<Props['services']['get']>().mockResolvedValue(false),
    remember: vi.fn<Props['services']['remember']>(),
    clear: vi.fn<Props['services']['clear']>(),
  }
  const props: Props = {
    services, workspace: '/project', tabId: 'preview-tab', visible: true, hasPage: true, busy: false,
    t: key => zh[key as keyof typeof zh],
  }
  return { props, services }
}

afterEach(cleanup)

it('waits for the visible project preference and scopes changes to the current project and tab', async () => {
  const { props, services } = fixture()
  const save = Promise.withResolvers<boolean>()
  services.remember.mockReturnValueOnce(save.promise).mockResolvedValueOnce(false)
  services.clear.mockResolvedValue(true)
  const view = render(<ProjectProfile {...props} visible={false} />)
  const toggle = screen.getByRole('button', { name: zh['profile.title'] })
  expect(toggle.getAttribute('aria-controls')).toBeNull()
  fireEvent.click(toggle)
  const remember = screen.getByRole<HTMLInputElement>('checkbox', { name: zh['profile.remember'] })
  expect(remember.disabled).toBe(true)
  expect(services.get).not.toHaveBeenCalled()
  view.rerender(<ProjectProfile {...props} />)
  await waitFor(() => { expect(remember.disabled).toBe(false) })
  expect(services.get).toHaveBeenCalledExactlyOnceWith(props.workspace)
  expect(remember.checked).toBe(false)
  expect(screen.queryByRole('button', { name: zh['profile.clear'] })).toBeNull()
  fireEvent.click(remember)
  expect(remember.disabled).toBe(true)
  expect(services.remember).toHaveBeenCalledExactlyOnceWith(props.workspace, true)
  save.resolve(true)
  await screen.findByText(zh['profile.enabled'])
  expect(remember.checked).toBe(true)

  view.rerender(<ProjectProfile {...props} hasPage={false} />)
  expect(screen.queryByRole('button', { name: zh['profile.clear'] })).toBeNull()
  view.rerender(<ProjectProfile {...props} busy />)
  const clear = screen.getByRole<HTMLButtonElement>('button', { name: zh['profile.clear'] })
  expect(clear.disabled).toBe(true)
  expect(remember.disabled).toBe(true)
  view.rerender(<ProjectProfile {...props} />)
  fireEvent.click(clear)
  await screen.findByText(zh['profile.cleared'])
  expect(services.clear).toHaveBeenCalledExactlyOnceWith(props.workspace, props.tabId)
  expect(remember.checked).toBe(true)
  fireEvent.click(remember)
  await screen.findByText(zh['profile.disabled'])
  expect(services.remember).toHaveBeenLastCalledWith(props.workspace, false)
  expect(remember.checked).toBe(false)
  fireEvent.click(toggle)
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('discards failed reads after hiding and allows a failed write to be retried without changing the confirmed setting', async () => {
  const { props, services } = fixture()
  const previous = Promise.withResolvers<boolean>()
  services.get.mockReturnValueOnce(previous.promise)
    .mockRejectedValueOnce(new Error('Fixture read failed')).mockResolvedValueOnce(true)
  services.remember.mockRejectedValueOnce(new Error('Fixture write failed'))
  const view = render(<ProjectProfile {...props} />)
  const toggle = screen.getByRole('button', { name: zh['profile.title'] })
  fireEvent.click(toggle)
  view.rerender(<ProjectProfile {...props} visible={false} />)
  await act(async () => {
    previous.reject(new Error('Obsolete read'))
    await previous.promise.catch(() => undefined)
  })
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<ProjectProfile {...props} />)
  await screen.findByText(zh['profile.unavailable'])
  fireEvent.click(toggle)
  fireEvent.click(toggle)
  const remember = screen.getByRole<HTMLInputElement>('checkbox', { name: zh['profile.remember'] })
  await waitFor(() => { expect(remember.checked).toBe(true) })
  fireEvent.click(remember)
  expect((await screen.findByRole('status')).textContent).toBe(zh['profile.unavailable'])
  expect(remember.checked).toBe(true)
  expect(remember.disabled).toBe(false)
})

it('discards a successful read after closing and reopens with a new result', async () => {
  const { props, services } = fixture()
  const old = Promise.withResolvers<boolean>()
  services.get.mockReturnValueOnce(old.promise).mockResolvedValueOnce(false)
  render(<ProjectProfile {...props} />)
  const toggle = screen.getByRole('button', { name: zh['profile.title'] })
  fireEvent.click(toggle)
  fireEvent.click(toggle)
  fireEvent.click(toggle)
  const remember = screen.getByRole<HTMLInputElement>('checkbox', { name: zh['profile.remember'] })
  await waitFor(() => { expect(remember.disabled).toBe(false) })
  await act(async () => { old.resolve(true); await old.promise })
  expect(remember.checked).toBe(false)
})
