/**
 * Model-facing `schedule_create`, `schedule_list`, `schedule_view`, and
 * `schedule_edit` tools over the Host `ctx.schedule` service. Mounting the
 * plugin registers them in the mounting scope, so a preset decides which
 * agents receive them. Tasks belong to the Host, not to a Session: the tools
 * read and change any task by id, and only the delivery target names a Session.
 * @module @deepseek-ai/dsh-tool-schedule
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
// Type-only: make `ctx.get('agentPresets')` resolve to the preset roster when
// composed. A rosterless deployment records no preset for a created Session.
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { GenericCallView, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import type { PresentedQuestionOption } from '@deepseek-ai/dsh-user-questions/types'
import type {} from '@deepseek-ai/dsh-workspace'
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT, MAX_TITLE_LENGTH, MIN_EVERY_INTERVAL_SECONDS, ScheduleId, ScheduleInputError,
  createHookScheduleRecord, createRRuleScheduleRecord, formatScheduleLocalTime,
} from '@deepseek-ai/dsh-schedule'
import type {
  InternalScheduleError, ScheduleEditRequest, ScheduleTargetRequest, ScheduleToolError,
  HookScheduleRecord, ScheduleCatalogEntry, ScheduleDeliveryReceipt, ScheduleRecord, SubagentSessionError,
} from '@deepseek-ai/dsh-schedule'
import { clarificationOutput, clarificationParameters, clarifySchedule } from './clarify.ts'

/** Plugin name registered with the Loader. */
export const name = 'tool-schedule'

/** Host services this plugin consumes. The Schedule service is resolved per
 * scope, so a preset that declares this plugin stays inert while the shipped
 * composition keeps that service off. */
export const inject = ['tools', 'systemPrompt']

/** Select whether automation creation waits for a user-selected destination. */
export interface Config {
  /** Require the user to choose a destination for each new task. */
  confirmCreation?: boolean
}

export const Config: z<Config> = z.object({
  confirmCreation: z.boolean().default(false)
    .description('Require the user to choose the destination before an agent-created task is saved.'),
})

const SESSION_CREATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    cwd: { type: 'string' },
    agentPreset: { type: 'string' },
  },
} as const

const TARGET_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'session' },
        sessionId: { type: 'string', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'new_once' },
        sessionId: { type: 'string', required: true },
        create: { ...SESSION_CREATE_SCHEMA, required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'new' },
        create: { ...SESSION_CREATE_SCHEMA, required: true },
      },
    },
  ],
} as const

const DELIVERY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scheduledAt: { type: 'string', required: true },
    deliveredAt: { type: 'string', required: true },
    targetSessionId: { type: 'string', required: true },
  },
} as const

const MISSED_CHOICES = ['run', 'skip'] as const

const IDENTITY_PROPERTIES = {
  id: { type: 'string', required: true },
  title: { type: 'string', required: true },
  prompt: { type: 'string', required: true },
} as const

const STATE_PROPERTIES = {
  target: { ...TARGET_SCHEMA, required: true },
  status: { type: 'string', required: true, enum: ['active', 'paused', 'ended'] },
  updatedAt: { type: 'string' },
  lastDelivery: DELIVERY_SCHEMA,
  missed: { type: 'string', enum: MISSED_CHOICES },
  check: { type: 'string' },
  lastProblem: { type: 'string' },
} as const

/** Task without occurrences of its own. */
const UNTIMED_PROPERTIES = {
  type: 'object',
  additionalProperties: false,
  properties: { ...IDENTITY_PROPERTIES, ...STATE_PROPERTIES },
} as const

const TASK_PROPERTIES = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...IDENTITY_PROPERTIES,
    scheduledAt: { type: 'string', required: true },
    scheduledAtLocal: { type: 'string', required: true },
    ...STATE_PROPERTIES,
  },
} as const

