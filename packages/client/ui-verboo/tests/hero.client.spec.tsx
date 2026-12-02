// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { sessionSnapshot } from '@deepseek-ai/dsh-client-test-runtime'
import { FirstMessageSuggestion, Hero, RunningIndicator } from '../src/client/Hero.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import { pt } from '../src/client/locales.ts'

afterEach(cleanup)
const copy: Readonly<Record<string, string>> = pt
const t: ComponentProps<typeof Hero>['t'] = key => copy[key] ?? key

it('renders the first-open heading and an aria-hidden running indicator', () => {
  const { container } = render(<><Hero t={t} /><RunningIndicator /></>)
  expect(screen.getByRole('heading', { name: pt.homeTitle })).toBeTruthy()
  expect(container.querySelector('[data-verboo-running]')?.getAttribute('aria-hidden')).toBe('true')
})

it('offers an editable first message only after observing an empty installation', () => {
  const id = 'first-conversation' as SessionId
  const state = initialProductSnapshot()
  let list: SessionListState = { ids: [], byId: {}, phase: 'pending', projectionsBySession: {} }
  type Props = ComponentProps<typeof FirstMessageSuggestion>
  const props: Props = {
    session: { ...sessionSnapshot(id), blank: true },
    input: { draft: '', attachmentIds: [], draftRev: 0, phase: 'plain', occurrences: [], queue: [] },
    t,
    useProduct: select => select(state),
    useSessionList: select => select(list),
    fillFirstMessage: vi.fn(),
  }
  const view = render(<FirstMessageSuggestion {...props} />)
  expect(screen.queryByRole('button')).toBeNull()
  state.profile = { id: 'fixture' as AccountUserId, name: 'Fixture', contact: null }
  view.rerender(<FirstMessageSuggestion {...props} />)
  expect(screen.queryByRole('button')).toBeNull()
  const row = { id, blank: false, running: false, displayTitle: 'Previous conversation', updatedAt: 0, retainedBy: {} }
  list = { ids: [id], byId: { [id]: row }, phase: 'ready', projectionsBySession: {} }
  view.rerender(<FirstMessageSuggestion {...props} />)
  expect(screen.queryByRole('button')).toBeNull()
  list = { ...list, byId: { [id]: { ...row, blank: true, displayTitle: 'New conversation' } } }
  for (const change of [
    { session: { ...props.session, blank: false } },
    { input: { ...props.input, phase: 'sending' } },
    { input: { ...props.input, draft: 'Keep my own draft' } },
    { input: { ...props.input, attachmentIds: ['fixture-attachment' as Props['input']['attachmentIds'][number]] } },
  ] satisfies Partial<Props>[]) {
    view.rerender(<FirstMessageSuggestion {...props} {...change} />)
    expect(screen.queryByRole('button')).toBeNull()
  }
  view.rerender(<FirstMessageSuggestion {...props} />)
  fireEvent.click(screen.getByRole('button', { name: pt.firstReplySuggestionLabel }))
  expect(props.fillFirstMessage).toHaveBeenCalledExactlyOnceWith(pt.firstReplySuggestionPrompt)
})
