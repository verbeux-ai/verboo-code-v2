import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import ComputerUseRegistry from '../src/index.ts'
import { ComputerUseProviderName } from '../src/brand.ts'

const FIRST = ComputerUseProviderName('first-provider')
const SECOND = ComputerUseProviderName('second-provider')

describe('computer-use provider registration', () => {
  it('rejects a second provider and permits registration after disposal', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      expect(ctx.computerUse.providerName).toBeUndefined()
      const dispose = ctx.computerUse.register(FIRST)
      expect(ctx.computerUse.providerName).toBe(FIRST)
      expect(() => ctx.computerUse.register(FIRST)).toThrow('already registered')
      expect(() => ctx.computerUse.register(SECOND)).toThrow('first-provider')
      await dispose()
      expect(ctx.computerUse.providerName).toBeUndefined()
      const disposeNative = ctx.computerUse.register(SECOND)
      await dispose()
      expect(ctx.computerUse.providerName).toBe(SECOND)
      await disposeNative()
      expect(ctx.computerUse.providerName).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('releases a provider contribution when its plugin unloads', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(ComputerUseRegistry)
      const provider = ctx.plugin({
        name: 'test-computer-use-provider',
        inject: ['computerUse'],
        apply(ctx: Context) { ctx.computerUse.register(FIRST) },
      })
      await provider
      expect(ctx.computerUse.providerName).toBe(FIRST)
      await provider.dispose()
      expect(ctx.computerUse.providerName).toBeUndefined()
      ctx.computerUse.register(SECOND)
      expect(ctx.computerUse.providerName).toBe(SECOND)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
