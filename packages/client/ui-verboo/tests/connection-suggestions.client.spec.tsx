// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MutableSessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import { ConnectionSuggestion } from '../src/client/ConnectionSuggestion.tsx'
import { observeConnectionSuggestions } from '../src/client/connection-suggestions.ts'
import { pt } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const callId = brandString<SessionEvent<'tool/call'>['data']['callId']>('search-1')
const suggestion = { toolkit: 'github', name: 'GitHub' }
const t = makeTranslate(pt)
const events = [
  { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } },
  { type: 'tool/call', seq: SessionSeq(2), time: 1, data: { turn: 1, step: 1, callId, name: 'connections_search', arguments: '{}' } },
  { type: 'tool/result', seq: SessionSeq(3), time: 1, surfaceOp: 'append', data: { turn: 1, step: 1, message: {
    id: brandString<SessionEvent<'tool/result'>['data']['message']['id']>('search-result'),
    role: 'tool',
    source: { kind: 'tool', callId },
    toolCallId: callId,
    isError: false,
    content: [{ type: 'text', text: JSON.stringify({ connectionSuggestion: suggestion }) }],
  } } },
] satisfies readonly [SessionEvent<'turn/start'>, SessionEvent<'tool/call'>, SessionEvent<'tool/result'>]
const entries = events.map(event => ({ type: 'event' as const, event }))

function accountConnections() {
  return createSnapshotStore<{
    profile: { id: string } | null
    connections: { accounts: { toolkit: string; status: string }[] } | null
  }>({ profile: { id: 'owner' }, connections: null })
}

it('does not reconstruct impressions from historical suggestions or arbitrary tool output', () => {
  const source = new MutableSessionEventSource()
  const report = vi.fn()
  const observation = observeConnectionSuggestions(source, accountConnections(), () => report)
  source.replace(entries, false)
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  const [start, call, result] = entries
  if (start === undefined || call?.event.type !== 'tool/call' || result === undefined) throw new Error('Missing fixtures')
  source.append(start)
  source.append({ type: 'event', event: { ...call.event, data: { ...call.event.data, name: 'other_tool' } } })
  source.append(result)
  observation.shown(suggestion)
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  expect(report).not.toHaveBeenCalled()
  observation.dispose()
})

it('shows a connection offer once when visible and opens the requested service only on click', () => {
  const source = new MutableSessionEventSource()
  const report = vi.fn()
  const open = vi.fn()
  const observation = observeConnectionSuggestions(source, accountConnections(), () => report)
  for (const entry of entries) source.append(entry)
  let intersect: ((visible: boolean) => void) | undefined
  type VisibilityEntry = Pick<IntersectionObserverEntry, 'target' | 'isIntersecting' | 'intersectionRatio'>
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly onChange: (entries: VisibilityEntry[]) => void) {}
    observe(target: Element) {
      intersect = visible => this.onChange([{ target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }])
    }
    disconnect() {}
  })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  render(<ConnectionSuggestion
    useConnectionSuggestion={select => select(observation.suggestion.getSnapshot())}
    showConnectionSuggestion={observation.shown}
    openSuggestedConnection={open}
    t={t}
  />)
  expect(screen.getByText('Conecte GitHub para usar este serviço na conversa.')).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
  if (intersect === undefined) throw new Error('Missing visibility observer')
  intersect(true)
  expect(report).not.toHaveBeenCalled()
  visibility.mockReturnValue('visible')
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  intersect(true)
  expect(report).toHaveBeenCalledExactlyOnceWith('github')
  fireEvent.click(screen.getByRole('button', { name: 'Abrir Conexões' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('github')
  observation.dispose()
})

it('dismisses the live suggestion only when the owning account connects that service', () => {
  const source = new MutableSessionEventSource()
  const connections = accountConnections()
  const report = vi.fn()
  const observation = observeConnectionSuggestions(source, connections, () => report)
  for (const entry of entries) source.append(entry)
  const value = observation.suggestion.getSnapshot()
  expect(value).toEqual(suggestion)
  connections.set({ profile: { id: 'owner' }, connections: { accounts: [
    { toolkit: 'github', status: 'pending' }, { toolkit: 'linear', status: 'connected' },
  ] } })
  expect(observation.suggestion.getSnapshot()).toBe(value)
  connections.set({ profile: { id: 'owner' }, connections: { accounts: [{ toolkit: 'github', status: 'connected' }] } })
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  if (value !== undefined) observation.shown(value)
  expect(report).not.toHaveBeenCalled()
  observation.dispose()
})

it('continues a pending search after attaching midway and clears the offer on account replacement', () => {
  const source = new MutableSessionEventSource()
  const connections = accountConnections()
  const [start, call, result] = entries
  if (start === undefined || call === undefined || result === undefined) throw new Error('Missing fixtures')
  source.replace([start, call], false)
  const observation = observeConnectionSuggestions(source, connections, () => undefined)
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  source.append(result)
  expect(observation.suggestion.getSnapshot()).toEqual(suggestion)
  connections.set({ profile: { id: 'another-owner' }, connections: null })
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  observation.dispose()
})
