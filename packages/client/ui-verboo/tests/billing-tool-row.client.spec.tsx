// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { PreparingToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { BillingToolRow } from '../src/client/BillingToolRow.tsx'
import { pt } from '../src/client/locales.ts'

afterEach(cleanup)

const toolName = 'verboo_plan_operation'
const t = (key: keyof typeof pt) => pt[key]

function showRaw(text: string | undefined) {
  const block: ToolResultNode = {
    kind: 'tool-result', seq: 2, time: 2, callId: 'plan-result', name: toolName,
    args: PartialArguments.fromText('{}'), call: { name: toolName, argsRaw: '{}' },
    callTime: 1, content: text === undefined ? [] : [{ type: 'text', text }],
    isError: false, subCalls: [],
  }
  const props = { phase: 'result', callId: 'plan-result', toolName, block, t } as ComponentProps<typeof BillingToolRow>
  return render(<BillingToolRow {...props} />)
}

function show(value: Record<string, unknown>) {
  return showRaw(JSON.stringify(value))
}

it('replays the scheduled response with localized status and omits raw provider content', () => {
  const view = show({ ok: true, operation: { status: 'scheduled', private: 'https://checkout.stripe.com/never-render' } })
  expect(view.container.textContent).toMatchInlineSnapshot('"Consultar operação de cobrançaTroca de plano agendada."')
  expect(view.container.querySelector('a')).toBeNull()
})

it('makes an unconfirmed operation and an invalidated account distinct', () => {
  const pending = show({ ok: true, operation: { status: 'unconfirmed' } })
  expect(screen.getByText(pt.billingUnknown)).toBeTruthy()
  pending.unmount()
  show({ ok: false, code: 'account_changed' })
  expect(screen.getByText(pt.billingConversationAccountChanged)).toBeTruthy()
})

it.each([
  ['confirmed', pt.billingCancellationConfirmed],
  ['completed', pt.billingChangeComplete],
  ['expired', pt.billingExpired],
  ['failed', pt.billingChangeFailed],
  ['cancelled', pt.canceled],
  ['canceled', pt.canceled],
  ['reconciliation_required', pt.billingReview],
  ['checking_provider', pt.billingProcessing],
] as const)('shows the recorded operation status %s', (status, label) => {
  show({ ok: true, operation: { status } })
  expect(screen.getByText(label)).toBeTruthy()
})

it.each([
  ['not_approved', pt.billingConversationDeclined],
  ['cancelled', pt.billingConversationDeclined],
  ['not_allowed', pt.billingNoActions],
  ['not_found', pt.billingNoActions],
  ['operation_pending', pt.billingProcessing],
  ['quote_changed', pt.billingExpired],
  ['terms_required', pt.billingTermsRequired],
] as const)('shows the recorded business refusal %s', (code, label) => {
  show({ ok: false, code })
  expect(screen.getByText(label)).toBeTruthy()
})

it('asks for customer action ahead of a recorded operation status', () => {
  show({ ok: true, operation: { status: 'confirmed', requiresCustomerAction: true } })
  expect(screen.getByText(pt.billingConversationPayment)).toBeTruthy()
})

it.each([
  ['with no operation', { ok: true, operation: null }, pt.billingConversationNoOperation],
  ['after reading available options', { ok: true }, pt.billingConversationReady],
] as const)('shows the successful response %s', (_name, response, label) => {
  show(response)
  expect(screen.getByText(label)).toBeTruthy()
})

it.each([
  ['missing', undefined],
  ['malformed', '{'],
  ['unexpected shape', '[]'],
  ['oversized', 'x'.repeat(48_001)],
] as const)('renders an unavailable state for a %s recording', (_name, response) => {
  showRaw(response)
  expect(screen.getByText(pt.billingUnavailable)).toBeTruthy()
})

it('shows pending state while the tool call is being prepared', () => {
  const block: PreparingToolCall = {
    phase: 'preparing', callId: 'plan-result', name: toolName,
    turn: 1, step: 1, time: 1, subCalls: [], args: PartialArguments.fromText(''),
  }
  const props = { phase: 'preparing', callId: 'plan-result', toolName, block, t } as ComponentProps<typeof BillingToolRow>
  const view = render(<BillingToolRow {...props} />)
  expect(screen.getByText(pt.loading)).toBeTruthy()
  expect(view.container.firstElementChild?.getAttribute('data-state')).toBe('pending')
})
