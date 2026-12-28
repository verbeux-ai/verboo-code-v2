// @vitest-environment jsdom
/**
 * Each model provider a reader connects with an account of their own has its
 * own row in Connections, and that row opens the dialog that owns its credential.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { OpenAiStatus } from '../src/client/contracts.ts'
import { ProvidersPage, type ProvidersProps } from '../src/client/Providers.tsx'
import { en, pt } from '../src/client/locales.ts'

afterEach(cleanup)

/** Mount the section with one stored state for each provider. */
function page(chatGpt: OpenAiStatus, dictionary: Readonly<Record<string, string>> = en) {
  const openOpenAiDialog = vi.fn()
  const props: ProvidersProps = {
    t: key => dictionary[key] ?? key,
    useExternalStatus: select => select(chatGpt),
    openOpenAiDialog,
  }
  render(<ProvidersPage {...props} sections={<nav>tabs</nav>} />)
  return { openOpenAiDialog }
}

const row = (name: string) => within(screen.getByRole('group', { name }))

it('offers to connect a provider', () => {
  const opened = page({ signedIn: false })
  expect(screen.getAllByRole('group').map(group => group.getAttribute('data-verboo-provider'))).toEqual(['chatgpt'])
  expect(row('ChatGPT').getByText(en.disconnected)).toBeTruthy()
  fireEvent.click(row('ChatGPT').getByRole('button', { name: en.connect }))
  expect(opened.openOpenAiDialog).toHaveBeenCalledOnce()
})

it('reports a connection and offers to manage it', () => {
  page({ signedIn: true, planType: 'team' })
  expect(row('ChatGPT team').getByText(en.connected)).toBeTruthy()
  expect(row('ChatGPT team').getByRole('button', { name: en.providerManage })).toBeTruthy()
})

it('names a plan only when the account reports one', () => {
  page({ signedIn: true })
  expect(row('ChatGPT').getByText(en.connected)).toBeTruthy()
})

it('localizes the section in Portuguese', () => {
  page({ signedIn: false }, pt)
  expect(row('ChatGPT').getByText(pt.disconnected)).toBeTruthy()
  expect(screen.getByText('Os modelos dos provedores conectados aparecem no seletor de modelos.')).toBeTruthy()
})
