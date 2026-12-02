// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PageHead, ReadFailure } from '../src/client/PageParts.tsx'
import { pt } from '../src/client/locales.ts'

afterEach(cleanup)

it('offers an accessible close action when the page provides one', () => {
  const onClose = vi.fn()
  render(<PageHead title="Preferências" description="Conta" t={key => key === 'close' ? 'Fechar' : key} onClose={onClose} />)
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
  expect(onClose).toHaveBeenCalledOnce()
})

it('reports an interrupted account read with an explicit retry', () => {
  const messages: Readonly<Record<string, string>> = pt
  const retry = vi.fn()
  const signIn = vi.fn()
  render(<ReadFailure kind="plans" reason="account_changed" hasPrevious={false}
    retry={retry} signIn={signIn} t={key => messages[key] ?? key} />)
  expect(screen.getByRole('alert').textContent).toContain(pt.readInterrupted)
  expect(screen.queryByRole('button', { name: pt.readSignIn })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: pt.retry }))
  expect(retry).toHaveBeenCalledOnce()
  expect(signIn).not.toHaveBeenCalled()
})