const TASK_SCHEMA = {
  oneOf: [
    { ...TASK_PROPERTIES, properties: { ...TASK_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'rrule' }, rrule: { type: 'string', required: true } } },
    { ...TASK_PROPERTIES, properties: { ...TASK_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'cron' }, expression: { type: 'string', required: true }, timeZone: { type: 'string', required: true } } },
    { ...TASK_PROPERTIES, properties: { ...TASK_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'every' }, everySeconds: { type: 'integer', required: true } } },
    { ...TASK_PROPERTIES, properties: { ...TASK_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'after' }, afterSeconds: { type: 'integer', required: true } } },
    { ...TASK_PROPERTIES, properties: { ...TASK_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'at' } } },
    { ...TASK_PROPERTIES, properties: { ...TASK_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'daily' }, time: { type: 'string', required: true }, timeZone: { type: 'string', required: true } } },
    { ...TASK_PROPERTIES, properties: { ...TASK_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'weekly' }, time: { type: 'string', required: true }, timeZone: { type: 'string', required: true }, weekdays: { type: 'array', required: true, items: { type: 'integer' } } } },
    { ...UNTIMED_PROPERTIES, properties: { ...UNTIMED_PROPERTIES.properties, kind: { type: 'string', required: true, const: 'hook' } } },
  ],
} as const

const LIST_PAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    items: { type: 'array', required: true, items: TASK_SCHEMA },
    shown: { type: 'integer', required: true },
    total: { type: 'integer', required: true },
    limit: { type: 'integer', required: true },
    offset: { type: 'integer', required: true },
  },
} as const

const NOT_FOUND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    code: { type: 'string', required: true, const: 'schedule_not_found' },
  },
} as const

const DELETED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    deleted: { type: 'boolean', required: true, const: true },
  },
} as const

const CONFLICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    code: { type: 'string', required: true, const: 'schedule_conflict' },
  },
} as const

/** Errors every tool can return: a delegated caller and a withheld failure. */
const CALLER_ERRORS = ['subagent_session', 'internal_error'] as const

/** Errors of a new title, prompt, or recurrence. */
const CREATE_ERRORS = [
  'invalid_prompt', 'invalid_rule', 'invalid_time_zone', 'not_future', 'frequency_too_high', ...CALLER_ERRORS,
] as const

/** Errors of an invalid page request. */
const LIST_ERRORS = ['invalid_rule', ...CALLER_ERRORS] as const

/** Errors of a changed field or an invalid field combination. */
const EDIT_ERRORS = ['invalid_selector', ...CREATE_ERRORS] as const

/** Error result of one tool, limited to the codes that its output schema declares. */
interface DeclaredError<C extends ScheduleToolError['code']> {
  readonly code: C
  readonly message: string
}

/** Build the exact two-field error schema of one tool from the codes it can return. */
function errorSchema<const C extends string>(codes: readonly C[]) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      code: { type: 'string', required: true, enum: codes },
      message: { type: 'string', required: true },
    },
  } as const
}

const CREATE_OUTPUT_SCHEMA = { oneOf: [TASK_SCHEMA, errorSchema(CREATE_ERRORS)] } as const
const CONFIRMED_CREATE_OUTPUT_SCHEMA = {
  oneOf: [TASK_SCHEMA, errorSchema([...CREATE_ERRORS, 'creation_cancelled', 'destination_required', 'confirmation_expired'])],
} as const
const LIST_OUTPUT_SCHEMA = { oneOf: [LIST_PAGE_SCHEMA, errorSchema(LIST_ERRORS)] } as const
const VIEW_OUTPUT_SCHEMA = { oneOf: [TASK_SCHEMA, NOT_FOUND_SCHEMA, errorSchema(CALLER_ERRORS)] } as const
const EDIT_OUTPUT_SCHEMA = {
  oneOf: [TASK_SCHEMA, DELETED_SCHEMA, NOT_FOUND_SCHEMA, CONFLICT_SCHEMA, errorSchema(EDIT_ERRORS)],
} as const

const MANAGEMENT_AUTHORIZATION =
  'Only create or modify scheduled tasks at the user\'s explicit request; '
  + 'prior explicit user authorization for the running scheduled task remains valid.'

