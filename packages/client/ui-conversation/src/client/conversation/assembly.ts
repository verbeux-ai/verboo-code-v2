/** Per-Session target-neutral Conversation assembly. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {
  ISessions, SessionBinding, SessionEventSource, SessionEventWindow,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types'
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values'
import {
  createSnapshotStore, type ObservableSnapshot, type SnapshotStore,
} from '@deepseek-ai/dsh-client-store'
import type {
  ConversationPublication, ConversationViewSnapshotMap,
  ConversationViewSnapshotStore,
} from '../contract/conversation.ts'
import type { ConversationSnapshot } from '../contract/snapshot.ts'
import type {
  ConversationPromptSnapshot, RequestPromptInspection, SystemPromptNode,
} from '../contract/request-inspection.ts'
import { inspectRequestPrompt } from '../contract/request-inspection.ts'
import { inspectSystemPrompt, type SystemPromptState } from '../contract/system-prompt.ts'
import { ConversationNodeAssembler } from './assembler.ts'
import { ConversationEventRegistry } from './event-registry.ts'
import { HistoricalImageCache } from './historical-images.ts'
import { ConversationViewRegistry } from './view-registry.ts'
import { ConversationGroupRegistry } from './group-registry.ts'
import { ConversationInteractionRegistry } from './interaction-registry.ts'
import { UserTextRegistry } from './user-text-registry.ts'

const STREAM_PUBLICATION_FRAMES = 4

/** Fixed categories of an ordinary message submission, excluding message content. */
export type ProductMessageInteraction = 'message_enter' | 'message_button' | 'message_queue_enter' | 'message_queue_button' | 'message_steer_enter' | 'message_steer_button'
/** Locally observed model selection; product consumers decide which catalog IDs to retain. */
export type ProductMessageModel = { readonly provider: string; readonly name: string; readonly effort?: string }
/** Explicit Conversation controls observed without Session data. */
export type ProductControlInteraction = 'stop_button' | 'queue_steer_button'
/** Bounded action categories, without paths, commands, task contents, or account data. */
export type ProductAction = 'terminal_open' | 'files_open' | 'document_open'
  | 'attachment_image' | 'attachment_file' | 'attachment_folder' | 'attachment_upload_image' | 'attachment_upload_file'
  | 'attachment_retry_image' | 'attachment_retry_file'
  | 'schedule_create' | 'schedule_edit' | 'schedule_pause' | 'schedule_resume' | 'schedule_delete' | 'schedule_run'
  | 'schedule_after' | 'schedule_at' | 'schedule_every' | 'schedule_daily' | 'schedule_weekly' | 'schedule_cron' | 'schedule_rrule' | 'schedule_hook'
  | 'conversation_new' | 'conversation_open' | 'conversation_search' | 'command_submit' | 'integration_connect' | 'mcp_connect' | 'mcp_configure' | 'mcp_probe'

/** Observable faces published for one Session's Conversation assembly. */
export interface ConversationBinding {
  readonly snapshot: ObservableSnapshot<ConversationSnapshot>
  /**
   * Identity-stable source of the latest turn number, undefined unless its start is loaded and it remains open.
   * Turn changes publish synchronously, including without an active View.
   */
  readonly openTurn: ObservableSnapshot<number | undefined>
  /**
   * Add one selected target to the Session's monotonic active set.
   * @param target - registered or subsequently registered Conversation target.
   */
  activate(target: string): void
  /**
   * Resolve one target-owned snapshot source.
   * The first subscriber activates the target unless shell selection already
   * activated it; activation lasts for the remaining Session lifetime.
   * @param target - registered Conversation target.
   * @returns identity-stable source following the target.
   */
  target<Target extends Extract<keyof ConversationViewSnapshotMap, string>>(
    target: Target,
  ): ObservableSnapshot<ConversationViewSnapshotMap[Target] | undefined>
}

class BoundConversation implements ConversationBinding {
  readonly snapshot: SnapshotStore<ConversationSnapshot>
  readonly openTurn: SnapshotStore<number | undefined>
  private readonly viewStore: ConversationViewSnapshotStore
  private readonly targetSources = new Map<string, ObservableSnapshot<unknown>>()
  private revision = -1
  private frame: number | undefined
  private disposeFeed: () => void = () => {}

  constructor(
    feed: SessionEventSource,
    private readonly assembler: ConversationNodeAssembler,
  ) {
    this.viewStore = assembler
    this.snapshot = createSnapshotStore(this.currentSnapshot())
    this.openTurn = createSnapshotStore(assembler.openTurn())
    this.replace(feed.getSnapshot())
    this.disposeFeed = feed.subscribe(() => {
      this.accept(feed.getSnapshot())
    })
  }

