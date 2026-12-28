// @vitest-environment jsdom
/**
 * The [OI] sign-in dialog: it opens the provider page, waits for the browser to
 * come back to the callback, and reports a refusal where the reader can act on
 * it. The reader never copies a code between windows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { OpenAiSignIn, OpenAiSignInOverlay } from '../src/client/OpenAiSignIn.tsx'
import type { OpenAiSignInActions } from '../src/client/OpenAiSignIn.tsx'
import { en, pt } from '../src/client/locales.ts'
import type { CloudQuestioned } from '../src/client/cloud.ts'
import type { CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'

const cloud: CloudQuestioned = {
  offered: false, servers: [], place: null, next: null, state: 'connecting', change: null, asked: null,
}

afterEach(cleanup)

/** Resolve a dictionary key, substituting the tokens a caller passes. */
const copy = (dictionary: Readonly<Record<string, string>>) =>
  (key: string): string => dictionary[key] ?? key

/** The actions a dialog drives, each a spy the test can inspect. */
function actions(overrides: Partial<OpenAiSignInActions> = {}): OpenAiSignInActions {
  return {
    begin: vi.fn(async () => ({ url: 'https://auth.openai.com/oauth/authorize?x=1', handle: 'handle-1' })),
    complete: vi.fn(async () => true),
    signOut: vi.fn(async () => undefined),
    close: vi.fn(),
    ...overrides,
  }
}

describe('[OI] sign-in dialog', () => {
  it('renders nothing while it is closed', () => {
    const { container } = render(
      <OpenAiSignIn cloud={false} status={{ signedIn: false }} actions={actions()} open={false} t={copy(en)} />,
    )
    expect(container.textContent).toBe('')
  })

  it('offers one action that opens the provider page', () => {
    const driven = actions()
    render(<OpenAiSignIn cloud={false} status={{ signedIn: false }} actions={driven} open t={copy(en)} />)
    fireEvent.click(screen.getByRole('button', { name: /Sign in with ChatGPT/ }))
    return vi.waitFor(() => {
      expect(driven.begin).toHaveBeenCalledTimes(1)
      // The reader is told to finish on the page that opened, and nothing asks
      // them to carry a code back.
      expect(screen.getByText(/Finish signing in on the page/)).toBeTruthy()
      expect(screen.queryByLabelText(/code/i)).toBeNull()
    })
  })

  it('reports a failed start in place instead of advancing', async () => {
    const driven = actions({ begin: vi.fn(async () => undefined) })
    render(<OpenAiSignIn cloud={false} status={{ signedIn: false }} actions={driven} open t={copy(en)} />)
    fireEvent.click(screen.getByRole('button', { name: /Sign in with ChatGPT/ }))
    await vi.waitFor(() => { expect(screen.getByRole('alert')).toBeTruthy() })
    expect(screen.queryByText(/Finish signing in on the page/)).toBeNull()
  })

  it('finishes with the handle the start returned, and closes on success', async () => {
    const driven = actions()
    render(<OpenAiSignIn cloud={false} status={{ signedIn: false }} actions={driven} open t={copy(en)} />)
    fireEvent.click(screen.getByRole('button', { name: /Sign in with ChatGPT/ }))
    const finish = await screen.findByRole('button', { name: 'Finish sign-in' })
    fireEvent.click(finish)
    await vi.waitFor(() => {
      expect(driven.complete).toHaveBeenCalledWith('handle-1')
      expect(driven.close).toHaveBeenCalledTimes(1)
    })
  })

  it('reports a rejected exchange and stays open for another attempt', async () => {
    const driven = actions({ complete: vi.fn(async () => false) })
    render(<OpenAiSignIn cloud={false} status={{ signedIn: false }} actions={driven} open t={copy(en)} />)
    fireEvent.click(screen.getByRole('button', { name: /Sign in with ChatGPT/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Finish sign-in' }))
    await vi.waitFor(() => { expect(screen.getByRole('alert')).toBeTruthy() })
    expect(driven.close).not.toHaveBeenCalled()
  })

  it('names the stored plan and offers the way out when a session exists', () => {
    const driven = actions()
    render(
      <OpenAiSignIn cloud={false}
        status={{ signedIn: true, planType: 'team', activeUntil: '2027-03-12T00:00:00+00:00' }}
        actions={driven} open t={copy(en)}
      />,
    )
    expect(screen.getByText(/team/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    return vi.waitFor(() => { expect(driven.signOut).toHaveBeenCalledTimes(1) })
  })

  it('tells an account with a server that projects there use it too', () => {
    const view = (servers: CloudQuestioned['servers']) => <OpenAiSignInOverlay
      useExternalStatus={select => select({ signedIn: true })} useCloud={select => select({ ...cloud, servers })}
      useExternalDialogOpen={select => select({ open: true })} openAiSignIn={actions()} t={copy(pt)} />
    const mounted = render(view([]))
    expect(screen.queryByText(pt.openAiCloud)).toBeNull()
    mounted.rerender(view([{ id: 'one' as CloudServerId, name: 'Loja', status: 'running' }]))
    expect(screen.getByText(pt.openAiCloud)).toBeTruthy()
  })

  it('never renders a token, only the plan it belongs to', () => {
    const { container } = render(
      <OpenAiSignIn cloud={false} status={{ signedIn: true, planType: 'team' }} actions={actions()} open t={copy(en)} />,
    )
    const text = container.textContent ?? ''
    for (const secret of ['access-token', 'refresh-token', 'Bearer']) expect(text).not.toContain(secret)
  })

  it('localizes the flow in Portuguese', async () => {
    render(<OpenAiSignIn cloud={false} status={{ signedIn: false }} actions={actions()} open t={copy(pt)} />)
    expect(screen.getByText(/Use os modelos GPT/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Entrar com ChatGPT/ }))
    await vi.waitFor(() => { expect(screen.getByText(/Conclua o login na página/)).toBeTruthy() })
  })

  it('opens with a fresh authorization after an interrupted attempt', async () => {
    const driven = actions({ begin: vi.fn()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce({ url: 'https://auth.openai.com/authorize', handle: 'previous-handle' }) })
    const view = (open: boolean) => <OpenAiSignInOverlay
      useExternalStatus={select => select({ signedIn: false })}
      useCloud={select => select(cloud)}
      useExternalDialogOpen={select => select({ open })}
      openAiSignIn={driven} t={copy(en)} />
    const mounted = render(view(false))
    expect(screen.queryByRole('dialog')).toBeNull()
    mounted.rerender(view(true))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with ChatGPT' }))
    expect(await screen.findByRole('button', { name: 'Finish sign-in' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    mounted.rerender(view(false))
    mounted.rerender(view(true))
    expect(screen.queryByRole('button', { name: 'Finish sign-in' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeTruthy()
  })

  it('renders a generic plan without inventing a subscription tier', () => {
    render(<OpenAiSignIn cloud={false} status={{ signedIn: true }} actions={actions()} open t={copy(en)} />)
    expect(screen.getByText(en.openAiPlan)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
  })
})
