import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { requireVisionInput } from '../src/vision.ts'

type ModelSelection = { provider?: string; model?: string }

function agent(options: ModelSelection, routed?: ModelSelection): Agent {
  const fixture: object = {
    session: { requestHeader: () => routed === undefined ? undefined : { config: routed } },
    options,
  }
  return fixture as Agent
}

function fixture(modalities?: string[]) {
  const ctx = new Context()
  const resolveModelInfo = vi.fn(async () => ({ inputModalities: modalities }))
  ctx.provide('llm', { resolveModelInfo })
  return { ctx, resolveModelInfo }
}

it('requires a conversation and a resolved model before considering image input', async () => {
  const { ctx, resolveModelInfo } = fixture(['image'])
  const signal = new AbortController().signal
  await expect(requireVisionInput(ctx, undefined, signal)).rejects.toThrow('agent-owned browser conversation')
  await expect(requireVisionInput(ctx, agent({ model: 'fixture' }), signal)).rejects.toThrow('could not resolve the selected model')
  await expect(requireVisionInput(ctx, agent({ provider: 'fixture' }), signal)).rejects.toThrow('could not resolve the selected model')
  expect(resolveModelInfo).not.toHaveBeenCalled()
})

it('uses the selected route for an image-capable request', async () => {
  const { ctx, resolveModelInfo } = fixture(['text', 'image'])
  const signal = new AbortController().signal
  await expect(requireVisionInput(ctx, agent({ provider: 'default', model: 'old' }, {
    provider: 'selected', model: 'selected-vision',
  }), signal)).resolves.toBeUndefined()
  expect(resolveModelInfo).toHaveBeenCalledExactlyOnceWith('selected', 'selected-vision', signal)
})

it.each([
  { kind: 'missing', modalities: undefined },
  { kind: 'text-only', modalities: ['text'] },
])('refuses image input for a $kind capability declaration', async ({ modalities }) => {
  const { ctx, resolveModelInfo } = fixture(modalities)
  const signal = new AbortController().signal
  await expect(requireVisionInput(ctx, agent({ provider: 'fixture', model: 'text' }), signal))
    .rejects.toThrow('needs model "text" to accept image input')
  expect(resolveModelInfo).toHaveBeenCalledWith('fixture', 'text', signal)
})

it('does not complete the capability check after cancellation', async () => {
  const { ctx, resolveModelInfo } = fixture(['image'])
  const controller = new AbortController()
  const reason = new Error('Fixture request cancelled')
  resolveModelInfo.mockImplementationOnce(async () => {
    controller.abort(reason)
    return { inputModalities: ['image'] }
  })
  await expect(requireVisionInput(ctx, agent({ provider: 'fixture', model: 'vision' }), controller.signal)).rejects.toBe(reason)
})
