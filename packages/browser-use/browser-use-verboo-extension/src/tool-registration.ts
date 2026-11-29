import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** Keep the generated model schema's parameter root closed to undeclared keys. */
export function registerTool(ctx: Context, definition: ToolDefinition): void {
  ctx.tools.register({
    ...definition,
    parameters: { ...definition.parameters, additionalProperties: false },
  })
}
