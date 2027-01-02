import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type MessageSource, type UserMessage } from '@deepseek-ai/dsh-llm'
import { expect, it } from 'vitest'
import { explainBar } from '../src/bar.ts'
import { barGuidance } from '../src/guidance.ts'

const message = (source: object): UserMessage =>
  createUserMessage({ content: [{ type: 'text', text: 'Find the model' }], source: source as MessageSource })
const written = message({ kind: 'user', rpcId: 'one' })
const fromBar = message({ kind: 'user', rpcId: 'two', surface: 'computer-bar' })

async function step(messages: UserMessage[], options: { decision?: PreStepDecision; signal?: AbortSignal } = {}) {
  const ctx = new Context()
  explainBar(ctx)
  const decision = options.decision ?? { kind: 'enter', messages }
  try {
    const agent = { ctx } as Agent
    return await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      messages, turn: 1, step: 1, signal: options.signal ?? new AbortController().signal, modelSelection: { provider: 'fixture', model: 'vision' },
    }, async () => decision)
  } finally {
    await ctx.fiber.dispose()
  }
}

it('explains a message of the bar after it, and leaves the message as the user wrote it', async () => {
  const decision = await step([written, fromBar])
  if (decision.kind === 'reject') throw new Error('The step was rejected')
  expect(decision.messages.slice(0, 2)).toEqual([written, fromBar])
  expect(decision.messages.slice(2)).toMatchObject([
    { role: 'user', content: [{ type: 'text', text: barGuidance }], source: { kind: 'verboo-computer-bar', form: 'instructions' } },
  ])
})

it('adds nothing to a message of the conversation or to the work of another source', async () => {
  const other = message({ kind: 'schedule', surface: 'computer-bar' })
  expect(await step([written, other])).toEqual({ kind: 'enter', messages: [written, other] })
})

it('adds nothing to a step that does not happen', async () => {
  const rejected: PreStepDecision = { kind: 'reject' }
  expect(await step([fromBar], { decision: rejected })).toBe(rejected)
  expect(await step([fromBar], { signal: AbortSignal.abort() })).toEqual({ kind: 'enter', messages: [fromBar] })
})