  target<Target extends Extract<keyof ConversationViewSnapshotMap, string>>(
    target: Target,
  ): ObservableSnapshot<ConversationViewSnapshotMap[Target] | undefined> {
    let source = this.targetSources.get(target)
    if (source === undefined) {
      const views = this.viewStore as { get(key: string): unknown }
      source = {
        getSnapshot: () => views.get(target),
        subscribe: (listener) => {
          const unsubscribe = this.snapshot.subscribe(listener)
          this.activate(target)
          return unsubscribe
        },
      }
      this.targetSources.set(target, source)
    }
    return source as ObservableSnapshot<ConversationViewSnapshotMap[Target] | undefined>
  }

  activate(target: string): void {
    if (this.assembler.activateTarget(target)) this.snapshot.set(this.currentSnapshot())
    this.openTurn.set(this.assembler.openTurn())
  }

  rebuild(): void { this.publish(this.assembler.rebuildRegistry()) }

  dispose(): void {
    this.cancelFrame()
    this.disposeFeed()
  }

  private replace(window: SessionEventWindow): void {
    this.revision = window.revision
    this.publish(this.assembler.replaceWindow(window.entries, window.hasMore))
  }

  private accept(window: SessionEventWindow): void {
    if (window.revision === this.revision) return
    if (window.revision !== this.revision + 1 || window.change.kind === 'replace') {
      this.replace(window)
      return
    }
    this.revision = window.revision
    switch (window.change.kind) {
      case 'prepend':
        this.publish(this.assembler.prepend(window.change.entries, window.hasMore))
        return
      case 'append': {
        let publication: ConversationPublication = 'none'
        for (const event of window.change.entries) {
          const next = this.assembler.append(event)
          if (next === 'immediate' || publication === 'none') publication = next
        }
        this.publish(publication)
        return
      }
      case 'settle-assistant':
        this.publish(this.assembler.settleAssistant(
          window.change.attemptId,
          window.change.entry,
        ))
        return
    }
  }

  private publish(publication: ConversationPublication): void {
    if (publication === 'none') return
    if (publication === 'animation-frame' && typeof requestAnimationFrame === 'function') {
      if (this.frame !== undefined) return
      this.scheduleFramePublication(STREAM_PUBLICATION_FRAMES)
      return
    }
    this.cancelFrame()
    this.flush()
  }

  private scheduleFramePublication(framesRemaining: number): void {
    this.frame = requestAnimationFrame(() => {
      if (framesRemaining > 1) {
        this.scheduleFramePublication(framesRemaining - 1)
        return
      }
      this.frame = undefined
      this.flush()
    })
  }

  private cancelFrame(): void {
    if (this.frame !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.frame)
    }
    this.frame = undefined
  }

  private flush(): void {
    if (this.assembler.flush()) this.snapshot.set(this.currentSnapshot())
    this.openTurn.set(this.assembler.openTurn())
  }

  private currentSnapshot(): ConversationSnapshot {
    return {
      views: this.viewStore,
      activeTargets: this.assembler.activityTargets(),
    }
  }
}

interface BindingRecord {
  readonly source: SessionBinding
  readonly binding: BoundConversation
  disposeScope: () => void
}

/** Root service owning Conversation registries and per-Session bindings. */
export class UiConversation extends Service {
  /** Registry of event matchers and target snapshot builders. */
  readonly events: ConversationEventRegistry
  /** Registry of target View definitions. */
  readonly views: ConversationViewRegistry
  /** Business grouping rules over already materialized target Nodes. */
  readonly groups: ConversationGroupRegistry
  /** Pure text rules and parser snapshots, independent of durable Session assembly. */
  readonly userText: UserTextRegistry
  /** Plugin-owned handlers for selection and context-menu gestures. */
  readonly interactions: ConversationInteractionRegistry
  private readonly bindings = new WeakMapWithValues<SessionBinding, BindingRecord>()
  private readonly images: HistoricalImageCache
  private controlObserver: { token: symbol; notify: (control: ProductControlInteraction) => void } | undefined
  private messageObserver: {
    token: symbol
    begin: (feature: ProductMessageInteraction, model: ProductMessageModel | undefined, sessionId: SessionId) => (() => void) | undefined
  } | undefined
  private actionObserver: { token: symbol; begin: (action: ProductAction) => ((outcome: 'completed' | 'failed' | 'cancelled') => void) | undefined } | undefined

