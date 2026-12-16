import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRegistrationOptions } from '@deepseek-ai/dsh-tools'

/**
 * Keep the generated model schema's parameter root closed to undeclared keys.
 * @param ctx - Context that owns the tool registry.
 * @param definition - Tool to register with a closed parameter root.
 * @param options - Optional admission rules for the current model step.
 */
export function registerTool(ctx: Context, definition: ToolDefinition, options?: ToolRegistrationOptions): void {
  const closed = { ...definition, parameters: { ...definition.parameters, additionalProperties: false } }
  if (options === undefined) ctx.tools.register(closed)
  else ctx.tools.register(closed, options)
}
