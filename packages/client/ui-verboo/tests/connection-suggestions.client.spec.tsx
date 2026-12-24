// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MutableSessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { ComponentProps } from 'react'
import { ConnectionSuggestion } from '../src/client/ConnectionSuggestion.tsx'
import { observeConnectionSuggestions } from '../src/client/connection-suggestions.ts'
import { pt } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const callId = brandString<SessionEvent<'tool/call'>['data']['callId']>('search-1')
const suggestion = { toolkit: 'github', name: 'GitHub' }
const turnSuggestion = { ...suggestion, turn: 1 }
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
  observation.shown(turnSuggestion)
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  expect(report).not.toHaveBeenCalled()
  observation.dispose()
})

it('rejects empty, oversized, malformed and already connected search results', () => {
  const source = new MutableSessionEventSource()
  const connections = accountConnections()
  connections.set({ profile: null, connections: null })
  const observation = observeConnectionSuggestions(source, connections, () => undefined)
  for (const entry of entries) source.append(entry)
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  connections.set({ profile: { id: 'owner' }, connections: { accounts: [{ toolkit: 'github', status: 'connected' }] } })
  const result = events[2]
  for (const text of [undefined, 'x'.repeat(8193), 'null', '{}', '{"connectionSuggestion":{}}',
    '{"connectionSuggestion":{"toolkit":"invalid name","name":"Invalid"}}', JSON.stringify({ connectionSuggestion: suggestion })]) {
    source.append({ type: 'event', event: events[0] })
    source.append({ type: 'event', event: events[1] })
    source.append({ type: 'event', event: { ...result, data: { ...result.data,
      message: { ...result.data.message, content: text === undefined ? [] : [{ type: 'text', text }] } } } })
    expect(observation.suggestion.getSnapshot()).toBeUndefined()
  }
  connections.set({ profile: null, connections: null })
  source.replace(entries, false)
  source.prepend([], false)
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  observation.dispose()
})

it('shows an offer only under the originating turn and opens that service when clicked', () => {
  const source = new MutableSessionEventSource()
  const report = vi.fn()
  const open = vi.fn()
  const observation = observeConnectionSuggestions(source, accountConnections(), () => report)
  for (const entry of entries) source.append(entry)
  source.append({ type: 'event', event: {
    type: 'turn/end', seq: SessionSeq(4), time: 2, data: { turn: 1, reason: { kind: 'completed' } },
  } })
  let intersect: ((visible: boolean) => void) | undefined
  type VisibilityEntry = Pick<IntersectionObserverEntry, 'target' | 'isIntersecting' | 'intersectionRatio'>
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly onChange: (entries: VisibilityEntry[]) => void) {}
    observe(target: Element) {
      intersect = (visible) => { this.onChange([{ target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]) }
    }
    disconnect() {}
  })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const props: Omit<ComponentProps<typeof ConnectionSuggestion>, 'turn'> = {
    useConnectionSuggestion: select => select(observation.suggestion.getSnapshot()),
    useConnectionCatalog: select => select({ connections: { available: true, accounts: [],
      toolkits: [{ slug: 'github', name: 'GitHub', available: true }] } }),
    loadConnectionCatalog: vi.fn(),
    showConnectionSuggestion: (suggestion) => { observation.shown(suggestion) },
    openSuggestedConnection: open,
    t,
  }
  render(<>
    <ConnectionSuggestion {...props} turn={{ turn: 1 }} />
    <ConnectionSuggestion {...props} turn={{ turn: 2 }} />
  </>)
  const card = screen.getByRole('button', { name: 'Conectar GitHub' })
  expect(card.querySelector('svg path[fill="currentColor"]')).not.toBeNull()
  expect(open).not.toHaveBeenCalled()
  if (intersect === undefined) throw new Error('Missing visibility observer')
  intersect(true)
  expect(report).not.toHaveBeenCalled()
  visibility.mockReturnValue('visible')
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  intersect(true)
  expect(report).toHaveBeenCalledExactlyOnceWith('github')
  fireEvent.click(card)
  expect(open).toHaveBeenCalledExactlyOnceWith('github')
  observation.dispose()
})

it('offers the action without reporting an impression when visibility cannot be observed', () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const report = vi.fn()
  render(<ConnectionSuggestion
    useConnectionSuggestion={select => select(turnSuggestion)}
    useConnectionCatalog={select => select({ connections: null })}
    loadConnectionCatalog={vi.fn()} showConnectionSuggestion={report} openSuggestedConnection={vi.fn()}
    t={t} turn={{ turn: 1 }}
  />)
  expect(screen.getByRole('button', { name: 'Conectar GitHub' })).toBeTruthy()
  expect(report).not.toHaveBeenCalled()
})

it('dismisses the live suggestion only when the owning account connects that service', () => {
  const source = new MutableSessionEventSource()
  const connections = accountConnections()
  const report = vi.fn()
  const observation = observeConnectionSuggestions(source, connections, () => report)
  for (const entry of entries) source.append(entry)
  const value = observation.suggestion.getSnapshot()
  expect(value).toEqual(turnSuggestion)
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
  expect(observation.suggestion.getSnapshot()).toEqual(turnSuggestion)
  connections.set({ profile: { id: 'another-owner' }, connections: null })
  expect(observation.suggestion.getSnapshot()).toBeUndefined()
  observation.dispose()
})
