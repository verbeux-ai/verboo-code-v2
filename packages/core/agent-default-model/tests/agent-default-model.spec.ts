/** Default model references remain live without a settings service. */
import { Context } from '@deepseek-ai/cordis'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import DefaultModel from '../src/index.ts'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

it('reads complete selections from volatile config and clears omitted reasoning effort', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const live = await liveConfig(ctx, DefaultModel, { provider: 'p', model: 'm' })
  const consumer = ctx.agentDefaultModel
  await live.update({ provider: 'q', model: 'n', reasoningEffort: 'high' })
  expect(consumer.currentSelection()).toEqual({ provider: 'q', model: 'n', reasoningEffort: 'high' })
  await live.replace({ provider: 'p', model: 'm' })
  expect(consumer.currentSelection()).toEqual({ provider: 'p', model: 'm' })
  await consumer.saveSelection({ provider: 'unsaved', model: 'unsaved' })
  expect(consumer.currentSelection()).toEqual({ provider: 'p', model: 'm' })
})

it('uses a detached temporary fallback only for the exact configured selection', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const original = { provider: 'account', model: 'unavailable', reasoningEffort: 'high' }
  const live = await liveConfig(ctx, DefaultModel, original)
  const defaults = ctx.agentDefaultModel
  const configured = defaults.configuredSelection()
  const replacement = { provider: 'account', model: 'available' }
  defaults.setRuntimeFallback(configured, replacement)

  configured.model = 'changed-by-caller'
  replacement.model = 'changed-by-caller'
  const effective = defaults.currentSelection()
  expect(effective).toEqual({ provider: 'account', model: 'available' })
  expect(defaults.configuredSelection()).toEqual({ ...original, reasoningEffort: ReasoningEffortId('high') })
  effective.model = 'changed-by-consumer'
  expect(defaults.currentSelection().model).toBe('available')

  for (const selection of [
    { ...original, provider: 'custom' },
    { ...original, model: 'other' },
    { ...original, reasoningEffort: 'off' },
  ]) {
    await live.replace(selection)
    expect(defaults.currentSelection()).toEqual(selection)
  }

  await live.replace(original)
  defaults.setRuntimeFallback(defaults.configuredSelection(), undefined)
  expect(defaults.currentSelection()).toEqual(original)
})

it('persists complete selections through its owning profile entry', async () => {
  const { configurationFixture } = await import('../../../settings/settings/tests/configuration-fixture.ts')
  const { ReasoningEffortId } = await import('@deepseek-ai/dsh-llm')
  const { ctx } = await configurationFixture({ hmr: false })
  await ctx.agentDefaultModel.saveSelection({ provider: 'test', model: 'next', reasoningEffort: ReasoningEffortId('high') })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'test', model: 'next', reasoningEffort: 'high' })
  await ctx.agentDefaultModel.saveSelection({ provider: 'test', model: 'final' })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'test', model: 'final' })
  const standalone = new Context()
  onTestFinished(() => standalone.fiber.dispose())
  await standalone.plugin(DefaultModel, { provider: 'test', model: 'original' })
  await standalone.agentDefaultModel.saveSelection({ provider: 'test', model: 'ignored' })
  expect(standalone.agentDefaultModel.currentSelection().model).toBe('original')
})

it('keeps the configured default when remembering session selections is disabled', async () => {
  const { configurationFixture } = await import('../../../settings/settings/tests/configuration-fixture.ts')
  const { ctx } = await configurationFixture({ hmr: false })
  const entry = [...ctx.loader.entries()].find(item => item.options.id === 'default-model')
  if (entry === undefined) throw new Error('Default model fixture has no profile entry')
  await ctx.configEditor.edit(entry, config => ({ ...config, rememberSelection: false }))
  const before = ctx.agentDefaultModel.currentSelection()
  const edit = vi.spyOn(ctx.configEditor, 'edit')
  await ctx.agentDefaultModel.saveSelection({ provider: 'test', model: 'another-conversation' })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual(before)
  expect(edit).not.toHaveBeenCalled()
})

it('serializes overlapping saves and continues after a rejected write', async () => {
  const { configurationFixture } = await import('../../../settings/settings/tests/configuration-fixture.ts')
  const { ctx } = await configurationFixture({ hmr: false })
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const editor = ctx.configEditor
  const edit = editor.edit.bind(editor)
  const calls: string[] = []
  const intercepted = vi.spyOn(editor, 'edit').mockImplementationOnce(async () => {
    calls.push('rejected')
    entered.resolve(undefined)
    await release.promise
    throw new Error('read-only document')
  }).mockImplementation(async (entry, change) => {
    calls.push('saved')
    await edit(entry, change)
  })
  const first = ctx.agentDefaultModel.saveSelection({ provider: 'test', model: 'rejected' })
  const failed = expect(first).rejects.toThrow('read-only document')
  const lastSelection = { provider: 'test', model: 'final' }
  const last = ctx.agentDefaultModel.saveSelection(lastSelection)
  onTestFinished(async () => {
    release.resolve(undefined)
    await Promise.allSettled([failed, last])
    intercepted.mockRestore()
  })
  lastSelection.model = 'mutated'
  await entered.promise
  expect(calls).toEqual(['rejected'])
  release.resolve(undefined)
  await failed
  await last
  expect(calls).toEqual(['rejected', 'saved'])
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'test', model: 'final' })
})
