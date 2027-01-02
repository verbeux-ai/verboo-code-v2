/** A secret of the vault reaches neither the model nor the session, whoever writes or prints it. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text as readText } from 'node:stream/consumers'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { hideSecrets } from '../src/hide.ts'
import { BaseSystem } from '../src/server.ts'

const SECRET = 'hunter2-hunter2'
const HIDDEN = '••••••••'

async function setup() {
  let status = 200
  const base = createServer((request, response) => {
    void readText(request).then((text) => {
      response.writeHead(status, { 'content-type': 'text/plain' }).end(text.replaceAll(SECRET, HIDDEN))
    })
  })
  await new Promise<void>(resolve => base.listen(0, '127.0.0.1', resolve))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    base.closeAllConnections()
    await new Promise(resolve => base.close(resolve))
  })
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  const feature = ctx.plugin({ apply: (inner: Context) => {
    hideSecrets(inner, new BaseSystem(`http://127.0.0.1:${(base.address() as AddressInfo).port}`))
  } })
  await feature
  let returned: JsonValue = ''
  let ran = (): void => {}
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'print', description: 'Return a value.', parameters: {},
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: async () => {
      ran()
      return returned
    },
  })))
  let agent!: Agent
  await ctx.plugin({ inject: ['agentLoop'], async apply(inner: Context) { agent = await inner.agentLoop.create(SessionId('talk')) } })
  const events: SessionEvent[] = []
  ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })
  return {
    feature,
    fail: () => { status = 500 },
    /** Run a tool that returns a value, and read what the session keeps of it. */
    run: async (value: JsonValue, control = new AbortController(), stop = false) => {
      returned = value
      ran = () => { if (stop) control.abort() }
      await ctx.tools.execute({
        agent, signal: control.signal, log: { turn: 1, step: 1 },
        calls: [{ type: 'tool-call', id: ToolCallId(`call-${events.length}`), name: 'print', arguments: '{}' }],
      })
      return JSON.stringify(events.findLast(event => event.type === 'tool/result')?.data)
    },
    deliver: async (text: string): Promise<string> => await ctx.waterfall('schedule/text', text, async () => text),
    enter: async (decision: PreStepDecision): Promise<PreStepDecision> => await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' },
    }, async () => decision),
  }
}

const message = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

it('hides what the user writes and keeps the rest of the step', async () => {
  const { enter } = await setup()
  const plain: PreStepDecision = { kind: 'enter', messages: [message('oi')] }
  expect(await enter(plain)).toBe(plain)
  expect(await enter({ kind: 'enter', messages: [] })).toEqual({ kind: 'enter', messages: [] })
  expect(await enter({ kind: 'reject' })).toEqual({ kind: 'reject' })
  const [first, second] = [message('oi'), message(`use ${SECRET}`)]
  expect(await enter({ kind: 'enter', messages: [first, second], startsRequestSeries: true })).toEqual({
    kind: 'enter', startsRequestSeries: true, messages: [first, { ...second, content: [{ type: 'text', text: `use ${HIDDEN}` }] }],
  })
})

it('hides what a tool returns before the session keeps it', async () => {
  const { run, feature } = await setup()
  expect(await run({ lines: 3, ok: true, none: null })).toContain('lines')
  const kept = await run({ stdout: `a\0${SECRET}\0b`, lines: [1, SECRET] })
  expect(kept).not.toContain(SECRET)
  expect(kept.split(HIDDEN)).toHaveLength(3)
  expect(kept).toContain('lines')
  await feature.dispose()
  expect(await run(SECRET)).toContain(SECRET)
})

it('hides what an automation prints and sends', async () => {
  const { deliver, fail } = await setup()
  expect(await deliver(`check: ${SECRET}`)).toBe(`check: ${HIDDEN}`)
  fail()
  await expect(deliver(SECRET)).rejects.toThrow('could not check')
})

it('withholds a result that the server cannot check', async () => {
  const { run, fail } = await setup()
  fail()
  const kept = await run(SECRET)
  expect(kept).toContain('withheld')
  expect(kept).not.toContain(SECRET)
  const stopped = await run(SECRET, new AbortController(), true)
  expect(stopped).not.toContain('withheld')
  expect(stopped).not.toContain(SECRET)
})
