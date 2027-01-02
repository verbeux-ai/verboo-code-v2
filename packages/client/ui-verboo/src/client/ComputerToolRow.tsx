/** Transcript view of one step of computer control. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Glyph } from './Glyph.tsx'
import type { Key } from './locales.ts'
import css from './Plans.module.css'

/** Tool key matched by the transcript slot. */
export const computerToolName = 'desktop_computer_use'

const steps = new Map<unknown, Key>([
  ['windows', 'computerWindows'], ['open_app', 'computerOpened'], ['screenshot', 'computerLooked'],
  ['click', 'computerClicked'], ['double_click', 'computerClicked'], ['right_click', 'computerClicked'],
  ['move', 'computerPointed'], ['drag', 'computerDragged'], ['type_text', 'computerTyped'],
  ['press_keys', 'computerPressed'], ['scroll', 'computerScrolled'],
  ['wait_for_user', 'computerWaited'],
])

function field(text: string | undefined, name: string): unknown {
  try {
    const value: unknown = JSON.parse(text ?? '')
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined
  } catch {
    // A failed step records a sentence for the model instead of JSON.
    return undefined
  }
}

/**
 * Name the step and its application, without what was typed or read.
 * @param props - projected call stage and current locale.
 * @returns the compact row, including its pending state.
 */
export function ComputerToolRow({ toolName, phase, block, t }: ToolCallViewProps & PropsLocale<'verboo'>) {
  const settled = phase === 'result'
  const step = settled && !block.isError ? steps.get(field(block.call?.argsRaw, 'action')) : undefined
  const app = settled ? field(block.content.find(item => item.type === 'text')?.text, 'app') : undefined
  return <div className={css.billingToolRow} data-tool={toolName} data-state={settled ? 'settled' : 'pending'}>
    <Glyph name="monitor" size={15} />
    <span>
      <strong>{t('computerTool')}</strong>
      <span>{t(settled ? step ?? 'computerNotDone' : 'computerWorking')}{typeof app === 'string' && ` · ${app}`}</span>
    </span>
  </div>
}
