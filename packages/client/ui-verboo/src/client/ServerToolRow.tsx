/** Transcript view of one server tool call. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Glyph } from './Glyph.tsx'
import type { Key } from './locales.ts'
import css from './Plans.module.css'

function outcome(text: string | undefined): Key {
  let value: unknown
  try { value = JSON.parse(text ?? '') } catch { return 'serverCommandFailed' }
  if (typeof value !== 'object' || value === null) return 'serverCommandFailed'
  const result = value as Record<string, unknown>
  if (result.ok === true) return 'queued' in result ? 'serverCommandSent' : 'serverStatusRead'
  switch (result.code) {
    case 'not_approved':
    case 'cancelled': return 'billingConversationDeclined'
    case 'account_changed': return 'billingConversationAccountChanged'
    case 'server_required': return 'serverChoose'
    case 'server_not_ready': return 'serverNotReady'
    case 'confirm_on_servers_page': return 'serverReinstallOnPage'
    default: return 'serverCommandFailed'
  }
}

/**
 * Show what happened to a server without exposing raw tool output.
 * @param props - projected call stage and current locale.
 * @returns the compact server row, including its pending state.
 */
export function ServerToolRow({ toolName, phase, block, t }: ToolCallViewProps & PropsLocale<'verboo'>) {
  const settled = phase === 'result'
  const detail = settled ? outcome(block.content.find(item => item.type === 'text')?.text) : 'loading'
  return <div className={css.billingToolRow} data-tool={toolName} data-state={settled ? 'settled' : 'pending'}>
    <Glyph name="server" size={15} />
    <span><strong>{t('servers')}</strong><span>{t(detail)}</span></span>
  </div>
}
