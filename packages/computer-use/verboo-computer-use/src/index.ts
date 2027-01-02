/**
 * Computer use through the desktop application that hosts this process.
 * @module @deepseek-ai/dsh-verboo-computer-use
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-computer-use'
import { ComputerUseProviderName } from '@deepseek-ai/dsh-computer-use/brand'
import { explainBar } from './bar.ts'
import { computerTool } from './tool.ts'

export type { DesktopComputer } from './desktop.ts'

/** Cordis plugin identity of the provider. */
export const name = 'verboo-computer-use'

/** The desktop transport arrives after the profile, so the tool reads it on each call. */
export const inject = ['computerUse', 'tools', 'llm']

/**
 * Register the desktop tool, explain the messages of the bar, and hold the computer-use registration.
 * Unload stops running operations before it releases the registration.
 * @param ctx - context providing the exclusive registration and tool services.
 */
export function apply(ctx: Context): void {
  const lifetime = new AbortController()
  ctx.effect(() => ctx.computerUse.register(ComputerUseProviderName('verboo')), 'verboo-computer-use: provider')
  ctx.effect(() => () => { lifetime.abort(new Error('Computer control was unloaded.')) }, 'verboo-computer-use: operations')
  ctx.effect(() => ctx.tools.register(computerTool(ctx, lifetime.signal)), 'verboo-computer-use: tool')
  explainBar(ctx)
}
