/** Transcript view of one server tool call. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Glyph } from './Glyph.tsx'
import type { Key } from './locales.ts'
import css from './Plans.module.css'

/** Read the JSON object of a call or of its result. Anything else is an empty one. */
export function parsed(text: string | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? '')
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  } catch { return {} }
}

function outcome(result: Record<string, unknown>): Key {
  if (result.ok === true) {
    if ('exitCode' in result) return result.exitCode !== 0 ? 'serverCommandExited' : 'files' in result ? 'serverFilesSent' : 'serverCommandRan'
    return 'queued' in result ? 'serverCommandSent' : 'serverStatusRead'
  }
  switch (result.code) {
    case 'not_approved':
    case 'cancelled': return 'billingConversationDeclined'
    case 'account_changed': return 'billingConversationAccountChanged'
    case 'server_required': return 'serverChoose'
    case 'server_stopped':
    case 'server_not_ready': return 'serverNotReady'
    case 'server_unverified':
    case 'server_unreachable': return 'serverUnreachable'
    case 'connection_lost': return 'serverConnectionLost'
    case 'confirm_on_servers_page': return 'serverReinstallOnPage'
    default: return 'serverCommandFailed'
  }
}

/**
 * Show what happened to a server and the command that ran, without its raw output.
 * @param props - projected call stage and current locale.
 * @returns the compact server row, including its pending state.
 */
export function ServerToolRow({ toolName, phase, block, t }: ToolCallViewProps & PropsLocale<'verboo'>) {
  const settled = phase === 'result'
  const detail = settled ? outcome(parsed(block.content.find(item => item.type === 'text')?.text)) : 'loading'
  const { command } = settled ? parsed(block.call?.argsRaw) : {}
  return <div className={css.billingToolRow} data-tool={toolName} data-state={settled ? 'settled' : 'pending'}>
    <Glyph name="server" size={15} />
    <span><strong>{t('servers')}</strong><span>{t(detail)}</span></span>
    {typeof command === 'string' && <code title={command}>{command}</code>}
  </div>
}
