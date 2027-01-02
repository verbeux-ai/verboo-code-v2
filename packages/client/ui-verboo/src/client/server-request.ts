/** Shows what a conversation on a server needs from the user, in place of its message field. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { ServerRequest, ServerRequestOutcome } from '@deepseek-ai/dsh-browser-use-verboo-server/types'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ServerRequestCard } from './ServerRequestCard.tsx'
import { vaultAnswer } from './vault-commands.ts'

/** A request that no one answered yet. */
export interface PendingServerRequest {
  /** Names the domain among the requests of a conversation. */
  readonly kind: 'server-request'
  /** Identity of this request. */
  readonly key: string
  /** Conversation that waits. */
  readonly sessionId: SessionId
  /** What the user is asked for. */
  readonly request: ServerRequest
  /** Tell the conversation what the user did. Only the first answer counts. */
  readonly answer: (outcome: ServerRequestOutcome) => void
}

declare module '@deepseek-ai/dsh-client-ui-session/client' {
  interface SessionPendingInteractionMap {
    /** Secret or step in a page that a conversation on a server waits for. */
    'server-request': PendingServerRequest
  }
}

/**
 * Follow the requests of every conversation that works on a server.
 * @param ctx - window services.
 */
export function showServerRequests(ctx: Context): void {
  const publish = ctx.uiSession.registerPendingInteraction<PendingServerRequest>(() => 1)
  let count = 0
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer', priority: 2, locale: 'verboo',
    select: ({ pendingInteraction }: ComposerChainProps) => pendingInteraction?.kind === 'server-request' ? pendingInteraction : null,
    inject: sessionId => ({
      saveSecret: vaultAnswer(ctx, sessionId),
      showPage: () => { ctx.get('serverBrowserPanel')?.show(sessionId) },
    }),
  }, ServerRequestCard))
  ctx.remote.$on('verboo-server/request', async function ({ request, signal }, next) {
    const sessionId = ctx.sessions.scopeOf(this)
    if (sessionId === undefined) return next()
    const answered = Promise.withResolvers<ServerRequestOutcome | null>()
    const ended = Promise.withResolvers<void>()
    const end = (): void => { answered.resolve(null) }
    const withdraw = publish({ kind: 'server-request', key: `server-request:${String(count++)}`, sessionId, request, answer: answered.resolve }, () => {
      end()
      return ended.promise
    })
    signal?.addEventListener('abort', end, { once: true })
    if (signal?.aborted === true) end()
    try {
      return await answered.promise ?? await next()
    } finally {
      signal?.removeEventListener('abort', end)
      withdraw()
      ended.resolve()
    }
  })
}
