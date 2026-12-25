import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { PlanId, Plans, StaminaStatus } from '@deepseek-ai/dsh-api-verboo-product/types'
import { recentStamina, selectStaminaForModel } from '../src/client/stamina-selection.ts'

const max = '00000000-0000-4000-8000-000000000001' as PlanId
const tests = '00000000-0000-4000-8000-000000000002' as PlanId
const plans: Plans = {
  subscriptions: [
    { id: 'max-sub', planId: max, name: 'Max', slug: 'max', status: 'active', renewsAt: null, cancelAtEnd: false, canUpgrade: false, billing: null },
    { id: 'test-sub', planId: tests, name: 'Testes', slug: 'testes', status: 'active', renewsAt: null, cancelAtEnd: false, canUpgrade: false, billing: null },
  ], catalog: [],
}
const rows: StaminaStatus[] = [
  { groupId: tests, groupName: 'Testes', remainingPercent: 100, nextOutputTps: 200, recovering: false, fullAt: null, accountingPending: false, asOf: '2026-11-07T20:00:00Z' },
  { groupId: max, groupName: 'Max', remainingPercent: 37.125, nextOutputTps: 50, recovering: false, fullAt: null, accountingPending: false, asOf: '2026-11-07T20:00:00Z' },
]
const selected = (model: string, provider = 'deepseek-account') => ({ provider, model })

describe('last group with stamina in the conversation list', () => {
  type Selection = ReturnType<typeof selected> | null
  const row = (id: string, updatedAt: number, selection?: { lastUsed: Selection; next: Selection }, origin?: 'subagent'): SessionSummary => ({
    id: id as SessionId, displayTitle: id, running: false, blank: false, updatedAt, retainedBy: {},
    ...origin === undefined ? {} : { origin }, ...selection === undefined ? {} : { projectionValues: { modelSelection: selection } },
  })
  const list = (...rows: SessionSummary[]) => ({ byId: Object.fromEntries(rows.map(entry => [entry.id, entry])) })
  const used = (model: string, provider?: string) => ({ lastUsed: selected(model, provider), next: null })

  it('reads the latest used group that has stamina, past external models, subagents and groups without a reading', () => {
    const history = list(
      row('older', 1, used('testes/model')), row('verboo', 5, used('max/model')), row('between', 3, used('testes/model')),
      row('codex', 9, used('gpt', 'openai-codex')), row('child', 8, used('testes/model'), 'subagent'),
      row('retired', 7, used('legacy/model')), row('blank', 10),
    )
    expect(recentStamina(plans, history, rows)).toBe(rows[1])
    expect(recentStamina(plans, history, [rows[0]!])).toBe(rows[0])
  })
  it('prefers the pending selection and answers nothing without plans, readings or history', () => {
    const pending = list(row('switched', 1, { lastUsed: selected('max/model'), next: selected('testes/model') }))
    expect(recentStamina(plans, pending, rows)).toBe(rows[0])
    expect(recentStamina(null, pending, rows)).toBeUndefined()
    expect(recentStamina(plans, pending, undefined)).toBeUndefined()
    expect(recentStamina(plans, list(row('unused', 1, { lastUsed: null, next: null })), rows)).toBeUndefined()
  })
})

describe('stamina of the selected model group', () => {
  it('joins the server routing slug to its group ID, regardless of order or another balance', () => {
    expect(selectStaminaForModel(plans, selected('max/glm-5.3-flash'), rows)).toEqual({
      group: { id: max, slug: 'max', name: 'Max' }, reading: rows[1],
    })
    expect(selectStaminaForModel(plans, selected('max/glm-5.3-flash'), [{ ...rows[0]!, remainingPercent: 1 }, rows[1]!]).reading).toBe(rows[1])
  })
  it('moves to the accepted model group without retaining the previous percentage', () => {
    expect(selectStaminaForModel(plans, selected('testes/vendor/model'), rows).reading).toBe(rows[0])
  })
  it('shows the selected group without borrowing stamina from another enrollment', () => {
    expect(selectStaminaForModel(plans, selected('max/glm-5.3-flash'), [rows[0]!])).toEqual({
      group: { id: max, slug: 'max', name: 'Max' }, reading: undefined,
    })
  })
  it('uses public catalog identities when no owned subscription supplies the slug', () => {
    const catalog: Plans = { subscriptions: [], catalog: [{ id: max, name: 'Max', slug: 'max', description: '', priceCents: 100, currency: 'BRL', interval: 'month' }] }
    expect(selectStaminaForModel(catalog, selected('max/model'), rows).reading).toBe(rows[1])
  })
  it('does not guess a group from its name, a single reading or missing legacy metadata', () => {
    const legacy: Plans = { ...plans, subscriptions: plans.subscriptions.map(({ slug: _slug, ...plan }) => plan) }
    expect(selectStaminaForModel(legacy, selected('max/model'), rows)).toEqual({
      group: { id: null, slug: 'max', name: 'max' }, reading: undefined,
    })
    expect(selectStaminaForModel(null, selected('max/model'), [rows[0]!]).reading).toBeUndefined()
  })
  it('refuses conflicting identities for the same routing slug', () => {
    const conflicting: Plans = { ...plans, subscriptions: plans.subscriptions.map(plan => ({ ...plan, slug: 'max' })) }
    expect(selectStaminaForModel(conflicting, selected('max/model'), rows).reading).toBeUndefined()
  })
  it.each([null, selected('glm-5.3-flash'), selected('max/'), selected('max/model', 'other-provider')])('has no invented group for an unresolved or foreign route', (model) => {
    expect(selectStaminaForModel(plans, model, rows)).toEqual({ group: null, reading: undefined })
  })
})
