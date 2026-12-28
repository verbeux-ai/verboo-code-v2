// @vitest-environment jsdom
/**
 * Each model provider a reader connects with an account of their own has its
 * own row in Connections, and that row opens the dialog that owns its credential.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ClaudeConnectionStatus } from '@deepseek-ai/dsh-api-remotes/client'
import type { OpenAiStatus } from '../src/client/contracts.ts'
import { ProvidersPage, type ProvidersProps } from '../src/client/Providers.tsx'
import { en, pt } from '../src/client/locales.ts'

afterEach(cleanup)

/** Mount the section with one stored state for each provider. */
function page(chatGpt: OpenAiStatus, claude: ClaudeConnectionStatus, dictionary: Readonly<Record<string, string>> = en) {
  const openOpenAiDialog = vi.fn()
  const openClaudeDialog = vi.fn()
  const props: ProvidersProps = {
    t: key => dictionary[key] ?? key,
    useExternalStatus: select => select(chatGpt),
    useClaudeStatus: select => select(claude),
    openOpenAiDialog, openClaudeDialog,
  }
  render(<ProvidersPage {...props} sections={<nav>tabs</nav>} />)
  return { openOpenAiDialog, openClaudeDialog }
}

const row = (name: string) => within(screen.getByRole('group', { name }))

it('offers to connect each provider on its own', () => {
  const opened = page({ signedIn: false }, { connected: false, installed: true })
  expect(screen.getAllByRole('group').map(group => group.getAttribute('data-verboo-provider'))).toEqual(['chatgpt', 'claude'])
  expect(row('ChatGPT').getByText(en.disconnected)).toBeTruthy()
  expect(row('Claude').getByText(en.claudeDescription)).toBeTruthy()
  fireEvent.click(row('ChatGPT').getByRole('button', { name: en.connect }))
  expect(opened.openOpenAiDialog).toHaveBeenCalledOnce()
  expect(opened.openClaudeDialog).not.toHaveBeenCalled()
  fireEvent.click(row('Claude').getByRole('button', { name: en.connect }))
  expect(opened.openClaudeDialog).toHaveBeenCalledOnce()
})

it('reports each connection without affecting the other', () => {
  page({ signedIn: true, planType: 'team' }, { connected: false, installed: true })
  expect(row('ChatGPT team').getByText(en.connected)).toBeTruthy()
  expect(row('ChatGPT team').getByRole('button', { name: en.providerManage })).toBeTruthy()
  expect(row('Claude').getByText(en.disconnected)).toBeTruthy()
})

it('names a plan only when the account reports one', () => {
  page({ signedIn: true }, { connected: true, installed: true })
  expect(row('ChatGPT').getByText(en.connected)).toBeTruthy()
  expect(row('Claude').getByRole('button', { name: en.providerManage })).toBeTruthy()
})

it('localizes the section in Portuguese', () => {
  page({ signedIn: false }, { connected: false, installed: true }, pt)
  expect(row('Claude').getByText('Use os modelos Claude com a sua conta do Claude Console.')).toBeTruthy()
  expect(screen.getByText('Os modelos dos provedores conectados aparecem no seletor de modelos.')).toBeTruthy()
})
