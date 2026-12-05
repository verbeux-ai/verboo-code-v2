import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { changeProgress, planChangeId, planChangeProgress, purchaseAttempt, purchaseProgress } from '../src/billing.ts'

it('associates an invoice with the exact plan change returned by the server', () => {
  const id = planChangeId.parse(randomUUID())
  const invoice = 'https://invoice.stripe.com/fixture'
  const progress = changeProgress.parse({ operationId: id, status: 'requires_action', hostedInvoiceUrl: invoice })
  expect(planChangeProgress(progress, id)).toEqual({ id, status: 'requires_action', url: invoice, effectiveAt: null })
  const effectiveAt = '2026-12-04T12:00:00Z'
  expect(planChangeProgress({ operationId: id, status: 'applied', effectiveAt }, id)).toEqual({
    id, status: 'applied', effectiveAt, url: null,
  })
  expect(() => planChangeProgress(progress, planChangeId.parse(randomUUID()))).toThrow('contract_error')
})

it.each([
  { status: 'failed', errorCode: 'checkout_abandoned', expected: 'abandoned', canAbandon: false, declined: false },
  { status: 'failed', errorCode: 'checkout_provider_unavailable', expected: 'pending', canAbandon: true, declined: false },
  { status: 'failed', errorCode: 'checkout_provider_unavailable', checkoutReferenceKnown: true,
    expected: 'failed', canAbandon: false, declined: false },
  { status: 'failed', errorCode: 'insufficient_funds', expected: 'failed', canAbandon: false, declined: true },
  { status: 'requires_action', errorCode: 'card_declined', expected: 'requires_action', canAbandon: true, declined: true },
  { status: 'pending', errorCode: undefined, expected: 'pending', canAbandon: true, declined: false },
  { status: 'succeeded', errorCode: 'card_declined', expected: 'succeeded', canAbandon: false, declined: false },
])('reports checkout $status/$errorCode as $expected for the original attempt', (row) => {
  const attempt = purchaseAttempt.parse({
    id: randomUUID(), groupId: randomUUID(), billingInterval: 'year', kind: 'subscription',
    provider: 'stripe', status: row.status, errorCode: row.errorCode,
    checkoutReferenceKnown: 'checkoutReferenceKnown' in row ? row.checkoutReferenceKnown : undefined,
  })
  const progress = purchaseProgress(attempt)
  expect(progress).toMatchObject({
    id: attempt.id, planId: attempt.groupId, interval: 'year',
    status: row.expected, canAbandon: row.canAbandon, url: null,
  })
  if (row.declined) expect(progress.declined).toBe(true)
  else expect(progress).not.toHaveProperty('declined')
})
