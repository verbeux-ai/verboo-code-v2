/** Tools that use what the vault of the server has, without showing it. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { registerTool } from '@deepseek-ai/dsh-browser-use-verboo-extension'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { output } from './output.ts'
import type { ConversationProject } from './project.ts'
import { askUser } from './requests.ts'
import type { BaseSystem } from './server.ts'

const GUIDANCE = [
  'The user’s server has a vault with their sign-ins and API keys. You use them by reference and never see a secret. Hidden values appear as •••••••• in messages and results.',
  'When a task needs a password, an API key or another secret that is missing, use vault_ask_user. The application shows a form that saves it on the server. Never ask the user to write a secret in the conversation, and never put one in a file, a command or a message.',
  'To call a service with a saved key, get its address from vault_list_keys and send the request there in place of the service. The server adds the key. Use vault_write_key only for a program that must have the key itself in a variable.',
].join(' ')

/**
 * Register the vault tools of one conversation.
 * @param ctx - Engine context that shows requests to the user.
 * @param scoped - Conversation context that owns the registrations.
 * @param agent - Conversation that asks the user.
 * @param project - Folder and paths that the conversation may use.
 * @param server - Connection to the base system.
 */
export function installVaultTools(ctx: Context, scoped: Context, agent: Agent, project: ConversationProject, server: BaseSystem): void {
  scoped.systemPrompt.section({
    name: 'verboo-server:vault', order: scoped.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'), text: GUIDANCE,
  })

  async function keys(signal: AbortSignal): Promise<Record<string, JsonValue>[]> {
    const answer = await server.vault('keys', await project.folder(signal), signal)
    return Array.isArray(answer.keys) ? answer.keys as Record<string, JsonValue>[] : []
  }

  registerTool(scoped, defineTool({
    name: 'vault_ask_user',
    description: 'Ask the user for a sign-in or an API key that the task needs. The application shows a form, the secret goes only to the vault of the server, and you receive a reference. Waits up to ten minutes for the user.',
    parameters: {
      kind: { type: 'string', enum: ['login', 'key'], required: true, description: 'login for a user and a password of a site, key for an API key or another token.' },
      name: { type: 'string', required: true, description: 'Name of the service, such as GitHub.' },
      site: { type: 'string', description: 'Address where it is used: the sign-in page of a login, or the API of a key, such as https://api.example.com. Required for a login.' },
      reason: { type: 'string', required: true, description: 'Why the task needs it, in one short sentence in the user’s language.' },
      variable: { type: 'string', description: 'Only for a key that a program must have itself: the environment variable that it reads, such as SMTP_PASSWORD. The user is told that you will be able to read it.' },
    },
    output,
    async execute(args, exec) {
      const { kind } = args
      const site = (args.site ?? '').trim()
      if (kind === 'login' && site === '') return { status: 'site-missing', note: 'Pass the address of the sign-in page.' }
      const folder = await project.folder(exec.signal)
      const answer = await askUser(ctx, agent, {
        kind, site, name: args.name.trim() || site, reason: args.reason.trim(), variable: (args.variable ?? '').trim(),
      }, exec.signal, signal => server.vault('ask', { room: agent.id, kind, ...folder }, signal))
      if (answer.status !== 'saved') {
        const note = ASK_NOTES[answer.status]
        return note === undefined ? answer : { ...answer, note }
      }
      if (answer.loginRef !== undefined) return { ...answer, note: 'Use sidebar_browser_sign_in with this loginRef on a page of that site.' }
      const saved = (await keys(exec.signal)).find(one => one.keyRef === answer.keyRef)
      return { ...answer, ...saved, note: KEY_NOTE }
    },
  }))

  registerTool(scoped, defineTool({
    name: 'vault_list_keys',
    description: 'List the API keys that the user saved for this project, without their values.',
    parameters: {},
    output,
    async execute(_args, exec) {
      const saved = await keys(exec.signal)
      return saved.length === 0 ? { status: 'empty', note: 'No key is saved for this project. Use vault_ask_user when the task needs one.' }
        : { status: 'listed', keys: saved, note: KEY_NOTE }
    },
  }))

  registerTool(scoped, defineTool({
    name: 'vault_write_key',
    description: 'Write a saved key as a variable of an environment file, such as .env, for a program that must have the key itself. Works only with keys that have readable true. Keeps the other lines of the file.',
    parameters: {
      keyRef: { type: 'string', required: true, description: 'keyRef from vault_list_keys or vault_ask_user.' },
      path: { type: 'string', required: true, description: 'Environment file, relative to the project folder or absolute.' },
      variable: { type: 'string', required: true, description: 'Name of the variable, such as SMTP_PASSWORD.' },
    },
    output,
    async execute(args, exec) {
      const file = await project.file(args.path, true, exec.signal)
      const answer = await server.vault('environment', {
        keyRef: args.keyRef, file, variable: args.variable, ...await project.folder(exec.signal),
      }, exec.signal)
      const note = WRITE_NOTES[answer.status]
      return note === undefined ? answer : { ...answer, note }
    },
  }))
}

const KEY_NOTE = 'Send requests to address in place of service, with the same path and without a credential. The server adds the key. A key with readable true can also go to an environment file with vault_write_key.'

const ASK_NOTES: Readonly<Record<string, string>> = {
  'declined': 'The user did not give it. Continue without it, or say what you cannot do. Do not ask again for the same secret.',
  'no-answer': 'The user is away. End this turn and say what you need from them. Do not ask again now.',
}

const WRITE_NOTES: Readonly<Record<string, string>> = {
  'written': 'Keep this file out of version control, and do not print it.',
  'key-not-readable': 'The user did not allow programs to have this key. Use its address, or ask the user to allow it in the vault.',
  'invalid-request': 'Use letters, digits and underscores in the name of the variable, and pass the path of a file.',
  'file-not-written': 'The file could not be written. Check that its folder exists and is writable.',
}
