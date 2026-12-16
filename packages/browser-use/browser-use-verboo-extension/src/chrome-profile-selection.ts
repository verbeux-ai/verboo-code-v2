/** User-owned selection and per-project preference for connected Chrome profiles. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-workspace'
import { bootstrapFilePath, type BrowserExtensionBridge } from './native-bridge.ts'

const PROFILE_QUESTION = 'chrome-profile'
const REMEMBER = 'remember-chrome-profile'

function preferenceFile(projectId: string): string {
  const key = createHash('sha256').update(projectId).digest('hex')
  return join(dirname(bootstrapFilePath()), 'project-profiles', key)
}

async function rememberedProfile(path: string): Promise<string | undefined> {
  try {
    const instanceId = await readFile(path, 'utf8')
    return instanceId.length >= 16 && instanceId.length <= 128 ? instanceId : undefined
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function rememberProfile(path: string, instanceId: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID()
  try {
    await writeFile(temporary, instanceId, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

/**
 * Resolve the profile before any browser operation can be dispatched.
 * @param ctx - Host providing workspace assignments and a user-question surface.
 * @param bridge - Authenticated connection to each available Chrome profile.
 * @param agent - Conversation requesting browser access.
 * @param signal - Lifetime of the call, including a pending selection.
 * @returns the extension instance to use for the new task.
 */
export async function selectChromeProfile(
  ctx: Context, bridge: Pick<BrowserExtensionBridge, 'profiles'>, agent: Agent | undefined, signal: AbortSignal,
): Promise<string> {
  const profiles = await bridge.profiles(signal)
  const [only] = profiles
  if (only === undefined) throw new Error('No Chrome profile is connected. Open Chrome with the Verboo extension enabled.')
  if (profiles.length === 1) return only.instanceId

  const workspace = ctx.get('workspaceRegistry')
  const projectId = agent === undefined ? undefined : workspace?.ownerOf(agent.id)
  const path = projectId === undefined ? undefined : preferenceFile(projectId)
  const remembered = path === undefined ? undefined : await rememberedProfile(path)
  if (profiles.some(profile => profile.instanceId === remembered) && remembered !== undefined) return remembered

  const questions = ctx.get('userQuestions')
  if (questions === undefined || agent === undefined) {
    throw new Error('Several Chrome profiles are connected. Choose a profile in Verboo Code before continuing.')
  }
  const options = profiles.map((profile, index) => ({
    label: String(index + 1),
    display: {
      label: {
        en: (profile.name ?? 'Chrome profile') + ' · ' + profile.instanceId.slice(-8),
        pt: (profile.name ?? 'Perfil do Chrome') + ' · ' + profile.instanceId.slice(-8),
      },
    },
  }))
  const reply = await questions.ask({
    agent,
    signal,
    questions: [{
      id: PROFILE_QUESTION,
      question: 'Which Chrome profile should this task use?',
      display: { en: 'Which Chrome profile should this task use?', pt: 'Qual perfil do Chrome esta tarefa deve usar?' },
      options,
      choiceOnly: true,
      ...path === undefined ? {} : { checkbox: {
        answerId: REMEMBER,
        label: { en: 'Remember choice for this project', pt: 'Lembrar escolha para esse projeto' },
      } },
    }],
  })
  signal.throwIfAborted()
  const answer = reply.answers.find(item => item.id === PROFILE_QUESTION)
  const index = options.findIndex(option => option.label === answer?.selected[0])
  const profile = profiles[index]
  if (answer?.selected.length !== 1 || profile === undefined) {
    throw new Error('Select one connected Chrome profile. The browser task has not started.')
  }
  if (path !== undefined && workspace?.ownerOf(agent.id) === projectId
    && reply.answers.some(item => item.id === REMEMBER && item.selected.includes(REMEMBER))) {
    await rememberProfile(path, profile.instanceId)
  }
  return profile.instanceId
}
