/** Contextual offers from new connection-search results in one conversation. */
import type { SessionEventLikeEntry, SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** The verified service details needed to render an offer. */
export interface ConnectionSuggestion {
  readonly toolkit: string
  readonly name: string
  readonly turn: number
}

type ConnectionState = {
  readonly profile: { readonly id: string | null } | null
  readonly connections: { readonly accounts: readonly { readonly toolkit: string; readonly status: string }[] } | null
}

function suggestionFrom(turn: number, text: string | undefined): ConnectionSuggestion | undefined {
  if (text === undefined || text.length > 8192) return
  try {
    const result: unknown = JSON.parse(text)
    if (typeof result !== 'object' || result === null || !('connectionSuggestion' in result)) return
    const value = result.connectionSuggestion
    if (typeof value !== 'object' || value === null || !('toolkit' in value) || !('name' in value)) return
    if (typeof value.toolkit === 'string' && /^[a-z0-9_]{1,64}$/.test(value.toolkit) &&
      typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 120) {
      return { toolkit: value.toolkit, name: value.name, turn }
    }
  } catch (_error) {
    // An unrecognized tool result has no offer to render.
  }
}

/**
 * Accept only suggestion results produced by live search calls in the active turn.
 * @param events - one bound session's event source.
 * @param connections - the current account and its confirmed Connections state.
 * @param beginObservation - capture the owning telemetry context when the offer is produced.
 * @returns the current offer, visible-impression action, and subscription disposer.
 */
export function observeConnectionSuggestions(
  events: SessionEventSource,
  connections: ObservableSnapshot<ConnectionState>,
  beginObservation: () => ((toolkit: string) => void) | undefined,
): {
  suggestion: SnapshotStore<ConnectionSuggestion | undefined>
  dispose(): void
  shown(value: ConnectionSuggestion): void
} {
  const suggestion = createSnapshotStore<ConnectionSuggestion | undefined>(undefined)
  const searchCalls = new Set<string>()
  const seenToolkits = new Set<string>()
  let accountId = connections.getSnapshot().profile?.id ?? undefined
  let currentTurn: number | undefined
  let report: ReturnType<typeof beginObservation>
  const clearSuggestion = () => {
    report = undefined
    if (suggestion.getSnapshot() !== undefined) suggestion.set(undefined)
  }
  const reset = (turn?: number) => {
    currentTurn = turn
    searchCalls.clear()
    seenToolkits.clear()
    clearSuggestion()
  }
  const alreadyConnected = (toolkit: string) =>
    connections.getSnapshot().connections?.accounts.some(account => account.toolkit === toolkit && account.status === 'connected') === true
  const trackSearch = ({ event }: SessionEventLikeEntry) => {
    if (event.type === 'tool/call' && event.data.turn === currentTurn && event.data.name === 'connections_search') {
      searchCalls.add(event.data.callId)
    }
    return event.type === 'tool/result' && event.data.turn === currentTurn &&
      searchCalls.delete(event.data.message.toolCallId) && !event.data.message.isError ? event.data.message : undefined
  }
  const seedPendingSearches = (entries: readonly SessionEventLikeEntry[]) => {
    // A binding may be opened mid-turn. Rebuild pending calls without re-showing settled results.
    const boundary = entries.findLastIndex(({ event }) => event.type === 'turn/start' || event.type === 'turn/end')
    const event = entries[boundary]?.event
    reset(event?.type === 'turn/start' && accountId !== undefined ? event.data.turn : undefined)
    if (currentTurn !== undefined) {
      for (const entry of entries.slice(boundary + 1)) trackSearch(entry)
    }
  }
  const stopConnections = connections.subscribe(() => {
    const nextAccountId = connections.getSnapshot().profile?.id ?? undefined
    if (accountId !== nextAccountId) {
      accountId = nextAccountId
      reset()
    }
    const value = suggestion.getSnapshot()
    if (value !== undefined && alreadyConnected(value.toolkit)) clearSuggestion()
  })
  seedPendingSearches(events.getSnapshot().entries)
  const stopEvents = events.subscribe(() => {
    const { change } = events.getSnapshot()
    if (change.kind === 'replace') {
      seedPendingSearches(change.entries)
      return
    }
    if (change.kind !== 'append') return
    for (const entry of change.entries) {
      const { event } = entry
      if (event.type === 'turn/start') reset(accountId === undefined ? undefined : event.data.turn)
      if (event.type === 'turn/end' && event.data.turn === currentTurn) {
        currentTurn = undefined
        searchCalls.clear()
      }
      const result = trackSearch(entry)
      if (currentTurn === undefined || result === undefined) continue
      const next = suggestionFrom(currentTurn, result.content.find(part => part.type === 'text')?.text)
      if (next === undefined || seenToolkits.has(next.toolkit) || alreadyConnected(next.toolkit)) continue
      seenToolkits.add(next.toolkit)
      report = beginObservation()
      suggestion.set(next)
    }
  })
  return {
    suggestion,
    dispose() {
      report = undefined
      stopEvents()
      stopConnections()
    },
    shown(value: ConnectionSuggestion) {
      if (suggestion.getSnapshot() !== value) return
      const observe = report
      report = undefined
      observe?.(value.toolkit)
    },
  }
}
