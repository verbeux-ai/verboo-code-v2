/** Host timer over standalone tasks; target Session activation is a delivery operation. */
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'schedule': {
      kind: 'schedule'
      /** Zone of the computer that the task belongs to, when another Host delivers it. */
      clientTimeZone?: string
    } & ContextFormed
  }
}
import { SessionId, type SessionId as SessionIdType } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-workspace'
import {
  isRecurringScheduleRecord, MIN_EVERY_INTERVAL_SECONDS, renderCheckLines, renderRecurringReminderBatchFraming, renderReminderFraming,
  type RecurringOccurrence, type ReminderCheck,
} from './domain.ts'
import { formatScheduleLocalTime } from './domain.ts'
import { failureDetail, runCheck, type CheckLimits, type CheckOutcome } from './check.ts'
import { MAX_MESSAGE_REQUESTS, renderRequestFraming } from './requests.ts'
import { dueOccurrence, failed, missed, passed, skipped, type GuardLimits } from './guards.ts'
import { appendDelivery } from './delivery-history.ts'
import type { ScheduleTask } from './storage.ts'
import type {
  DeliveryRetentionBounds, ScheduleDefaults, ScheduleDeliveryReceipt, ScheduleId, ScheduleSessionCreateSpec, WebRequest, WebRequestOutcome,
} from './types.ts'

/** Largest delay Node timers represent without clamping. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Fixed per-task delivery floor interval, timed or manual, of a target other than `new`; it matches the shortest recurrence spacing. */
export const MIN_DELIVERY_INTERVAL_MS = MIN_EVERY_INTERVAL_SECONDS * 1_000

/** Resolved deployment limits of one runtime. */
export interface ScheduleRuntimeLimits extends GuardLimits {
  /** Retention window and record cap applied on each delivery commit. */
  readonly retention: DeliveryRetentionBounds
  /** Delivery floor interval of one task whose every delivery creates a Session. */
  readonly newSessionIntervalMs: number
  /** Limits of the check command that a task may run before its deliveries. */
  readonly check: CheckLimits
}

/** Check of one occurrence; it has no outcome while its command runs. */
interface TaskCheck {
  readonly command: string
  readonly scheduledAt: string
  outcome?: CheckOutcome | { readonly kind: 'unreachable'; readonly detail: string }
}

/** Tasks that one delivered message runs, until the turn that reads it ends. */
interface DeliveredRun {
  readonly sessionId: SessionIdType
  readonly tasks: readonly { readonly id: ScheduleId; readonly scheduledAt: string }[]
  /** Whether a turn has read the message. */
  read: boolean
}

/** Describe a finished check for the message that it lets through. */
function reminderCheck(check: TaskCheck | undefined): ReminderCheck | undefined {
  if (check?.outcome === undefined) return undefined
  const { command, outcome } = check
  return outcome.kind === 'output' ? { command, output: outcome.text }
    : outcome.kind === 'nothing' ? { command, output: '' } : { command, error: outcome.detail }
}

/** Target Session of one delivery and its live Agent. */
interface DeliveryTarget {
  readonly sessionId: SessionIdType
  readonly agent: Agent
}

/** Message identity, acknowledgment time, and, while a delivered task holds its slot, Agent activity of one enqueued reminder. */
interface SentReminder {
  readonly messageId: ScheduleDeliveryReceipt['messageId']
  readonly deliveredAt: string
  readonly execution: Promise<void> | undefined
}

/**
 * Return the Session whose due recurring tasks share one message.
 * @param task - Due task.
 * @returns Target Session of a recurring `session` task, or undefined for a task delivered alone.
 */
function batchSessionOf(task: ScheduleTask): SessionIdType | undefined {
  const { target, record } = task
  return target.kind === 'session' && isRecurringScheduleRecord(record)
    ? target.sessionId
    : undefined
}

/** Owns at most one timer across recomputations; delivery and management share the serialized operation. */
export class ScheduleRuntime {
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private readonly executing = new Set<ScheduleId>()
  private stopping = false
  private requested = false
  private readonly unsubscribeAdmission: () => void
  private readonly unsubscribeRuns: () => void
  private readonly checks = new Map<ScheduleId, TaskCheck>()
  private readonly checking = new Set<Promise<void>>()
  private readonly stopChecks = new AbortController()
  private readonly runs = new Map<ScheduleDeliveryReceipt['messageId'], DeliveredRun>()

