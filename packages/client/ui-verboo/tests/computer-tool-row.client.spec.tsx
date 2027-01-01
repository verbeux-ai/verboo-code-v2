// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { ComputerToolRow, computerToolName as toolName } from '../src/client/ComputerToolRow.tsx'
import { pt } from '../src/client/locales.ts'

afterEach(cleanup)
const t = (key: keyof typeof pt) => pt[key]

function show(args: string, text: string | undefined, isError = false, phase = 'result') {
  const block: ToolResultNode = {
    kind: 'tool-result', seq: 2, time: 2, callId: 'step', name: toolName, args: PartialArguments.fromText(args),
    call: { name: toolName, argsRaw: args }, callTime: 1, content: text === undefined ? [] : [{ type: 'text', text }], isError, subCalls: [],
  }
  const props = { phase, callId: 'step', toolName, block, t } as ComponentProps<typeof ComputerToolRow>
  return render(<ComputerToolRow {...props} />).container.textContent
}

it('names the step and the application without what was typed', () => {
  expect(show('{"action":"type_text","text":"segredo"}', '{"window_id":7,"app":"Notas","title":"Particular"}')).toBe('ComputadorDigitou · Notas')
  expect(show('{"action":"windows"}', '{"windows":[]}')).toBe('ComputadorViu as janelas abertas')
})

it('tells a running step from one that was not completed', () => {
  expect(show('{"action":"click"}', undefined, false, 'call')).toBe('ComputadorTrabalhando')
  for (const [args, text, failed] of [
    ['{"action":"click"}', 'The user turned computer control off.', true], ['null', undefined, false], ['{"action":"other"}', '{}', false],
  ] as const) expect(show(args, text, failed)).toBe('ComputadorPasso não concluído')
})