const INTERACTIVE_GUIDANCE =
  'Before creating a task, identify material decisions the user already supplied or the conversation, workspace, '
  + 'or browser time zone establishes. Use schedule_clarify for the rest. Cover the goal, inputs or sources, '
  + 'scope, cadence, date or local time, time zone, output, and any consequential actions when relevant. '
  + 'For example, "every day" establishes frequency, but not the hour. '
  + 'Recommend an option without treating it as an answer. Offer manual input for open decisions and keep '
  + 'product-defined choices closed. Ask only about unresolved decisions. Use the answers as given, follow up '
  + 'if they remain ambiguous, and stop creation after cancellation or if no answers were confirmed.'

const CREATE_DESCRIPTION =
  'Create a scheduled task. At each occurrence of rrule, prompt is delivered to the target session '
  + 'as a scheduled message from the user. The result includes the task id and the next occurrence as scheduledAt in UTC '
  + 'and scheduledAtLocal in the zone of rrule. '
  + 'After downtime, only the latest missed occurrence is delivered, unless missed is skip. Delivery can repeat after a crash.'

/** Sentence of a Host whose tasks receive requests from the web. */
const WEB_REQUESTS = ' A task created without rrule has kind hook and no schedule: every HTTP request to its web address starts it, '
  + 'and the request body is delivered with prompt. Use it when another system tells that something happened. You cannot see the address: '
  + 'the user opens the task to copy it.'

const LIST_DESCRIPTION =
  'List scheduled tasks, including tasks created from other sessions. Active tasks come first, ordered by scheduledAt.'

const VIEW_DESCRIPTION = 'View one scheduled task by id.'

const EDIT_DESCRIPTION = 'Update, pause, resume, or delete one scheduled task by id. Deleting does not retract queued messages. '
  + 'A recurring task that keeps failing is paused; its lastProblem tells the cause, and active true resumes it.'

const MISSED_HELP = 'What happens to an occurrence that passes while the computer is off or the previous delivery still runs: '
  + 'run delivers the latest one afterwards; skip waits for the next one. Defaults to run.'

const CHECK_HELP = 'Optional shell command that decides before each timed delivery whether the work is needed. '
  + 'Use it when a task only matters after something changed, and make it print only what is new. '
  + 'When it prints nothing, the occurrence passes and no model runs. What it prints is delivered with prompt. '
  + 'A nonzero exit code counts as a failure. It runs in the working directory of the target session, without approval and '
  + 'without writing outside that directory. Run it once yourself before you save it.'

const TITLE_HELP = `Task name of at most ${MAX_TITLE_LENGTH} characters in the user's language: action plus object. `
  + 'Omit timing, status, ids, and bracketed suffixes.'

const RRULE_HELP =
  'Supported RFC 5545 subset: one DTSTART line, a newline, and one RRULE line. '
  + 'DTSTART ends in Z for UTC or carries TZID with an IANA time zone; '
  + 'a fixed offset such as UTC+5 is Etc/GMT-5, with the sign reversed. '
  + 'DTSTART must name an existing local time. A TZID rule keeps local clock time across daylight-saving changes; '
  + 'generated nonexistent local times are skipped, and repeated ones occur once, at the earlier instant. '
  + 'DTSTART may be in the past; delivery starts with the first occurrence after creation. '
  + 'A one-time delivery is RRULE:FREQ=DAILY;COUNT=1. '
  + 'No SECONDLY; BYSECOND takes one value. COUNT is at most 1000; use UNTIL for longer rules. '
  + 'MINUTELY and HOURLY accept no BY parts, so select clock times with DAILY or WEEKLY plus BYHOUR and BYMINUTE. '
  + 'BYMONTHDAY and ordinal BYDAY require MONTHLY or YEARLY; BYYEARDAY and BYWEEKNO require YEARLY. '
  + 'Ordinal BYDAY cannot combine with BYWEEKNO. Each FREQ period allows at most 10080 candidates before BYSETPOS, '
  + 'which accepts at most 31 values. '
  + 'UNTIL is a UTC instant ending in Z. '
  + 'Example: "DTSTART;TZID=Asia/Singapore:20260901T080000\\nRRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"'

const TARGET_CHOICES = ['this_session', 'new_once', 'new'] as const
type TargetChoice = typeof TARGET_CHOICES[number]