  /**
   * Register an optional bounded interaction observer.
   * @param begin - capture authorization when an action starts.
   * @returns cleanup for this registration.
   */
  observeProductActions(begin: (action: ProductAction) => ((outcome: 'completed' | 'failed' | 'cancelled') => void) | undefined): () => void {
    const token = Symbol('product-action-observer')
    this.actionObserver = { token, begin }
    return () => { if (this.actionObserver?.token === token) this.actionObserver = undefined }
  }

  /**
   * Capture an action before it runs without exposing its arguments or identity.
   * @param action - fixed action category.
   * @returns a contained, at-most-once outcome callback.
   */
  beginProductAction(action: ProductAction): (outcome: 'completed' | 'failed' | 'cancelled') => void {
    let finish: ReturnType<NonNullable<typeof this.actionObserver>['begin']>
    try { finish = this.actionObserver?.begin(action) } catch (_error) { /* Optional observation cannot block the action. */ }
    let settled = false
    return (outcome) => {
      if (settled) return
      settled = true
      try { finish?.(outcome) } catch (_error) { /* Optional observation cannot block the action. */ }
    }
  }

  /**
   * Capture permission when a message attempt starts, before command adjudication.
   * @param begin - observer receiving the fixed interaction and local Session handle to resolve model selection.
   * @returns cleanup for this registration.
   */
  observeMessageSubmissions(
    begin: (feature: ProductMessageInteraction, model: ProductMessageModel | undefined, sessionId: SessionId) => (() => void) | undefined,
  ): () => void {
    const token = Symbol('message-observer')
    this.messageObserver = { token, begin }
    return () => { if (this.messageObserver?.token === token) this.messageObserver = undefined }
  }

  /**
   * Capture one local message attempt without passing message content.
   * @param sessionId - Session used locally to exclude subagents.
   * @param source - user input gesture.
   * @param mode - intended delivery while running.
   * @param running - whether a turn is already running.
   * @param model - selected model at the original gesture, when known.
   * @returns an optional callback for an ordinary message after adjudication.
   */
  beginMessageSubmission(sessionId: SessionId, source: 'click' | 'enter', mode: 'queue' | 'steer', running: boolean, model?: ProductMessageModel): (() => void) | undefined {
    try {
      if (this.sessions.subagentAddress(sessionId) !== undefined) return undefined
      const feature: ProductMessageInteraction = !running
        ? source === 'enter' ? 'message_enter' : 'message_button'
        : mode === 'queue'
          ? source === 'enter' ? 'message_queue_enter' : 'message_queue_button'
          : source === 'enter' ? 'message_steer_enter' : 'message_steer_button'
      return this.messageObserver?.begin(feature, model, sessionId)
    } catch (_error) { return undefined }
  }

  /**
   * Observe explicit Conversation button clicks without receiving Session data.
   * @param notify - optional product observer receiving a fixed control category.
   * @returns cleanup for this observer registration.
   */
  observeControlClicks(notify: (control: ProductControlInteraction) => void): () => void {
    const token = Symbol('control-click-observer')
    this.controlObserver = { token, notify }
    return () => { if (this.controlObserver?.token === token) this.controlObserver = undefined }
  }

  /**
   * Observe a button click only for a root Session.
   * @param sessionId - local Session used to exclude subagents; never sent to the observer.
   * @param control - fixed control category.
   */
  reportControlClick(sessionId: SessionId, control: ProductControlInteraction): void {
    try {
      if (this.sessions.subagentAddress(sessionId) === undefined) this.controlObserver?.notify(control)
    } catch (_error) { /* Optional measurement cannot prevent stopping. */ }
  }

  /**
   * @param ctx - owning Client context.
   * @param sessions - Session Controller object layer.
   */
  constructor(ctx: Context, private readonly sessions: ISessions) {
    super(ctx, 'uiConversation')
    this.events = new ConversationEventRegistry(ctx)
    this.views = new ConversationViewRegistry(ctx)
    this.groups = new ConversationGroupRegistry(ctx, this.views)
    this.userText = new UserTextRegistry(ctx)
    this.interactions = new ConversationInteractionRegistry(ctx)
    this.images = new HistoricalImageCache(ctx, sessions)
    const rebuild = (): void => {
      for (const record of this.bindings.values) record.binding.rebuild()
    }
    let rebuildQueued = false
    const scheduleRebuild = (): void => {
      if (rebuildQueued) return
      rebuildQueued = true
      queueMicrotask(() => {
        rebuildQueued = false
        rebuild()
      })
    }
    ctx.effect(() => {
      const disposeEvents = this.events.subscribe(scheduleRebuild)
      const disposeViews = this.views.subscribe(scheduleRebuild)
      const disposeGroups = this.groups.subscribe(scheduleRebuild)
      return () => {
        disposeGroups()
        disposeViews()
        disposeEvents()
        for (const record of [...this.bindings.values]) this.drop(record, true)
      }
    }, 'ui-conversation assembly')
  }

