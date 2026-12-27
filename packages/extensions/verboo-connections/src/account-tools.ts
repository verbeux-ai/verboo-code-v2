/** Connected service tools together with those that manage the account's MCP servers, plan and cloud servers. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-verboo-mcp'
import type { Config } from './index.ts'
import { installMcpTools } from './mcp-tools.ts'
import * as PlanTools from './plan-tools.ts'
import * as ServerTools from './server-tools.ts'
import * as Tools from './tools.ts'

export const inject = ['tools', 'verbooProduct', 'verbooMcp']

/**
 * Register every product tool in one Agent scope.
 * @param ctx - Agent scope.
 * @param config - validated request and discovery budgets.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await ctx.plugin(Tools, config).await()
  installMcpTools(ctx, config.timeoutMs)
  await ctx.plugin(PlanTools, config.timeoutMs).await()
  await ctx.plugin(ServerTools, config.timeoutMs).await()
}
