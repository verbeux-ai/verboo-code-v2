/** Gives the floating bar of computer control the conversations, the language and the theme of this window. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { NativeComputerUse } from '@deepseek-ai/dsh-client-external-links/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ComputerUse } from './computer-use.ts'
import type { PaneSnapshot } from './panes/controller.ts'
import { leaves } from './panes/layout.ts'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** A message of the floating bar on its way to its conversation. */
    verbooComputer: unknown
  }
}

/** Tool whose permission the bar can answer; every other question needs the details of the conversation. */
const toolName = 'desktop_computer_use'

/**
 * Read what the last turn answered so far.
 * @param binding - open conversation.
 * @returns the last text of its current or last turn.
 */
function lastAnswer(binding: SessionBinding | undefined): string {
  const entries = binding?.eventSource.getSnapshot().entries ?? []
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const event = entries[index]?.event
    if (event?.type === 'turn/start') return ''
    if (event?.type !== 'assistant/message') continue
    const text = event.data.message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('').trim()
    if (text !== '') return text
  }
  return ''
}

/**
 * Connect the native computer control to this window for the life of the context.
 * @param ctx - product-scoped Client context.
 * @param panes - conversations on screen and the focused one.
 * @param native - bridge of the desktop application.
 * @returns the owner of the switch and of the bar.
 */
export function installComputerUse(ctx: Context, panes: ObservableSnapshot<PaneSnapshot>, native: NativeComputerUse): ComputerUse {
  const t = ctx.locale.bind('verboo')
  let watched: SessionBinding | undefined
  let unwatch: (() => void) | undefined
  const computer = new ComputerUse(native, {
    focused: () => {
      const { layout } = panes.getSnapshot()
      return leaves(layout.root).find(pane => pane.id === layout.focused)?.sessionId ?? null
    },
    read: (id) => {
      const binding = ctx.sessions.binding(id)
      const status = ctx.uiSession.sessionStatus.getSnapshot().get(id)
      if (binding === undefined && status === undefined) return undefined
      const pending = status?.pendingInteraction
      const own = pending?.kind === 'approval' && pending.toolName === toolName ? pending : undefined
      return {
        running: status?.running === true,
        text: pending !== undefined && own === undefined ? t('computerBarWaiting') : lastAnswer(binding),
        question: own && {
          key: own.key,
          title: own.displayReason === undefined ? own.reason ?? t('computerTitle') : ctx.locale.resolveText(own.displayReason),
          answer: (allowed) => { if (own.answerable) void own.answer(allowed ? 'allowed-once' : 'rejected') },
        },
      }
    },
    watch: (id) => {
      const binding = id === null ? undefined : ctx.sessions.binding(id)
      if (binding === watched) return
      unwatch?.()
      watched = binding
      unwatch = binding?.eventSource.subscribe(() => {
        const { change } = binding.eventSource.getSnapshot()
        // Streamed fragments arrive many times a second and the bar shows finished texts.
        if (change.kind !== 'append' || change.entries.some(({ event }) => event.type === 'assistant/message' || event.type === 'turn/start')) {
          computer.sync()
        }
      })
    },
    send: async (id, text) => {
      let target = id
      try {
        if (target === null) {
          const [project] = ctx.workspaces.list.getSnapshot().items
          if (project === undefined) return { refused: t('computerSendFailed') }
          target = await ctx.uiWorkspace.connectWorkspace(project.workspaceId)
          ctx.uiWorkspace.openSession(target)
        }
        const block = ctx.conversation.blocks.storeFor(target).getSnapshot()
        if (block !== undefined) return { refused: block.reason }
        const conversation = ctx.sessions.retain(target, { source: 'verbooComputer' })
        try {
          const { session } = await conversation.ready
          const result = await session.prompt([{ type: 'text', text }], 'queue')
          return result.ok ? { sent: target } : { refused: t('computerSendFailed') }
        } finally {
          conversation.release()
        }
      } catch (_error) {
        // The conversation reports its own failure; the bar keeps the message and says that it was not sent.
        return { refused: t('computerSendFailed') }
      }
    },
    stop: async (id) => {
      // A subagent stops with the conversation that started it.
      let root = id
      for (let from: SessionId | undefined = id; from !== undefined; from = ctx.sessions.subagentAddress(from)?.parentSessionId) root = from
      const result = await ctx.remote.session.cancel({ sessionId: root })
      if (!result.ok) throw new Error(`The conversation did not stop: ${result.error.code}`)
    },
    appearance: () => ({
      language: ctx.locale.getLocale().active,
      dark: ctx.theme.getTheme().active.colorScheme === 'dark',
      labels: {
        placeholder: t('computerBarPlaceholder'), send: t('computerBarSend'), stop: t('computerBarStop'), show: t('computerBarShow'),
        hide: t('computerBarHide'), allow: t('computerAllow'), reject: t('computerReject'),
      },
    }),
  })
  ctx.effect(() => {
    const stops = [panes.subscribe(computer.sync), ctx.uiSession.sessionStatus.subscribe(computer.sync)]
    return () => {
      for (const stop of stops) stop()
      unwatch?.()
      computer.dispose()
    }
  }, 'Verboo: computer control')
  ctx.on('theme/change', computer.sync)
  ctx.on('locale/change', computer.sync)
  return computer
}