  /**
   * @param ctx - Host services used to resume and enqueue.
   * @param tasks - Current durable tasks.
   * @param transact - Serialize delivery against management writes.
   * @param commit - Persist one task value and publish its change; delivery commits status, target, and receipt together.
   * @param changed - Publish a change that has no task write, such as an execution reaching whole-agent idle.
   * @param limits - Resolved retention and new-Session admission limits.
   * @param resolveAgent - Host fallback after embedding activation handlers delegate.
   * @param elsewhere - Whether another Host delivers a task now, which this one then neither times nor runs.
   */
  constructor(
    private readonly ctx: Context,
    private readonly tasks: () => readonly ScheduleTask[],
    private readonly transact: <T>(work: () => Promise<T>) => Promise<T>,
    private readonly commit: (task: ScheduleTask) => Promise<void>,
    private readonly changed: () => void,
    private readonly limits: ScheduleRuntimeLimits,
    private readonly resolveAgent: (sessionId: SessionIdType) => Promise<Agent>,
    private readonly elsewhere: (task: ScheduleTask) => boolean,
  ) {
    this.unsubscribeAdmission = ctx.agents.exitAdmission.onReopen(() => {
      if (this.requested && !this.stopping) this.requestDrive()
    })
    this.unsubscribeRuns = ctx.on('session/event', (session, event) => { this.followRuns(session, event) })
  }

  /**
   * Recompute the nearest obligation after startup or a durable change.
   * Dispatch failures are logged; refused admission does not retry automatically.
   */
  requestDrive(): void {
    if (this.stopping) return
    this.requested = true
    this.clearTimer()
    if (this.running !== undefined) return
    let run: Promise<void>
    try {
      run = this.ctx.agents.withoutInitiator(async () => {
        while (this.requested && !this.stopping) {
          this.requested = false
          await this.transact(async () => { await this.drive() })
        }
      })
    } catch (error: unknown) {
      // A reversible exit lease can briefly block a due delivery. Keep the
      // request pending and resume it if that lease is cancelled or expires.
      if (this.ctx.agents.exitAdmission.isFrozen) return
      // Ancestor unloading closes initiator admission before runtime cleanup runs.
      this.requested = false
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
      return
    }
    this.running = run
    void run.catch((error: unknown) => {
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
    }).finally(() => {
      this.running = undefined
      /* v8 ignore next -- a request can arrive in the microtask gap between the drive loop and this finalizer. */
      if (this.requested && !this.stopping) this.requestDrive()
    })
  }

  /** Drive again for stored tasks only: a drive is new work, which would cancel a reserved exit for nothing. */
  recheck(): void {
    if (!this.stopping && this.tasks().length > 0) this.requestDrive()
  }

  /** Stop the timer and drain an accepted delivery before storage closes. */
  async dispose(): Promise<void> {
    this.stopping = true
    this.unsubscribeAdmission()
    this.unsubscribeRuns()
    this.clearTimer()
    this.stopChecks.abort(new Error('Schedule runtime is stopping'))
    await Promise.all(this.checking)
    // requestDrive reports execution failures; teardown only waits for quiescence.
    await this.running?.catch(() => undefined)
  }

  /**
   * Queue one manual execution without consuming or moving its scheduled occurrence. The check of the task runs first and
   * only informs the delivery, because the user asked for this run.
   * @param id - Canonical task identity resolved again inside the shared transaction.
   * @param signal - Cancellation checked after entering the transaction and before delivery.
   * @returns Admission and task state after durable Session inbox acknowledgement, or undefined when deleted first.
   */
  async runNow(id: ScheduleId, signal?: AbortSignal): Promise<
    { readonly task: ScheduleTask; readonly admitted: boolean } | undefined
  > {
    return this.ctx.agents.withoutInitiator(async () => {
      const check = await this.checkNow(id, signal)
      return this.transact(() => this.runOnce(id, check, signal))
    })
  }

  /**
   * Deliver requests to the web address of a task, which move no occurrence. The check of the task runs first and only
   * informs the delivery. A failed delivery counts as one failed occurrence, and the caller keeps the requests.
   * @param id - Task that the address belongs to.
   * @param requests - At least one request, oldest first.
   * @returns What became of them, after the durable Session inbox acknowledgement when the message was delivered.
   */
  async receive(id: ScheduleId, requests: readonly [WebRequest, ...WebRequest[]]): Promise<WebRequestOutcome> {
    return this.ctx.agents.withoutInitiator(async () => {
      const check = await this.checkNow(id, undefined)
      return this.transact(async () => {
        if (this.tasks().find(candidate => candidate.record.id === id)?.status !== 'active') return { kind: 'discarded' }
        const taken = requests.slice(0, MAX_MESSAGE_REQUESTS)
        try {
          const ran = await this.runOnce(id, check, undefined, taken)
          return ran?.admitted === true ? { kind: 'started', count: taken.length } : { kind: 'later' }
        } catch (error: unknown) {
          const task = this.tasks().find(candidate => candidate.record.id === id) as ScheduleTask
          const counted = this.stopping ? undefined : failed(
            task, { scheduledAt: requests[0].receivedAt, cause: 'delivery', detail: failureDetail(String(error)) }, Date.now(), this.limits,
          )
          if (counted !== undefined) await this.commit(counted)
          throw error
        }
      })
    })
  }