const DESTINATION_OPTIONS: Record<TargetChoice, PresentedQuestionOption> = {
  this_session: {
    label: 'This conversation',
    description: 'All runs appear here.',
    display: {
      label: { en: 'This conversation', pt: 'Esta conversa' },
      description: { en: 'All runs appear here.', pt: 'Todas as rodadas ficam aqui.' },
    },
  },
  new_once: {
    label: 'One dedicated conversation',
    description: 'The first run opens it. Later runs use it too.',
    display: {
      label: { en: 'One dedicated conversation', pt: 'Uma conversa dedicada' },
      description: { en: 'The first run opens it. Later runs use it too.', pt: 'A primeira rodada abre a conversa. As próximas usam a mesma.' },
    },
  },
  new: {
    label: 'New conversation each time',
    description: 'Every run opens its own conversation.',
    display: {
      label: { en: 'New conversation each time', pt: 'Nova conversa a cada rodada' },
      description: { en: 'Every run opens its own conversation.', pt: 'Cada rodada fica em uma conversa separada.' },
    },
  },
}

const DESTINATION_QUESTION = { en: 'Where should this automation run?', pt: 'Onde a automação deve rodar?' }

async function chooseDestination(
  agent: Agent,
  record: ReturnType<typeof createRRuleScheduleRecord> | HookScheduleRecord,
  check: string,
  recommended: TargetChoice,
  signal: AbortSignal,
): Promise<TargetChoice | undefined> {
  const firstRun = record.kind === 'hook' ? undefined : formatScheduleLocalTime(record, record.scheduledAt).replace('T', ' ').replace(/(:00)?([+-]\d{2}:\d{2})$/, ' UTC$2')
  const plain = (text: string): string => text.replace(/[\\`*_{}\[\]()#+\-.!|>]/g, '\\$&')
  const instruction = plain(record.prompt)
  const detail = {
    en: `${firstRun === undefined ? '**Starts:** when its web address receives a request' : `**First run:** ${firstRun}`}\n\n**Task:** ${instruction}${check === '' ? '' : `\n\n**Check before each run:** ${plain(check)}`}`,
    pt: `${firstRun === undefined ? '**Começa:** quando o endereço na web recebe um pedido' : `**Primeira execução:** ${firstRun}`}\n\n**Tarefa:** ${instruction}${check === '' ? '' : `\n\n**Checagem antes de cada execução:** ${plain(check)}`}`,
  }
  const result = await agent.ctx.get('userQuestions')?.ask({
    agent,
    signal,
    questions: [{
      id: 'destination',
      header: record.title,
      question: DESTINATION_QUESTION.en,
      display: DESTINATION_QUESTION,
      detail: detail.en,
      detailDisplay: detail,
      choiceOnly: true,
      options: TARGET_CHOICES.map(target => ({
        ...DESTINATION_OPTIONS[target],
        ...target === recommended ? { recommended: true } : {},
      })),
    }],
  })
  const [answer] = result?.answers ?? []
  if (result?.answers.length !== 1 || answer?.id !== 'destination'
    || answer.custom !== undefined || answer.selected.length !== 1) return undefined
  return TARGET_CHOICES.find(target => DESTINATION_OPTIONS[target].label === answer.selected[0])
}

/**
 * Describe the target choices, naming the configured spacing of `new` deliveries when it exceeds the one-minute
 * spacing of every task.
 * @param newSessionIntervalSeconds - Effective `newSessionIntervalSeconds` of the Host Schedule service.
 * @returns The `target` parameter description.
 */
function targetHelp(newSessionIntervalSeconds: number): string {
  const spacing = newSessionIntervalSeconds <= MIN_EVERY_INTERVAL_SECONDS
    ? ''
    : newSessionIntervalSeconds % 60 === 0
      ? `, at most once every ${newSessionIntervalSeconds / 60} minutes`
      : `, at most once every ${newSessionIntervalSeconds} seconds`
  return 'this_session delivers to this session; '
    + 'new_once delivers to the same new session every time, opened at the first delivery; new opens a different '
    + `new session for every delivery${spacing}. New sessions use this session's working directory and preset. `
    + 'With this_session or new_once, a delivery waits until the previous one finishes, and only the latest occurrence '
    + 'that passed meanwhile is delivered. '
    + 'Use this_session for reminders and for follow-ups to this conversation; use new_once or new for independent work, '
    + 'such as a recurring report, and whenever the user asks for a new conversation.'
}

/** Edit parameters that only an update accepts. */
const PATCH_FIELDS = ['title', 'prompt', 'rrule', 'target', 'active', 'missed', 'check'] as const

/** Deterministic model content for every canonical Schedule value. */
function renderValue(_args: unknown, value: unknown): ContentBlock[] {
  // The ToolRuntime has already validated the value against the lossless-JSON output schema.
  const text = JSON.stringify(value)
  return [{ type: 'text', text }]
}

/** Authoritative timing and management fields, without Host delivery bookkeeping. */
type ModelTask =
  & (Exclude<ScheduleRecord, HookScheduleRecord> & { readonly scheduledAtLocal: string } | Omit<HookScheduleRecord, 'scheduledAt'>)
  & Pick<ScheduleCatalogEntry, 'target' | 'status' | 'updatedAt'>
  & { readonly lastDelivery?: Pick<ScheduleDeliveryReceipt, 'scheduledAt' | 'deliveredAt' | 'targetSessionId'> }
  & { readonly lastProblem?: string }

/** What failed in an occurrence, as the model reads it. */
const FAILURE_CAUSES: Readonly<Record<NonNullable<ScheduleCatalogEntry['failures']>['cause'], string>> = {
  run: 'the run ended in an error',
  check: 'the check command failed',
  delivery: 'the target session could not be opened',
}

/**
 * Say why the latest occurrences were not delivered or did not work. One sentence each, because the fields would repeat in
 * every kind of task of every result type.
 */
function problemOf({ lastSkip, failures }: Pick<ScheduleCatalogEntry, 'lastSkip' | 'failures'>): string | undefined {
  const sentences: string[] = []
  if (failures !== undefined) {
    const { count, since, scheduledAt, cause, detail, paused } = failures
    sentences.push(`${count} failed in a row since ${since}. In the latest, of ${scheduledAt}, ${FAILURE_CAUSES[cause]}`
      + `${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}.`)
    if (paused) sentences.push('The task was paused because of this.')
  }
  if (lastSkip !== undefined) {
    sentences.push(`The occurrence of ${lastSkip.scheduledAt} was skipped: `
      + `${lastSkip.reason === 'missed' ? 'the computer was off or busy' : 'the check printed nothing'}.`)
  }
  return sentences.length === 0 ? undefined : sentences.join(' ')
}

/** Preserve timing, destination, and edit revision while withholding Host bookkeeping. */
function modelTask(task: ScheduleCatalogEntry): ModelTask {
  const { involvedSessionIds: _involved, createdAt: _created, executionActive: _execution,
    deliveryFloorEndsAt: _floor, lastDelivery, lastSkip, failures, ...record } = task
  const lastProblem = problemOf({ lastSkip, failures })
  const delivered = {
    ...lastDelivery === undefined ? {} : { lastDelivery: {
      scheduledAt: lastDelivery.scheduledAt, deliveredAt: lastDelivery.deliveredAt, targetSessionId: lastDelivery.targetSessionId,
    } },
    ...lastProblem === undefined ? {} : { lastProblem },
  }
  if (record.kind === 'hook') {
    // It has no occurrence, so the time it was stored with would read as one.
    const { scheduledAt: _since, ...untimed } = record
    return { ...untimed, ...delivered }
  }
  return { ...record, scheduledAtLocal: formatScheduleLocalTime(task, task.scheduledAt), ...delivered }
}

/** Pure generic pending card. */
function present(title: string, kind: 'read' | 'other', rawInput?: unknown): GenericCallView {
  return { card: 'generic', title, kind, ...rawInput === undefined ? {} : { rawInput } }
}

/** Stable error for failures not safe to expose. */
function internalError(): InternalScheduleError {
  return { code: 'internal_error', message: 'The schedule operation failed.' }
}

/**
 * Run one Schedule operation for the root Agent that dispatched the call.
 *
 * A delegated subagent cannot use scheduled tasks, so every tool refuses it here even when its preset exposes the
 * tool. An input error keeps its code when the tool declares that code; every other failure becomes `internal_error`.
 * @param exec - Run context of the call.
 * @param codes - Error codes of the tool.
 * @param operation - Service call for the calling Agent.
 * @returns The operation result, or an error with a declared code.
 */
async function runForCaller<T, const C extends ScheduleToolError['code']>(
  exec: ToolRunContext,
  codes: readonly C[],
  operation: (agent: Agent) => Promise<T>,
): Promise<T | DeclaredError<C> | SubagentSessionError | InternalScheduleError> {
  const agent = exec.agent
  if (agent === undefined) return internalError()
  if (delegationDepthOf(agent) > 0) {
    return { code: 'subagent_session', message: 'A delegated subagent cannot use scheduled tasks.' }
  }
  try {
    return await operation(agent)
  } catch (error: unknown) {
    if (error instanceof ScheduleInputError) {
      const code = codes.find(code => code === error.code)
      if (code !== undefined) return { code, message: error.message }
    }
    return internalError()
  }
}

/**
 * Resolve one model target choice to a delivery destination.
 *
 * A created Session uses the caller's project directory and current composed preset; a preset selection in an
 * empty Session changes that composition without rewriting the Session header.
 * @param agent - Calling root Agent.
 * @param target - Model target choice.
 * @returns Destination request for the Schedule service.
 */
function targetFor(agent: Agent, target: TargetChoice): ScheduleTargetRequest {
  if (target === 'this_session') return { kind: 'session', sessionId: agent.session.id }
  // The project may not be where the Session was created, which can even be a directory of another computer.
  const cwd = agent.ctx.get('workspaceRegistry')?.projectPathOf(agent.session.id) ?? agent.session.header.cwd
  const agentPreset = agent.ctx.get('agentPresets')?.composedPreset(agent.ctx)
  return {
    kind: target,
    create: {
      ...(cwd === undefined ? {} : { cwd }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    },
  }
}

/**
 * Register the Schedule tools and shared guidance in the mounting scope.
 *
 * Each call acts for the Agent that dispatched it, so a mount outside an
 * agent scope still registers the tools but every call without a caller Agent
 * is refused as an internal failure.
 * @param ctx - Context owning the tool and system-prompt registries and the Host Schedule service.
 * @param config - Whether an interactive client chooses the delivery destination.
 */
export function apply(ctx: Context, { confirmCreation = false }: Config = {}): void {
  ctx.inject(['schedule'], (scope) => { registerScheduleTools(scope, confirmCreation) })
}

/**
 * Register the tools and shared guidance in the scope that resolved Schedule.
 * @param ctx - Scope whose `schedule` service the tools act through.
 * @param confirmCreation - Require a destination chosen through the user-questions service.
 */
function registerScheduleTools(ctx: Context, confirmCreation: boolean): void {
  ctx.systemPrompt.section({
    name: 'tool:schedule',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SCHEDULE'),
    text: ({ scope }) => {
      const canCreate = ctx.tools.get('schedule_create', scope) !== undefined
      if (!canCreate && ctx.tools.get('schedule_edit', scope) === undefined) return ''
      return canCreate && confirmCreation
        ? `${MANAGEMENT_AUTHORIZATION}\n\n${INTERACTIVE_GUIDANCE}` : MANAGEMENT_AUTHORIZATION
    },
  })

  if (confirmCreation) {
    ctx.tools.register(defineTool({
      name: 'schedule_clarify',
      description: 'Ask the user about missing or ambiguous automation details with concise choices and a recommendation. '
        + 'Returns the confirmed answers. This call does not create a task.',
      parameters: clarificationParameters,
      output: { schema: clarificationOutput, render: renderValue },
      execute(args, exec) {
        return runForCaller(exec, CALLER_ERRORS, agent => clarifySchedule(agent, args.title, args.questions, exec.signal))
      },
      presentCall: args => present('Confirm automation details', 'other', args.title),
    }))
  }

  // Plugin configuration is fixed for the life of the Host service, so the description is read once.
  const targetDescription = targetHelp(ctx.schedule.deliveryLimits().newSessionIntervalSeconds)
  const { webRequests } = ctx.schedule
  const createDescription = webRequests ? CREATE_DESCRIPTION + WEB_REQUESTS : CREATE_DESCRIPTION

  ctx.tools.register(defineTool({
    name: 'schedule_create',
    description: confirmCreation
      ? `${createDescription} Call only after the scope and timing are known. Use schedule_clarify for missing decisions. This call shows a preview and a destination picker before saving. Respect cancellation and wait for a new request before retrying.`
      : createDescription,
    parameters: {
      title: {
        type: 'string',
        required: true,
        description: TITLE_HELP,
      },
      prompt: { type: 'string', required: true, description: 'Instruction delivered at each occurrence.' },
      ...webRequests
        ? { rrule: { type: 'string', description: `Omit for a task that only a web request starts. ${RRULE_HELP}` } as const }
        : { rrule: { type: 'string', required: true, description: RRULE_HELP } as const },
      missed: { type: 'string', enum: MISSED_CHOICES, description: MISSED_HELP },
      check: { type: 'string', description: CHECK_HELP },
      ...confirmCreation ? {
        recommended_destination: {
          type: 'string', enum: TARGET_CHOICES,
          description: 'Optional destination recommendation. Defaults to this_session. The user still chooses the actual destination.',
        } as const,
      } : { target: { type: 'string', required: true, enum: TARGET_CHOICES, description: targetDescription } as const },
    },
    output: { schema: confirmCreation ? CONFIRMED_CREATE_OUTPUT_SCHEMA : CREATE_OUTPUT_SCHEMA, render: renderValue },
    execute(args, exec) {
      return runForCaller(exec, CREATE_ERRORS, async (agent) => {
        let target: TargetChoice | undefined
        if (confirmCreation) {
          const draft = args.rrule === undefined ? createHookScheduleRecord(ScheduleId('draft'), args.title, args.prompt, Date.now())
            : createRRuleScheduleRecord(ScheduleId('draft'), args.title, args.prompt, args.rrule, Date.now())
          const recommended = TARGET_CHOICES.find(candidate =>
            'recommended_destination' in args && args.recommended_destination === candidate) ?? 'this_session'
          try {
            target = await chooseDestination(agent, draft, args.check?.trim() ?? '', recommended, exec.signal)
          } catch (error: unknown) {
            if (!(error instanceof UserQuestionError)) throw error
            if (error.code === 'ASK_CANCELLED') {
              return { code: 'creation_cancelled' as const, message: 'The user cancelled creation of the scheduled task.' }
            }
            if (error.code !== 'NO_PROVIDER') throw error
          }
          if (target === undefined) {
            return { code: 'destination_required' as const, message: 'The destination was not confirmed. No task was created.' }
          }
          if (draft.kind !== 'hook' && Date.now() >= Date.parse(draft.scheduledAt)) {
            return {
              code: 'confirmation_expired' as const,
              message: 'The displayed first run has passed. Confirm a new first run before creating the task.',
            }
          }
        } else {
          // The non-interactive parameter schema requires a value from TARGET_CHOICES.
          target = (args as typeof args & { target: TargetChoice }).target
        }
        return modelTask(await ctx.schedule.create({
          title: args.title, prompt: args.prompt, target: targetFor(agent, target),
          timing: args.rrule === undefined ? { kind: 'hook' } : { kind: 'rrule', rrule: args.rrule },
          ...args.missed === undefined ? {} : { missed: args.missed }, ...args.check === undefined ? {} : { check: args.check },
        }, agent.session.id, exec.signal))
      })
    },
    presentCall: args => present('Create scheduled task', 'other', args.title),
  }))

  ctx.tools.register(defineTool({
    name: 'schedule_list',
    description: LIST_DESCRIPTION,
    parameters: {
      active: {
        type: 'boolean',
        description: 'true for active tasks only; false for paused and ended tasks only; omitted for all tasks.',
      },
      limit: { type: 'integer', description: `Page size from 1 to ${MAX_LIST_LIMIT}; defaults to ${DEFAULT_LIST_LIMIT}.` },
      offset: { type: 'integer', description: 'Number of tasks to skip; defaults to 0.' },
    },
    output: { schema: LIST_OUTPUT_SCHEMA, render: renderValue },
    execute({ active, limit, offset }, exec) {
      // The open parameter root admits unknown keys; only the declared page fields select the Host-wide list.
      return runForCaller(exec, LIST_ERRORS, () => ctx.schedule.list({
        ...(active === undefined ? {} : { active }),
        ...(limit === undefined ? {} : { limit }),
        ...(offset === undefined ? {} : { offset }),
      }).then(page => ({ ...page, items: page.items.map(modelTask) })))
    },
    presentCall: () => present('List scheduled tasks', 'read'),
  }))

  ctx.tools.register(defineTool({
    name: 'schedule_view',
    description: VIEW_DESCRIPTION,
    parameters: {
      id: { type: 'string', required: true, description: 'Task id.' },
    },
    output: { schema: VIEW_OUTPUT_SCHEMA, render: renderValue },
    execute(args, exec) {
      return runForCaller(exec, CALLER_ERRORS, () => ctx.schedule.view({ id: ScheduleId(args.id) })
        .then(result => 'kind' in result ? modelTask(result) : result))
    },
    presentCall: args => present('View scheduled task', 'read', args.id),
  }))

  ctx.tools.register(defineTool({
    name: 'schedule_edit',
    description: EDIT_DESCRIPTION,
    parameters: {
      id: { type: 'string', required: true, description: 'Task id.' },
      action: {
        type: 'string',
        required: true,
        enum: ['update', 'delete'],
        description: 'update applies the provided fields, at least one; delete removes the task.',
      },
      title: { type: 'string', description: TITLE_HELP },
      prompt: { type: 'string', description: 'New instruction delivered at each occurrence.' },
      rrule: { type: 'string', description: 'New recurrence in the schedule_create rrule format.' },
      target: { type: 'string', enum: TARGET_CHOICES, description: 'Omit to retain the destination and its creation settings. '
        + 'Providing target replaces them; new_once reserves a different Session. New targets capture this Session\'s '
        + 'working directory and preset. Choices are the same as schedule_create.' },
      active: { type: 'boolean', description: 'false pauses the task; true resumes only if its timing has a future occurrence. '
        + 'Otherwise provide a new rrule.' },
      missed: { type: 'string', enum: MISSED_CHOICES, description: MISSED_HELP },
      check: { type: 'string', description: 'New check command, as in schedule_create. An empty string removes it.' },
      expectedUpdatedAt: {
        type: 'string',
        description: 'updatedAt from the latest result that returned this task; '
          + 'if the task changed after that result, the result is schedule_conflict and nothing changes.',
      },
    },
    output: { schema: EDIT_OUTPUT_SCHEMA, render: renderValue },
    execute(args, exec) {
      return runForCaller(exec, EDIT_ERRORS, (agent) => {
        const id = ScheduleId(args.id)
        const expected = args.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: args.expectedUpdatedAt }
        let request: ScheduleEditRequest
        if (args.action === 'delete') {
          if (PATCH_FIELDS.some(field => args[field] !== undefined)) {
            throw new ScheduleInputError('invalid_selector', 'delete accepts only id, action, and expectedUpdatedAt.')
          }
          request = { id, action: 'delete', ...expected }
        } else {
          const patch = {
            ...(args.title === undefined ? {} : { title: args.title }),
            ...(args.prompt === undefined ? {} : { prompt: args.prompt }),
            ...(args.rrule === undefined ? {} : { timing: { kind: 'rrule' as const, rrule: args.rrule } }),
            ...(args.target === undefined ? {} : { target: targetFor(agent, args.target) }),
            ...(args.active === undefined ? {} : { active: args.active }),
            ...(args.missed === undefined ? {} : { missed: args.missed }),
            ...(args.check === undefined ? {} : { check: args.check }),
          }
          if (Object.keys(patch).length === 0) {
            throw new ScheduleInputError('invalid_selector', 'update requires at least one of title, prompt, rrule, target, active, missed, or check.')
          }
          request = { id, action: 'update', patch, ...expected }
        }
        return ctx.schedule.edit(request, agent.session.id, exec.signal)
          .then(result => 'kind' in result ? modelTask(result) : result)
      })
    },
    presentCall: args => present(args.action === 'delete' ? 'Delete scheduled task' : 'Edit scheduled task', 'other', args.id),
  }))
}
