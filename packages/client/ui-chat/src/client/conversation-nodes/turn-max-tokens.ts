import type { Context } from '@deepseek-ai/cordis'
import type {
  ConversationMatch, ConversationNodeContext, ConversationNodeDefinition, TurnMaxTokensNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { CHAT_SYNTHETIC_SEQ_OFFSETS, chatNode } from './common.ts'

declare module '../contract/chat-nodes.ts' {
  interface ChatNodeDataMap {
    /** Turn ended by the per-request output-token cap. */
    'turn-max-tokens': TurnMaxTokensNode
  }
}

/**
 * Read the parent turn only from a well-formed internal continuation.
 * @param source - source of a durable user-role input.
 * @returns owning turn, or undefined for ordinary messages and unknown formats.
 */
export function recoveryParent(source: { readonly kind: string }): number | undefined {
  if (source.kind === 'verboo-output-recovery' && 'parentTurn' in source
    && typeof source.parentTurn === 'number' && Number.isSafeInteger(source.parentTurn) && source.parentTurn > 0
    && 'root' in source && typeof source.root === 'string' && source.root.length > 0) return source.parentTurn
}

interface TurnMaxTokensState {
  readonly turn: number
  readonly seq: number
  readonly time: number
}

function lastStep(context: ConversationNodeContext<TurnMaxTokensState>): number {
  const location = context.start?.location ?? context.matches[0]?.location
  if (location?.kind !== 'turn' && location?.kind !== 'step') return 0
  return location.turn.steps.at(-1)?.step ?? 0
}

/**
 * Anchor the notice between the closing Assistant and the turn-tail so the
 * tail stays the turn's last Chat node and keeps its branch action enabled.
 * Without a closing text Assistant there is no branch action to protect, and
 * the turn/end seq keeps the notice at the truncation point.
 */
function noticeAnchor(context: ConversationNodeContext<TurnMaxTokensState>, seq: number): number {
  const location = context.start?.location ?? context.matches[0]?.location
  if (location?.kind !== 'turn' && location?.kind !== 'step') return seq
  const closing = location.turn.data.get('turn-tail')?.closing
  return closing === null || closing === undefined
    ? seq
    : closing.finalNode.seq + CHAT_SYNTHETIC_SEQ_OFFSETS.maxTokensNotice
}

function stateFrom(match: ConversationMatch): TurnMaxTokensState | undefined {
  if (match.event.type !== 'turn/end' || match.event.data.reason.kind !== 'max-tokens') return undefined
  return { turn: match.event.data.turn, seq: match.event.seq, time: match.event.time }
}

/** Notice Definition for a turn the provider ended at its output-token cap. */
export const turnMaxTokensDefinition: ConversationNodeDefinition<TurnMaxTokensState> = {
  kind: 'turn-max-tokens',
  target: 'chat',
  match: (event) => {
    if (event.type === 'user/message') {
      const parent = recoveryParent(event.data.source)
      if (parent !== undefined) return { id: String(parent), role: 'update' }
    }
    if (event.type === 'turn/end' && event.data.reason.kind === 'max-tokens') {
      return { id: String(event.data.turn), role: 'start' }
    }
    return null
  },
  start: (_context, match) => {
    const state = stateFrom(match)
    if (state === undefined) throw new Error('turn-max-tokens start requires a max-tokens turn/end')
    return state
  },
  update: context => context.state,
  buildViewNode: (context) => {
    const state = context.state
    if (state === undefined) return null
    const linked = context.matches.find(match => match.event.type === 'user/message')?.location
    const next = linked?.kind === 'step' && linked.turn.turn === state.turn + 1 && linked.step.step === 1
      ? linked.turn : undefined
    const terminal = next?.end?.data.reason.kind
    // A second cut has its own notice. Never hide the original for an unrelated completion.
    if (terminal === 'max-tokens') return null
    const final = next?.steps.at(-1)?.data.get('assistant-step')
    const visible = final?.finalNode && final.blocks.some(block => block.kind === 'text' && block.text.trim())
    const node: TurnMaxTokensNode = {
      ...next && !terminal ? { recovery: 'running' as const }
        : terminal === 'completed' && visible ? { recovery: 'resumed' as const } : {},
      kind: 'turn-max-tokens',
      seq: state.seq,
      time: state.time,
      turn: state.turn,
      step: lastStep(context),
    }
    return chatNode(context, 'turn-max-tokens', noticeAnchor(context, state.seq), node, { groupTree: 'turn' })
  },
}

/**
 * Register the max-tokens turn-end notice contribution.
 * @param ctx - owning UI Conversation context.
 */
export function registerTurnMaxTokensConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(turnMaxTokensDefinition)
}