  /**
   * Resolve the Conversation binding for one Controller binding or Session id.
   * @param source - Session binding or identity.
   * @returns stable Conversation binding.
   * @throws if the Session is unknown or its binding is no longer current.
   */
  binding(source: SessionBinding | SessionId): ConversationBinding {
    const sessionId = typeof source === 'string' ? source : source.sessionId
    const owner = typeof source === 'string' ? this.sessions.binding(source) : source
    if (owner === undefined) throw new Error(`uiConversation.binding: unknown session "${sessionId}"`)
    if (this.sessions.binding(sessionId) !== owner) {
      throw new Error(`uiConversation.binding: inactive session "${sessionId}"`)
    }
    const current = this.bindings.get(owner)
    if (current !== undefined) return current.binding
    const binding = new BoundConversation(
      owner.eventSource,
      new ConversationNodeAssembler(this.events, this.views, this.groups),
    )
    const record: BindingRecord = { source: owner, binding, disposeScope: () => {} }
    this.bindings.set(owner, record)
    const disposeScope = owner.ctx.effect(
      () => () => { this.drop(record, false) },
      'ui-conversation binding',
    )
    record.disposeScope = () => { void disposeScope() }
    return binding
  }

  /**
   * Resolve one Gateway-authorized durable image URL, cached per Session so
   * every Conversation target shares one read and one browser URL.
   * @param sessionId - Session binding that owns the cached URL lifetime.
   * @param attachment - Durable image reference from a session event.
   * @returns browser URL valid until the Session binding is released.
   */
  imageUrl(sessionId: SessionId, attachment: ImageAttachmentRef): Promise<string> {
    return this.images.resolve(sessionId, attachment)
  }

  /**
   * Read a cached durable image URL synchronously when one is available.
   * @param sessionId - Session binding that owns the cached URL lifetime.
   * @param attachment - Durable image reference from a session event.
   * @returns current preview or canonical URL, if cached.
   */
  peekImageUrl(sessionId: SessionId, attachment: ImageAttachmentRef): string | undefined {
    return this.images.peek(sessionId, attachment)
  }

  /**
   * Adopt an already-displayable URL for one durable reference (see
   * HistoricalImageCache.seed): the transcript node then renders it without a
   * byte round-trip.
   * @param sessionId - Session binding that owns the cached URL lifetime.
   * @param attachment - Durable image reference the URL displays.
   * @param url - browser URL to adopt.
   * @returns whether the cache took URL ownership.
   */
  seedImageUrl(sessionId: SessionId, attachment: ImageAttachmentRef, url: string): boolean {
    return this.images.seed(sessionId, attachment, url)
  }

  /**
   * Interpret a system message or surface replacement for target-owned prompt Definitions.
   * @param previous - System facts at the preceding relevant loaded event.
   * @param event - Durable system message or positional replacement.
   * @returns Immutable prompt interpretation at this event.
   */
  inspectSystemPrompt(previous: SystemPromptState | undefined, event: SessionEvent): SystemPromptState {
    return inspectSystemPrompt(previous, event)
  }

  /**
   * Canonicalize one `request/header` event against the previous prompt state
   * and the `system/message` node in force.
   *
   * A pure interpretation shared by the Chat and Trajectory Definitions, exposed
   * as a service method because cross-plugin value imports are forbidden in
   * client bundles.
   * @param previous - prompt recorded by the preceding loaded header, if any.
   * @param event - the `request/header` session event to interpret.
   * @param system - effective prompt after loaded surface replacements, if any.
   * @returns the canonical prompt snapshot and any model-visible change.
   */
  inspectRequestPrompt(
    previous: ConversationPromptSnapshot | undefined,
    event: SessionEvent<'request/header'>,
    system: SystemPromptNode | undefined,
  ): RequestPromptInspection {
    return inspectRequestPrompt(previous, event, system)
  }

  private drop(record: BindingRecord, releaseScope: boolean): void {
    if (this.bindings.get(record.source) !== record) return
    this.bindings.delete(record.source)
    record.binding.dispose()
    if (releaseScope) record.disposeScope()
  }
}
