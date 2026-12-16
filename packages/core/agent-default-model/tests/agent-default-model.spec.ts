/** Default model references remain live without a settings service. */
import { Context } from '@deepseek-ai/cordis'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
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

it('persists complete selections through its owning profile entry', async () => {
  const { configurationFixture } = await import('../../../settings/settings/tests/configuration-fixture.ts')
  const { ctx } = await configurationFixture({ hmr: false })
  await ctx.agentDefaultModel.saveSelection({ provider: 'test', model: 'next', reasoningEffort: brandString<ReasoningEffortId>('high') })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'test', model: 'next', reasoningEffort: 'high' })
  await ctx.agentDefaultModel.saveSelection({ provider: 'test', model: 'final' })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'test', model: 'final' })
  const standalone = new Context()
  onTestFinished(() => standalone.fiber.dispose())
  await standalone.plugin(DefaultModel, { provider: 'test', model: 'original' })
  await standalone.agentDefaultModel.saveSelection({ provider: 'test', model: 'ignored' })
  expect(standalone.agentDefaultModel.currentSelection().model).toBe('original')
})

it('uses a runtime fallback only while the checked route still owns the default', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const configured = { provider: 'p', model: 'm' }
  const fallback = { provider: 'q', model: 'n' }
  const live = await liveConfig(ctx, DefaultModel, configured)
  const model = ctx.agentDefaultModel
  model.setRuntimeFallback(configured, fallback)
  expect(model.configuredSelection()).toEqual(configured)
  expect(model.currentSelection()).toEqual(fallback)
  const detached = model.currentSelection()
  detached.model = 'mutated'
  expect(model.currentSelection()).toEqual(fallback)
  for (const change of [
    { provider: 'other' }, { model: 'other' }, { reasoningEffort: ReasoningEffortId('high') },
  ]) {
    await live.replace({ ...configured, ...change })
    expect(model.currentSelection()).toEqual({ ...configured, ...change })
  }
  await live.replace(configured)
  model.setRuntimeFallback(configured)
  expect(model.currentSelection()).toEqual(configured)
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
