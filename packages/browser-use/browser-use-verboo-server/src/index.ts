/**
 * What the base system of the customer's Verboo Server adds to its engine: browser, vault, notices, web addresses of
 * automations, and the MCP servers and skills of the user's computers.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-browser-use'
import { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/brand'
import type {} from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import { reportConversations } from './away.ts'
import { hideSecrets } from './hide.ts'
import { startByAddress } from './hooks.ts'
import { useLoans } from './lent.ts'
import { ConversationProject } from './project.ts'
import { BaseSystem } from './server.ts'
import { installBrowserTools } from './tools.ts'
import { installVaultTools } from './vault-tools.ts'

export type { PageStep, ServerRequest, ServerRequestEvent, ServerRequestOutcome } from './types.ts'

/** Cordis identity of the server browser provider. */
export const name = 'browser-use-verboo-server'

/** Services that the tools use. */
export const inject = ['browserUse', 'agents', 'attachments', 'llm', 'fs', 'sandboxPolicy', 'workingDirectory']

/** Where the base system answers this engine. */
export interface Config {
  /** HTTP origin on the loopback interface. */
  origin: string
}

/** Validated address of the base system. */
export const Config: z<Config> = z.object({
  origin: z.string().required(),
})

/**
 * Publish the browser of the server, give its tools and those of the vault to each live conversation, and hide the secrets
 * of the vault. With a gateway, report what conversations did, and with schedules, start automations by their web address.
 * With MCP servers and skills, use those that the user's computers lend.
 * @param ctx - Engine context.
 * @param config - Address of the base system.
 */
export function apply(ctx: Context, config: Config): void {
  const address = new URL(config.origin)
  if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || address.origin !== config.origin) {
    throw new Error(`${name}: origin must be an HTTP origin on 127.0.0.1`)
  }
  const server = new BaseSystem(config.origin)
  hideSecrets(ctx, server)
  reportConversations(ctx, server)
  startByAddress(ctx, server)
  useLoans(ctx, server)
  const conversations = new Map<Agent, ReturnType<Context['inject']>>()
  ctx.provide('desktopSidebarBrowser', {
    async request(conversation, command, signal) {
      // An observation tells which saved logins fit the page, and those can belong to one project.
      const agent = command.type === 'observe' ? [...conversations.keys()].find(one => one.id === conversation) : undefined
      const project = agent === undefined ? undefined : await ctx.workingDirectory.ensure(agent, signal)
      return await server.browser(conversation, 'command', { ...command, ...project === undefined ? {} : { project } }, signal)
    },
  })
  ctx.effect(() => ctx.browserUse.register(BrowserUseProviderName(name)))
  ctx.on('agent/created', async ({ agent }) => {
    if (conversations.has(agent)) return undefined
    const fiber = agent.ctx.inject(['systemPrompt', 'tools'], (scoped) => {
      const project = new ConversationProject(ctx, agent)
      installBrowserTools(ctx, scoped, agent, project, server)
      installVaultTools(ctx, scoped, agent, project, server)
    })
    conversations.set(agent, fiber)
    await fiber
    return undefined
  })
  const release = async (agent: Agent): Promise<void> => {
    const fiber = conversations.get(agent)
    conversations.delete(agent)
    await fiber?.dispose()
  }
  ctx.on('agent/disposed', ({ agent }) => {
    void release(agent).catch((error: unknown) => {
      ctx.logger.warn(`${name}: conversation tools could not be disposed: ${String(error)}`)
    })
  })
  ctx.effect(() => async () => { await Promise.all([...conversations.keys()].map(release)) })
}
