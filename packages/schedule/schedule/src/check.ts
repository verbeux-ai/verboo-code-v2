/** The optional command of a task, which runs before a model is called and decides whether to call it. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Limits of one check command. */
export interface CheckLimits {
  /** Time after which the command is stopped and counts as failed. */
  readonly timeoutMs: number
  /** Bytes of standard output that a delivery carries; the end of a longer output is kept. */
  readonly outputBytes: number
}

/** Where the conversation of a delivery works: its live Agent, or the values that will create it. */
export type CheckPlace = { readonly agent: Agent } | {
  readonly agent?: undefined
  /** Project directory of the Session to create. */
  readonly cwd: string | undefined
  /** Permission preset of the Session to create; absence means the default one. */
  readonly permissionPreset: string | undefined
}

/** Result of one check: text for the delivery, nothing to do, or a failure. */
export type CheckOutcome =
  | { readonly kind: 'output'; readonly text: string }
  | { readonly kind: 'nothing' }
  | { readonly kind: 'failed'; readonly detail: string }

/** Characters of a failure that a task keeps and shows. */
const DETAIL_LENGTH = 400

/**
 * Cut what a failed part reported to the length that a task keeps.
 * @param text - Reported text.
 * @returns The trimmed text, or its end when it is longer.
 */
export function failureDetail(text: string): string {
  const trimmed = text.trim()
  return trimmed.length <= DETAIL_LENGTH ? trimmed : `…${trimmed.slice(1 - DETAIL_LENGTH)}`
}

/**
 * Find the file policy of a command that nobody approves. It may write where the conversation of the task may, and never
 * outside its project, even when that conversation has full access.
 */
function policyOf(ctx: Context, place: CheckPlace): SandboxExecutionPolicy | undefined {
  const policies = ctx.get('sandboxPolicy')
  if (policies === undefined) return undefined
  if (place.agent !== undefined) return confined(policies.resolve({ session: place.agent.session }))
  const mode = ctx.get('permissionPresets')?.sandboxOf(place.permissionPreset)
  const standing = policies.resolve(mode === undefined ? {} : { mode })
  return confined(place.cwd === undefined ? standing : { ...standing, workspaceRoot: place.cwd })
}

/** Replace full access with access to the project. */
function confined(policy: SandboxExecutionPolicy): SandboxExecutionPolicy {
  return policy.mode === 'danger-full-access' ? { ...policy, mode: 'workspace-write' } : policy
}

/**
 * Run the check of a task in the directory where its conversation works.
 * @param ctx - Host services; without a shell executor, the check fails.
 * @param command - Shell command of the task.
 * @param place - Conversation that the delivery will reach.
 * @param limits - Time and output limits.
 * @param signal - Stops the command and rejects.
 * @returns Printed text, nothing when the command succeeds without printing, or the reported failure.
 */
export async function runCheck(
  ctx: Context, command: string, place: CheckPlace, limits: CheckLimits, signal: AbortSignal,
): Promise<CheckOutcome> {
  const shell = ctx.get('shell')
  if (shell === undefined) return { kind: 'failed', detail: 'This computer cannot run commands.' }
  const policy = policyOf(ctx, place)
  const workdir = place.agent === undefined ? place.cwd
    : await ctx.get('workingDirectory')?.ensure(place.agent, signal) ?? policy?.workspaceRoot
  const running = await shell.execute(shell.resolve({
    command, timeoutMs: limits.timeoutMs, stdoutMaxBytes: limits.outputBytes, signal,
    ...workdir === undefined ? {} : { workdir },
    ...policy === undefined ? {} : { sandboxPolicy: policy },
  }))
  const result = await running.result()
  signal.throwIfAborted()
  // Before any cut, which could leave a part of what a listener looks for.
  const revised = (text: string): Promise<string> => {
    const unchanged = (): Promise<string> => Promise.resolve(text)
    return text === '' ? unchanged() : ctx.waterfall('schedule/text', text, unchanged)
  }
  const printed = (await revised(result.stdout.text)).trim()
  if (result.timedOut) return { kind: 'failed', detail: `Stopped after ${Math.round(result.timeoutMs / 1_000)} s.` }
  if (result.exitCode !== 0) {
    return { kind: 'failed', detail: failureDetail(await revised(result.stderr.text)) || failureDetail(printed) || `Exit code ${result.exitCode ?? result.signal}.` }
  }
  return printed === '' ? { kind: 'nothing' } : { kind: 'output', text: printed }
}
