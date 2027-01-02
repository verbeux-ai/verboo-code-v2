/** Tells in one line what became of a secret that the assistant asked for. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { Key } from './locales.ts'
import { Glyph } from './Glyph.tsx'
import { parsed } from './ServerToolRow.tsx'
import row from './Plans.module.css'

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

const outcomes: Readonly<Record<string, Key>> = { 'saved': 'vaultAskSaved', 'declined': 'vaultAskDeclined', 'no-answer': 'vaultAskAway' }

/**
 * Show the request by the name of its service. The form is in place of the message field.
 * @param props - call stage.
 * @returns one compact row.
 */
export function VaultRequestRow({ phase, block, t, toolName }: ToolCallViewProps & PropsLocale<'verboo'>) {
  const call = parsed(phase === 'preparing' ? undefined : phase === 'start' ? block.argsRaw : block.call?.argsRaw)
  const settled = phase === 'result'
  const status = settled ? text(parsed(block.content.find(item => item.type === 'text')?.text).status) : ''
  return <div className={row.billingToolRow} data-tool={toolName} data-state={settled ? 'settled' : 'pending'}>
    <Glyph name="shield-check" size={15} />
    <span>
      <strong>{text(call.name) || text(call.site) || t('vault')}</strong>
      <span>{t(settled ? outcomes[status] ?? 'vaultAskClosed' : phase === 'start' ? 'executionWaiting' : 'loading')}</span>
    </span>
  </div>
}
