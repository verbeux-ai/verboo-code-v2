/** Paths of the customer environment that one conversation may use. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-working-directory'

/** The project of one conversation. */
export class ConversationProject {
  /**
   * @param ctx - Engine context with the filesystem and its policy.
   * @param agent - Conversation that works in the project.
   */
  constructor(private readonly ctx: Context, private readonly agent: Agent) {}

  /**
   * Name the folder, which decides what of the vault this conversation may use.
   * @param signal - Cancels the lookup.
   * @returns The folder as a field of a request.
   */
  async folder(signal: AbortSignal): Promise<{ project: string }> {
    return { project: await this.ctx.workingDirectory.ensure(this.agent, signal) }
  }

  /**
   * Resolve a path that this conversation may use.
   * @param path - Path relative to the folder, or absolute.
   * @param write - Whether the file changes.
   * @param signal - Cancels the lookup.
   * @returns The absolute path in the customer environment.
   * @throws When the policy of the conversation does not allow the change.
   */
  async file(path: string, write: boolean, signal: AbortSignal): Promise<string> {
    const { fs, sandboxPolicy } = this.ctx
    const cwd = await this.ctx.workingDirectory.ensure(this.agent, signal)
    const target = await fs.resolve(path, { cwd, signal })
    if (write) {
      const policy = sandboxPolicy.resolve({ session: this.agent.session })
      if (policy.mode === 'read-only') throw new Error('This conversation can only read files. Ask the user to allow changes.')
      if (policy.mode === 'workspace-write') {
        const roots = await Promise.all([policy.workspaceRoot, ...policy.additionalWritableRoots ?? []]
          .map(async root => await fs.resolve(root, { signal })))
        if (!roots.some(root => fs.contains(root, target))) throw new Error('Choose a path inside the project folder.')
      }
    }
    return fs.processPath(target)
  }
}