  /** Whether another delivery holds this task back now, or another Host owns it. */
  private held(task: ScheduleTask): boolean {
    return this.elsewhere(task) || this.executing.has(task.record.id) || this.nextAdmissionAt(task) > Date.now()
  }

  /** Run the check of a task that a user starts, outside the transaction, so that it delays no other change. */
  private async checkNow(id: ScheduleId, signal: AbortSignal | undefined): Promise<TaskCheck | undefined> {
    const task = this.tasks().find(candidate => candidate.record.id === id)
    if (task?.check === undefined || this.held(task)) return undefined
    const check: TaskCheck = { command: task.check, scheduledAt: task.record.scheduledAt }
    check.outcome = await this.outcomeOf(task, task.check, signal === undefined ? this.stopChecks.signal
      : AbortSignal.any([signal, this.stopChecks.signal]))
    return check
  }

  /** Deliver one run that no occurrence starts inside the shared transaction: a manual one, or one that requests start. */
  private async runOnce(
    id: ScheduleId, check: TaskCheck | undefined, signal: AbortSignal | undefined, requests?: readonly WebRequest[],
  ): Promise<
    { readonly task: ScheduleTask; readonly admitted: boolean } | undefined
  > {
    signal?.throwIfAborted()
    const task = this.tasks().find(candidate => candidate.record.id === id)
    if (task === undefined) return
    if (this.held(task) || await this.recoverOutstandingExecution(task)) return { task, admitted: false }
    const target = await this.resolveTarget(task)
    if (this.stopping) throw new Error('Schedule runtime is stopping')
    // Sample the occurrence after Session restoration, which can take longer than one recurrence interval.
    const occurrenceAt = new Date(Date.now()).toISOString()
    const held = task.target.kind !== 'new' ? [id] : []
    const text = requests === undefined ? renderReminderFraming({ ...task.record, scheduledAt: occurrenceAt }, reminderCheck(check))
      : renderRequestFraming(task.record, requests, renderCheckLines(reminderCheck(check)))
    const sent = await this.send(target.agent, text, held, [{ task, scheduledAt: occurrenceAt }])
    const committed = new Set<ScheduleId>()
    try {
      const delivered = this.delivered(task, {
        scheduledAt: occurrenceAt, deliveredAt: sent.deliveredAt, messageId: sent.messageId, targetSessionId: target.sessionId,
      })
      await this.commit(delivered)
      committed.add(id)
      return { task: delivered, admitted: true }
    } finally {
      this.settle(held, committed, sent.execution)
    }
  }

  /** Whether a schedule delivery or its transaction is in flight. */
  get exitActivity(): 'idle' | 'busy' | 'unknown' {
    if (this.stopping) return 'unknown'
    return this.running !== undefined || this.requested || this.executing.size > 0 || this.checking.size > 0 ? 'busy' : 'idle'
  }

  /**
   * Whether a queued or running execution holds this task's slot.
   * @param id - Task identity.
   * @returns Whether a delivery to the task's reused target Session has not yet reached whole-agent idle; a `new` target holds no slot.
   */
  isExecutionActive(id: ScheduleId): boolean {
    return this.executing.has(id)
  }

