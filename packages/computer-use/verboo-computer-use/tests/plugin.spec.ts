import { Context } from '@deepseek-ai/cordis'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import * as verbooComputerUse from '../src/index.ts'

it('holds the provider registration and its tool until unload', async () => {
  const ctx = new Context()
  const registered = new Set<string>()
  ctx.provide('tools', {
    register: vi.fn((tool: ToolDefinition) => {
      registered.add(tool.name)
      return () => { registered.delete(tool.name) }
    }),
  })
  ctx.provide('llm', {})
  try {
    await ctx.plugin(ComputerUseRegistry)
    const plugin = ctx.plugin(verbooComputerUse)
    await plugin
    expect(ctx.computerUse.providerName).toBe('verboo')
    expect([...registered]).toEqual(['desktop_computer_use'])
    await plugin.dispose()
    expect(ctx.computerUse.providerName).toBeUndefined()
    expect([...registered]).toEqual([])
  } finally {
    await ctx.fiber.dispose()
  }
})
