import { createToolResultMessage, type ToolResultMessage } from '@deepseek-ai/dsh-llm'
import { expect, it } from 'vitest'
import { observesSidebarOutcome, toolOutcome } from '../src/sidebar-outcome.ts'

const metadata = (text: string) => ({ type: 'text' as const, text })
const image = {
  type: 'image' as const,
  attachment: { attachmentId: 'test-attachment' as never, mediaType: 'image/png' as const, bytes: 12, width: 1, height: 1 },
}

it('keeps generic tool results and unsupported sidebar operations separate', () => {
  expect(observesSidebarOutcome('sidebar_browser_tabs')).toBe(true)
  expect(observesSidebarOutcome('other_tool')).toBe(false)
  const result = createToolResultMessage({ callId: 'test' as never, content: [], isError: false })
  const error = createToolResultMessage({ callId: 'test' as never, content: [], isError: true })
  expect(toolOutcome(result, undefined)).toBe('completed')
  expect(toolOutcome(error, undefined)).toBe('failed')
})

it('requires a declared sidebar result and actual screenshot attachment', () => {
  const evaluate = (name: string, content: ToolResultMessage['content']) =>
    toolOutcome(createToolResultMessage({ callId: 'test' as never, content, isError: false }), name)
  const capture = metadata('{"status":"viewport-captured"}')
  for (const content of [[], [metadata('{')], [metadata('{"dispatched":true}')],
    [metadata('x'.repeat(65_537))], [image], [capture, metadata('extra')]] as ToolResultMessage['content'][]) {
    expect(evaluate('sidebar_browser_screenshot', content)).toBe('failed')
  }
  expect(evaluate('sidebar_browser_screenshot', [capture])).toBe('failed')
  expect(evaluate('sidebar_browser_screenshot', [capture, image])).toBe('completed')
  expect(evaluate('sidebar_browser_screenshot', [metadata('{"status":"unexpected"}'), image])).toBe('failed')
  expect(evaluate('sidebar_browser_screenshot', [metadata('{"status":"needs-human-input"}')])).toBe('cancelled')
  expect(evaluate('sidebar_browser_act', [metadata('{"status":"applied","dispatched":false}')])).toBe('failed')
  expect(evaluate('sidebar_browser_act', [metadata('{"status":"applied","dispatched":true}')])).toBe('completed')
  expect(evaluate('sidebar_browser_open', [metadata('{"status":"verified"}')])).toBe('cancelled')
  expect(evaluate('sidebar_browser_act', [metadata('{"status":"verified","dispatched":false}')])).toBe('cancelled')
  expect(evaluate('sidebar_browser_act', [metadata('{"status":"verified","dispatched":true}')])).toBe('completed')
  expect(evaluate('sidebar_browser_tabs', [metadata('{"status":"listed"}')])).toBe('completed')
  expect(evaluate('other_tool', [metadata('{"status":"listed"}')])).toBe('failed')
})
