import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/**
 * Register browser tools with closed parameter schemas and a shared availability rule.
 * @param ctx - conversation scope that owns the registry entries.
 * @param available - whether the current request can use this browser.
 * @returns the registration callback for this browser's tools.
 */
export function browserToolRegistrar(ctx: Context, available = () => true): (definition: ToolDefinition) => void {
  const tools = new Map<string, ToolDefinition>()
  ctx.tools.include({
    get: name => available() ? tools.get(name) : undefined,
    getAll: () => available() ? [...tools.values()] : [],
  })
  return (definition) => {
    if (tools.has(definition.name)) throw new Error(`Browser tool "${definition.name}" is already registered`)
    tools.set(definition.name, {
      ...definition,
      parameters: { ...definition.parameters, additionalProperties: false },
    })
  }
}