  /**
   * End of this task's current minimum delivery interval.
   * @param task - Current durable task state.
   * @returns Epoch milliseconds while the interval remains in the future.
   */
  deliveryFloorEnd(task: ScheduleTask): number | undefined {
    const end = this.nextAdmissionAt(task)
    return end > Date.now() ? end : undefined
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  private async drive(): Promise<void> {
    this.clearTimer()
    const undelivered = new Set<ScheduleId>()
    const handled = new Set<ScheduleId>()
    const scanNow = Date.now()
    const waiting = this.tasks().filter(task => task.status === 'active'
      && !this.elsewhere(task)
      && task.record.kind !== 'hook'
      && !this.executing.has(task.record.id)
      && Date.parse(task.record.scheduledAt) <= scanNow)
    const due: ScheduleTask[] = []
    for (const task of waiting) {
      try {
        if (await this.admits(task, scanNow)) due.push(task)
      } catch (error: unknown) {
        undelivered.add(task.record.id)
        this.ctx.logger.warn(`schedule: task ${JSON.stringify(task.record.id)} could not pass its occurrence: ${String(error)}`)
      }
    }
    for (const task of due) {
      if (this.stopping) return
      if (handled.has(task.record.id)) continue
      const session = batchSessionOf(task)
      const group = session === undefined ? [task] : due.filter(candidate => batchSessionOf(candidate) === session)
      for (const member of group) handled.add(member.record.id)
      for (const id of await this.deliverDue(group, session !== undefined)) undelivered.add(id)
    }
    if (this.stopping) return
    const next = this.tasks().filter(task => task.status === 'active'
      && task.record.kind !== 'hook'
      && !this.elsewhere(task)
      && !this.executing.has(task.record.id)
      && !this.isChecking(task))
      .reduce<number | undefined>((at, task) => {
        // A failed delivery waits for the next occurrence of its task, and a one-shot task for the next drive request.
        const scheduledAt = undelivered.has(task.record.id) ? dueOccurrence(task, Date.now()).nextScheduledAt : task.record.scheduledAt
        if (scheduledAt === undefined) return at
        const target = Math.max(Date.parse(scheduledAt), this.nextAdmissionAt(task))
        return at === undefined ? target : Math.min(at, target)
      }, undefined)
    if (next !== undefined) {
      this.timer = setTimeout(() => { this.timer = undefined; this.requestDrive() },
        Math.max(0, Math.min(next - Date.now(), MAX_TIMER_DELAY_MS)))
      this.timer.unref()
    }
  }

  /** Whether the check of a task's current occurrence is running. */
  private isChecking(task: ScheduleTask): boolean {
    const check = this.checks.get(task.record.id)
    return check !== undefined && check.outcome === undefined
      && check.command === task.check && check.scheduledAt === task.record.scheduledAt
  }

  /**
   * Apply the rules of a due task before its delivery: let a late occurrence pass, or run its check first.
   * @param task - Due task.
   * @param now - Time of this drive.
   * @returns Whether the occurrence is ready to be delivered now.
   */
  private async admits(task: ScheduleTask, now: number): Promise<boolean> {
    if (missed(task, now, this.limits)) {
      await this.commit(skipped(task, 'missed', now))
      return false
    }
    if (task.check === undefined) return true
    const { id, scheduledAt } = task.record
    const check = this.checks.get(id)
    if (check?.command !== task.check || check.scheduledAt !== scheduledAt) {
      // The timer waits for the end of the minimum interval; a check before it could be out of date at the delivery.
      if (this.nextAdmissionAt(task) <= now) this.startCheck(task, task.check)
      return false
    }
    const { outcome } = check
    if (outcome === undefined) return false
    if (outcome.kind === 'output') return true
    this.checks.delete(id)
    if (outcome.kind === 'nothing') {
      await this.commit(skipped(task, 'nothing', now))
      return false
    }
    const occurrence = dueOccurrence(task, now)
    const next = passed(task, occurrence)
    await this.commit(failed(next, {
      scheduledAt: occurrence.occurrenceAt, cause: outcome.kind === 'failed' ? 'check' : 'delivery', detail: outcome.detail,
    }, now, this.limits) ?? next)
    return false
  }

  /** Run a check beside the transaction, so that it delays no management operation, and drive again when it ends. */
  private startCheck(task: ScheduleTask, command: string): void {
    const { id, scheduledAt } = task.record
    const check: TaskCheck = { command, scheduledAt }
    this.checks.set(id, check)
    const running = this.outcomeOf(task, command, this.stopChecks.signal).then((outcome) => {
      check.outcome = outcome
    }, () => {
      // Only the disposal of this runtime rejects a check, and the next Host start repeats it.
      this.checks.delete(id)
    }).finally(() => {
      this.checking.delete(running)
      this.requestDrive()
    })
    this.checking.add(running)
  }

  /** Run a check where the next delivery of its task will work; only an abort rejects. */
  private async outcomeOf(task: ScheduleTask, command: string, signal: AbortSignal): Promise<NonNullable<TaskCheck['outcome']>> {
    const { target } = task
    let agent: Agent | undefined
    try {
      if (target.kind === 'session') agent = await this.activate(target.sessionId)
      else if (target.kind === 'new_once') agent = await this.reservedAgent(target.sessionId)
    } catch (error: unknown) {
      return { kind: 'unreachable', detail: failureDetail(String(error)) }
    }
    try {
      return await runCheck(this.ctx, command, agent !== undefined || target.kind === 'session' ? { agent: agent as Agent }
        : { cwd: target.create.cwd, permissionPreset: task.defaults?.permissionPreset }, this.limits.check, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      return { kind: 'failed', detail: failureDetail(String(error)) }
    }
  }

  /** Follow delivered messages to the end of the turn that reads them, and record how it ended. */
  private followRuns(session: Session, event: SessionEvent): void {
    if (event.type === 'user/message') {
      const run = this.runs.get(event.data.id)
      if (run !== undefined) run.read = true
      return
    }
    if (event.type !== 'turn/end') return
    const inbox = this.ctx.agents.get(session.id)?.inbox
    for (const [id, run] of this.runs) {
      if (run.sessionId !== session.id) continue
      // A turn can fail before it reads the message that it took; a message still in the inbox waits for a later turn.
      if (!run.read && [...inbox?.nextTurn ?? [], ...inbox?.nextStep ?? []].some(message => message.id === id)) continue
      this.runs.delete(id)
      this.conclude(run, event.data.reason)
    }
  }

  /** Count a failed run of each delivered task, or forget earlier failures after a good one. */
  private conclude(run: DeliveredRun, reason: TurnEndReason): void {
    const error = reason.kind === 'error' ? reason.error : undefined
    // Somebody stopped the turn, or a rule refused it: neither says whether the task works.
    if (error === undefined && reason.kind !== 'completed' && reason.kind !== 'max-tokens') return
    const ids = new Set(run.tasks.map(({ id }) => id))
    if (error === undefined && !this.tasks().some(task => task.failures !== undefined && ids.has(task.record.id))) return
    void this.transact(async () => {
      for (const { id, scheduledAt } of run.tasks) {
        const task = this.tasks().find(candidate => candidate.record.id === id)
        if (task === undefined) continue
        if (error !== undefined) {
          const counted = failed(task, { scheduledAt, cause: 'run', detail: failureDetail(error.message) }, Date.now(), this.limits)
          if (counted !== undefined) await this.commit(counted)
        } else if (task.failures !== undefined) {
          const { failures: _failures, ...good } = task
          await this.commit(good)
        }
      }
    }).catch((failure: unknown) => {
      this.ctx.logger.warn(`schedule: the end of a run was not recorded: ${String(failure)}`)
    })
  }

  /**
   * Deliver one due group in one message and advance each committed member.
   * @param group - One task, or the due recurring tasks of one target Session.
   * @param batch - Whether the message uses the batch framing.
   * @returns Members that remain due after a failure; the timer skips them until the next drive request.
   */
  private async deliverDue(group: readonly ScheduleTask[], batch: boolean): Promise<readonly ScheduleId[]> {
    let admitted = group
    const committed = new Set<ScheduleId>()
    try {
      const candidates: ScheduleTask[] = []
      for (const member of group) {
        if (this.nextAdmissionAt(member) > Date.now() || await this.recoverOutstandingExecution(member)) continue
        candidates.push(member)
      }
      // The check precedes target resolution, so a target made future by clock rollback creates no Session.
      const checkedAt = Date.now()
      admitted = candidates.filter(member => Date.parse(member.record.scheduledAt) <= checkedAt)
      const first = admitted[0]
      if (first === undefined) return []
      const target = await this.resolveTarget(first)
      if (this.stopping) return []
      const now = Date.now()
      // Session restoration can span a wall-clock rollback; future members keep their timer obligation.
      admitted = admitted.filter(member => Date.parse(member.record.scheduledAt) <= now)
      const deliveries = admitted.map(task => ({
        task, occurrence: dueOccurrence(task, now),
        check: task.check === undefined ? undefined : reminderCheck(this.checks.get(task.record.id)),
      }))
      const single = deliveries[0]
      if (single === undefined) return []
      const text = batch
        ? renderRecurringReminderBatchFraming(deliveries.map(({ task, occurrence, check }) => ({
          record: task.record, occurrenceAt: occurrence.occurrenceAt, check,
        })))
        : renderReminderFraming({ ...single.task.record, scheduledAt: single.occurrence.occurrenceAt }, single.check)
      const held = deliveries.filter(({ task }) => task.target.kind !== 'new').map(({ task }) => task.record.id)
      const sent = await this.send(target.agent, text, held,
        deliveries.map(({ task, occurrence }) => ({ task, scheduledAt: occurrence.occurrenceAt })))
      try {
        for (const { task, occurrence } of deliveries) {
          await this.commit(this.advanced(task, occurrence, {
            scheduledAt: occurrence.occurrenceAt, deliveredAt: sent.deliveredAt, messageId: sent.messageId,
            targetSessionId: target.sessionId,
          }))
          committed.add(task.record.id)
          this.checks.delete(task.record.id)
        }
      } finally {
        this.settle(held, committed, sent.execution)
      }
      return []
    } catch (error: unknown) {
      // Successful commits and targets made future by clock rollback keep their timer obligation.
      const pending = admitted.filter(member => !committed.has(member.record.id))
      const failedAt = Date.now()
      const ids = pending.map(member => member.record.id)
      this.ctx.logger.warn(`schedule: reminders ${JSON.stringify(ids)} were not acknowledged: ${String(error)}`)
      const overdue = pending.filter(member => Date.parse(member.record.scheduledAt) <= failedAt)
      // A Host without a Session provider, such as one that is starting, has not tried the delivery.
      if (!this.stopping && this.ctx.get('sessionController') !== undefined) await this.countUndelivered(overdue, failedAt, failureDetail(String(error)))
      return overdue.map(member => member.record.id)
    }
  }

  /** Count an occurrence that reached no conversation; its task keeps it until the next drive request. */
  private async countUndelivered(tasks: readonly ScheduleTask[], now: number, detail: string): Promise<void> {
    for (const { record } of tasks) {
      // Target resolution may have stored a reserved Session since the task was read; the transaction keeps the task itself.
      const task = this.tasks().find(candidate => candidate.record.id === record.id) as ScheduleTask
      const counted = failed(task, { scheduledAt: dueOccurrence(task, now).occurrenceAt, cause: 'delivery', detail }, now, this.limits)
      try {
        if (counted !== undefined) await this.commit(counted)
      } catch (error: unknown) {
        this.ctx.logger.warn(`schedule: a failed delivery of ${JSON.stringify(record.id)} was not recorded: ${String(error)}`)
      }
    }
  }

  /** Earliest wall-clock instant at which this task may admit another delivery. */
  private nextAdmissionAt(task: ScheduleTask): number {
    const receipt = task.lastDelivery
    if (receipt === undefined) return Number.NEGATIVE_INFINITY
    const interval = task.target.kind === 'new' ? this.limits.newSessionIntervalMs : MIN_DELIVERY_INTERVAL_MS
    const occurrence = Date.parse(receipt.scheduledAt)
    // An occurrence whose successor already keeps the interval anchors the floor, so acknowledgment latency neither
    // accumulates across occurrences nor carries a deferral forward.
    const anchor = Date.parse(task.record.scheduledAt) - occurrence >= interval ? occurrence : Date.parse(receipt.deliveredAt)
    return anchor + interval
  }

  /** Whether the Workspace registry lists this Session as archived; without a registry, no Session is archived. */
  private archived(sessionId: SessionIdType): boolean {
    return this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId) ?? false
  }

  /**
   * Reconstruct a still-queued last delivery after a Host restart without storing model completion state.
   * @param task - Task whose last delivered message may still wait in its target inbox.
   * @returns Whether the task holds its slot for that delivery; a woken reminder of a `new` target holds none.
   */
  private async recoverOutstandingExecution(task: ScheduleTask): Promise<boolean> {
    if (this.executing.has(task.record.id)) return true
    const receipt = task.lastDelivery
    // The archived-Session gate blocks the turn that a requeued reminder would wake.
    if (receipt === undefined || this.archived(receipt.targetSessionId)) return false
    let agent: Agent
    try {
      agent = await this.activate(receipt.targetSessionId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: could not restore the last delivery's Session for task "${task.record.id}": ${String(error)}`)
      return false
    }
    const message = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].find(candidate => candidate.id === receipt.messageId)
    if (message === undefined) return false
    const delivered = this.tasks().filter(candidate => candidate.lastDelivery?.messageId === receipt.messageId
      && candidate.lastDelivery.targetSessionId === receipt.targetSessionId)
    const held = delivered.filter(candidate => candidate.target.kind !== 'new').map(candidate => candidate.record.id)
    this.runs.set(receipt.messageId, {
      sessionId: agent.session.id, read: false, tasks: delivered.map(({ record }) => ({ id: record.id, scheduledAt: receipt.scheduledAt })),
    })
    for (const id of held) this.executing.add(id)
    try {
      if (agent.status === 'idle') {
        // A restored inbox does not wake an idle Agent by itself. Requeue the
        // same identity at the next-turn tail so followup opens its driver
        // without creating a second logical delivery or Session.
        agent.inbox.remove(message.id)
        agent.followup(message)
        const execution = held.length > 0 ? agent.whenIdle() : undefined
        const flushed = await this.ctx.sessions.flush(agent.session)
        if (!flushed) throw new Error('Session persistence did not acknowledge the recovered reminder')
        if (execution !== undefined) this.watchExecution(held, execution)
      } else if (held.length > 0) {
        this.watchExecution(held, agent.whenIdle())
      }
      return held.includes(task.record.id)
    } catch (error: unknown) {
      for (const id of held) this.executing.delete(id)
      throw error
    }
  }

  /**
   * Enqueue one reminder and wait for Session persistence to acknowledge it.
   * The held tasks hold their slots from the enqueue; a failure releases them. The message carries the time zone kept
   * with its tasks when they agree on one.
   */
  private async send(
    agent: Agent, text: string, held: readonly ScheduleId[],
    tasks: readonly { readonly task: ScheduleTask; readonly scheduledAt: string }[],
  ): Promise<SentReminder> {
    const [clientTimeZone, ...others] = new Set(tasks.map(({ task }) => task.defaults?.timeZone))
    const message = createUserMessage({
      content: [{ type: 'text', text: await this.ctx.waterfall('schedule/text', text, () => Promise.resolve(text)) }],
      source: { kind: 'schedule', ...clientTimeZone === undefined || others.length > 0 ? {} : { clientTimeZone } },
    })
    for (const id of held) this.executing.add(id)
    this.runs.set(message.id, {
      sessionId: agent.session.id, read: false, tasks: tasks.map(({ task, scheduledAt }) => ({ id: task.record.id, scheduledAt })),
    })
    try {
      agent.followup(message)
      // Capture the activity immediately after wakeup. Waiting for durable flush
      // can miss the whole lifecycle of a fast target Agent.
      const execution = held.length > 0 ? agent.whenIdle() : undefined
      const flushed = await this.ctx.sessions.flush(agent.session)
      if (!flushed) throw new Error('Session persistence did not acknowledge the reminder')
      return { messageId: message.id, deliveredAt: new Date(Date.now()).toISOString(), execution }
    } catch (error: unknown) {
      this.runs.delete(message.id)
      for (const id of held) this.executing.delete(id)
      throw error
    }
  }

  /** Release each uncommitted held slot now and each committed one at the target Agent's whole-agent idle boundary. */
  private settle(held: readonly ScheduleId[], committed: ReadonlySet<ScheduleId>, execution: Promise<void> | undefined): void {
    for (const id of held) {
      if (!committed.has(id)) this.executing.delete(id)
    }
    const watched = held.filter(id => committed.has(id))
    if (watched.length > 0 && execution !== undefined) this.watchExecution(watched, execution)
  }

  /** Release admitted executions at the target Agent's whole-agent idle boundary, then recompute the timer. */
  private watchExecution(ids: readonly ScheduleId[], execution: Promise<void>): void {
    const finish = (): void => {
      for (const id of ids) this.executing.delete(id)
      if (this.stopping) return
      this.changed()
      this.requestDrive()
    }
    void execution.then(finish, finish)
  }

  /** Apply one receipt to the target, involved Sessions, and history while keeping the scheduled occurrence. */
  private delivered(task: ScheduleTask, receipt: ScheduleDeliveryReceipt): ScheduleTask {
    return {
      ...task,
      target: task.target.kind === 'new_once' ? { kind: 'session', sessionId: receipt.targetSessionId } : task.target,
      // Each delivery of a `new` target creates a Session; recording them all would grow the task without bound.
      involvedSessionIds: task.target.kind === 'new'
        ? task.involvedSessionIds
        : [...new Set([...task.involvedSessionIds, receipt.targetSessionId])],
      updatedAt: new Date(Math.max(
        Date.parse(receipt.deliveredAt),
        task.updatedAt === undefined ? Date.parse(receipt.deliveredAt) : Date.parse(task.updatedAt) + 1,
      )).toISOString(),
      pendingDelivery: undefined,
      ...appendDelivery(task, receipt, this.limits.retention),
    }
  }

  /** Apply one timed receipt and advance the rule that owns dispatch to its next target. */
  private advanced(task: ScheduleTask, occurrence: RecurringOccurrence, receipt: ScheduleDeliveryReceipt): ScheduleTask {
    return passed(this.delivered(task, receipt), occurrence)
  }

  /**
   * Resolve the delivery target and its live Agent.
   * A `new` target reserves its Session identity in the task before creation, so a failed delivery retries the same
   * Session instead of creating another. A stored reserved identity is resolved first and created only when no Session
   * has it, because the Session controller creates a Session with a different id when the named Session has already
   * started a turn. A created Session joins the Workspace registered at `create.cwd` and takes the task title; a `new`
   * target's title adds its launch time in the task's time zone. Neither step blocks delivery.
   */
  private async resolveTarget(task: ScheduleTask): Promise<DeliveryTarget> {
    const { target } = task
    const reserved = target.kind === 'new' ? task.pendingDelivery?.targetSessionId : target.sessionId
    // An archived Session cannot run the reminder, including a retry in an already-created reserved Session.
    if (reserved !== undefined && this.archived(reserved)) {
      throw new RemoteError('schedule/target-archived', `Session ${reserved} is archived`, { sessionId: reserved })
    }
    if (target.kind === 'session') {
      return { sessionId: target.sessionId, agent: await this.activate(target.sessionId) }
    }
    let sessionId: SessionIdType
    let agent: Agent | undefined
    if (target.kind === 'new_once') {
      sessionId = target.sessionId
      agent = await this.reservedAgent(sessionId)
    } else if (task.pendingDelivery === undefined) {
      sessionId = SessionId(`session-${randomUUID()}`)
      await this.commit({ ...task, pendingDelivery: { targetSessionId: sessionId } })
    } else {
      sessionId = task.pendingDelivery.targetSessionId
      agent = await this.reservedAgent(sessionId)
    }
    agent ??= await this.createAgent(sessionId, target.create, task.defaults)
    await this.joinWorkspace(sessionId, target.create.cwd)
    this.nameSession(agent, task)
    return { sessionId, agent }
  }

  /** Resolve the live Agent of a reserved Session; `undefined` means that no Session has its id yet. */
  private async reservedAgent(sessionId: SessionIdType): Promise<Agent | undefined> {
    try {
      return await this.activate(sessionId)
    } catch (error: unknown) {
      if (error instanceof SessionPersistenceNotFoundError
        || (error instanceof RemoteError && error.code === 'session/not-found')) return undefined
      throw error
    }
  }

  /** Resolve through the embedding's activation owner, with the injected Web controller as fallback. */
  private activate(sessionId: SessionIdType): Promise<Agent> {
    return this.ctx.waterfall('schedule/resolve-agent', sessionId, () => this.resolveAgent(sessionId))
  }

  /**
   * Create a reserved Session with the target's working directory and Agent preset, then resolve its live Agent.
   * A permission preset kept with the task replaces the default of this Host; one that this Host does not have is
   * logged and does not stop delivery.
   */
  private async createAgent(
    sessionId: SessionIdType, create: ScheduleSessionCreateSpec, defaults: ScheduleDefaults | undefined,
  ): Promise<Agent> {
    const controller = this.ctx.get('sessionController')
    if (controller === undefined) throw new Error('schedule: no Session creation provider')
    await controller.create({
      sessionId,
      ...(create.cwd === undefined ? {} : { cwd: create.cwd }),
      ...(create.agentPreset === undefined ? {} : { agentPreset: create.agentPreset }),
    })
    const agent = await this.activate(sessionId)
    const permissions = this.ctx.get('permissionPresets')
    if (permissions === undefined || defaults?.permissionPreset === undefined) return agent
    try {
      permissions.set(agent.session, defaults.permissionPreset)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: Session ${sessionId} keeps the default permissions of this Host: ${String(error)}`)
    }
    return agent
  }

  /** Attach a created Session to the Workspace registered at its directory; a failure is logged and does not stop delivery. */
  private async joinWorkspace(sessionId: SessionIdType, cwd: string | undefined): Promise<void> {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined || cwd === undefined) return
    try {
      await (await registry.resolveByPath(cwd))?.attachSession(sessionId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: Session ${sessionId} did not join the Workspace at ${cwd}: ${String(error)}`)
    }
  }

  /** Name a created Session that has no title yet; a failure is logged and does not stop delivery. */
  private nameSession(agent: Agent, task: ScheduleTask): void {
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined || titles.get(agent.session) !== undefined) return
    const { title } = task.record
    try {
      titles.rename(agent.session, task.target.kind === 'new' ? `${title} · ${formatScheduleLocalTime(task.record, new Date().toISOString()).slice(0, 16).replace('T', ' ')}` : title)
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: Session ${agent.id} was not named: ${String(error)}`)
    }
  }
}
