/** Account-scoped trial presentation and durable, non-financial purchase recovery. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  PlanId,
  TrialId,
  TrialOfferId,
  TrialAttemptId,
  Result,
  TrialNotice,
  TrialStatus,
  TrialOffer,
  TrialPayment,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ProductSnapshot } from './model.ts'

/** Fixed reasons for opening the desktop trial modal. */
export type TrialModalReason = 'tokens_exhausted' | 'trial_ended' | 'balance_refused' | 'manual'

/** Window-owned presentation; a pending handoff never grants commercial access. */
export interface TrialSnapshot {
  notices: TrialNotice[]
  allNotices?: TrialNotice[]
  paidGroupIds?: PlanId[]
  inferenceBlocks?: TrialStatus['inferenceBlocks']
  freeTokenBalance?: TrialStatus['freeTokenBalance']
  revisitedSession?: string | undefined
  balancePaused?: boolean
  openToPlans?: boolean
  modalReason?: TrialModalReason
  open: boolean
  loading: boolean
  stale: boolean
  offer: TrialOffer | null
  quoting: boolean
  paying: boolean
  error: 'quote' | 'payment' | 'unconfirmed' | 'navigation' | null
  payment: TrialPayment | null
}
/** Account-bound commerce adapter; external navigation remains a separate, non-financial step. */
export interface TrialApi {
  status(this: void, signal: AbortSignal): Promise<Result<TrialStatus>>
  offer(
    this: void,
    trial: TrialId,
    plan: PlanId,
    method?: 'card' | 'pix',
  ): Promise<Result<TrialOffer>>
  confirm(
    this: void,
    offer: TrialOfferId,
    method: 'card' | 'pix',
    requestId: TrialAttemptId,
  ): Promise<Result<TrialPayment>>
  payment(this: void, attempt: TrialAttemptId): Promise<Result<{ status: string }>>
  resume(
    this: void,
    attempt: TrialAttemptId,
    trial?: TrialId,
  ): Promise<Result<TrialPayment>>
  open(this: void, url: string): Promise<void>
  refreshPlans(this: void): void
}
const empty = (): TrialSnapshot => ({
  notices: [],
  open: false,
  loading: false,
  stale: false,
  offer: null,
  quoting: false,
  paying: false,
  error: null,
  payment: null,
})
type Recovery = {
  requestId: TrialAttemptId
  planId: PlanId
  attemptId: TrialAttemptId | null
  setup?: boolean
}

/** One presenter per app window; closing a modal never persists a dismissal across launches. */
export class TrialModel {
  /** Observable presentation consumed through the framework trial hook. */
  readonly state = createSnapshotStore<TrialSnapshot>(empty())
  private owner: string | null = null
  private selectedGroup: PlanId | null = null
  private selectedSlug: string | null = null
  private latest: TrialStatus | null = null
  private accountRevision: string | null = null
  private focusedSession: SessionId | null = null
  private generation = 0
  private quoteGeneration = 0
  private readonly shown = new Set<string>()
  private readonly shownBalanceRoutes = new Set<string>()
  private modalReported = false
  private modalCta: { id: string; clicked: boolean } | undefined
  private pending: Promise<void> | undefined
  private abort: AbortController | undefined
  private receiptRefresh: ReturnType<typeof setTimeout> | undefined
  private recovery: Recovery | null = null
  constructor(
    private readonly api: TrialApi,
    private readonly account: ObservableSnapshot<ProductSnapshot>,
    private readonly storage?: Pick<
      Storage,
      'getItem' | 'setItem' | 'removeItem'
    >,
  ) {}
  private patch(value: Partial<TrialSnapshot>): void {
    const current = this.state.getSnapshot()
    if (!current.open && value.open) {
      this.modalReported = false
      this.modalCta = undefined
    }
    this.state.set({ ...current, ...value })
  }
  private key(owner: string): string {
    return 'verboo-trial-purchase:' + owner
  }
  private save(): boolean {
    const owner = this.owner
    if (!this.storage || owner === null) return false
    try {
      if (this.recovery)
        this.storage.setItem(this.key(owner), JSON.stringify(this.recovery))
      else this.storage.removeItem(this.key(owner))
      return true
    } catch {
      return false
    }
  }
  /** Fence every outstanding read and quote when the authenticated profile changes. */
  adopt(): void {
    const account = this.account.getSnapshot()
    const owner =
      account.view?.status === 'credential-stored'
        ? (account.profile?.id ?? null)
        : null
    const revision = account.view?.credentialRevision ?? null
    if (owner === this.owner && revision === this.accountRevision) {
      if (owner !== null) this.syncEntitlements()
      return
    }
    const ownerChanged = owner !== this.owner
    const wasOpen = !ownerChanged && this.state.getSnapshot().open
    this.accountRevision = revision
    clearTimeout(this.receiptRefresh)
    this.receiptRefresh = undefined
    this.abort?.abort()
    this.generation++
    this.quoteGeneration++
    this.owner = owner
    this.pending = undefined
    this.recovery = null
    this.latest = null
    this.selectedGroup = null
    this.selectedSlug = null
    this.shownBalanceRoutes.clear()
    if (ownerChanged) {
      this.shown.clear()
      this.modalReported = false
      this.modalCta = undefined
    }
    const modalReason = wasOpen ? this.state.getSnapshot().modalReason : undefined
    this.state.set({ ...empty(), open: wasOpen, ...(modalReason === undefined ? {} : { modalReason }) })
    if (!owner) return
    this.syncEntitlements()
    try {
      const saved: unknown = JSON.parse(
        this.storage?.getItem(this.key(owner)) ?? 'null',
      )
      if (
        saved &&
        typeof saved === 'object' &&
        'requestId' in saved &&
        typeof saved.requestId === 'string' &&
        /^[0-9a-f-]{36}$/i.test(saved.requestId) &&
        'planId' in saved &&
        typeof saved.planId === 'string' &&
        'attemptId' in saved &&
        (saved.attemptId === null || typeof saved.attemptId === 'string')
      )
        this.recovery = saved as Recovery
      if (this.recovery?.setup)
        this.patch({
          payment: { status: 'setup_required', attemptId: null, url: null },
        })
      else if (this.recovery?.attemptId)
        this.patch({
          payment: {
            status: 'pending',
            attemptId: this.recovery.attemptId,
            url: null,
          },
        })
      else if (this.recovery) this.patch({ error: 'unconfirmed' })
    } catch {
      /* Storage is optional for reading; never invent a successful payment. */
    }
  }
  /** One visible-window read at a time; stale data is retained and cannot authorize payment. */
  refresh(): Promise<void> {
    this.adopt()
    if (!this.owner) return Promise.resolve()
    if (this.pending) return this.pending
    const generation = this.generation
    const abort = new AbortController()
    this.abort = abort
    const owned = () => generation === this.generation && !abort.signal.aborted
    this.patch({ loading: true })
    this.pending = (async () => {
      try {
        const result = await this.api.status(abort.signal)
        if (!owned()) return
        if (!result.ok) {
          this.patch({ stale: true })
          return
        }
        this.latest = result.data
        this.syncEntitlements(true)
        if (
          this.recovery &&
          !this.state.getSnapshot().paying &&
          this.state.getSnapshot().payment?.status !== 'setup_required'
        ) {
          const attemptId = this.recovery.attemptId ?? this.recovery.requestId
          const result = await this.api.payment(attemptId)
          if (!owned()) return
          if (
            result.ok &&
            ['pending', 'requires_action'].includes(result.data.status)
          ) {
            this.recovery.attemptId = attemptId
            this.save()
            this.patch({
              payment: this.state.getSnapshot().payment ?? {
                status: 'pending',
                attemptId,
                url: null,
              },
            })
          }
          if (
            result.ok &&
            ['failed', 'expired', 'abandoned', 'canceled'].includes(
              result.data.status,
            )
          ) {
            this.recovery = null
            this.save()
            this.patch({ offer: null, payment: null, error: 'payment' })
          }
          if (result.ok && result.data.status === 'succeeded') {
            this.recovery = null
            this.save()
            this.patch({
              open: false,
              offer: null,
              payment: { status: 'completed', attemptId: null, url: null },
              error: null,
            })
            this.api.refreshPlans()
          }
        }
        const current = this.state.getSnapshot()
        if (
          current.offer &&
          Date.parse(current.offer.expiresAt) <= Date.now() &&
          !current.paying &&
          current.payment === null
        )
          this.patch({ offer: null, error: 'quote' })
        if (
          this.recovery &&
          current.payment?.status === 'setup_required' &&
          current.notices[0]
        ) {
          const quote = await this.api.offer(
            current.notices[0].id,
            this.recovery.planId,
            'card',
          )
          if (!owned()) return
          if (quote.ok && quote.data.card !== null) {
            this.recovery = null
            this.save()
            this.patch({ offer: quote.data, payment: null, error: null })
          }
        }
      } catch {
        if (generation === this.generation && !abort.signal.aborted)
          this.patch({ stale: true })
      } finally {
        if (generation === this.generation) {
          this.pending = undefined
          this.patch({ loading: false })
        }
      }
    })()
    return this.pending
  }
  /** Refresh after a live refusal, including when an older status read is already running. */
  refreshAfterRefusal(): void {
    if (this.pending) void this.pending.then(() => this.refresh())
    else void this.refresh()
  }
  /** Check again when the stream finished before its usage receipt was applied. */
  refreshAfterAnswer(): void {
    const balance = this.state.getSnapshot().freeTokenBalance
    if (balance === undefined || balance.exhausted) return
    const generation = this.generation
    void this.refresh().then(() => {
      if (generation !== this.generation) return
      const current = this.state.getSnapshot().freeTokenBalance
      if (current?.subscriptionId !== balance.subscriptionId || current?.tokensRemaining !== balance.tokensRemaining) return
      clearTimeout(this.receiptRefresh)
      this.receiptRefresh = setTimeout(() => {
        this.receiptRefresh = undefined
        if (document.visibilityState === 'visible' && navigator.onLine) void this.refresh()
      }, 1_500)
    })
  }
  private progressKey(grant = this.state.getSnapshot().freeTokenBalance?.subscriptionId): string | undefined {
    return grant === undefined || this.owner === null ? undefined : `verboo:trial-progress:${this.owner}:${grant}`
  }
  private revisitedSession(grant?: TrialId): string | undefined {
    const key = this.progressKey(grant)
    if (key === undefined || this.focusedSession === null) return undefined
    try {
      return this.storage?.getItem(key) === this.focusedSession ? this.focusedSession : undefined
    } catch {
      return undefined
    }
  }
  /**
   * Show the plans suggestion when returning to a previously answered trial session.
   * @param session - The focused session, or null when the composer has no session.
   */
  focusSession(session: SessionId | null): void {
    if (session === this.focusedSession) return
    this.focusedSession = session
    this.patch({ revisitedSession: this.revisitedSession() })
  }
  /** Hide the return suggestion while the latest turn has no finished response. */
  startTrialTurn(): void {
    if (this.state.getSnapshot().revisitedSession !== undefined) this.patch({ revisitedSession: undefined })
    const key = this.progressKey()
    if (key === undefined || this.focusedSession === null) return
    try {
      if (this.storage?.getItem(key) === this.focusedSession) this.storage.removeItem(key)
    } catch { /* The return suggestion is optional. */ }
  }
  /**
   * Remember a visible, completed answer under the current account and grant.
   * @param session - The session that displayed the completed answer.
   */
  recordTrialAnswer(session: SessionId): void {
    const { freeTokenBalance } = this.state.getSnapshot()
    if (freeTokenBalance === undefined || freeTokenBalance.exhausted || freeTokenBalance.groupId !== this.selectedGroup) return
    const key = this.progressKey(freeTokenBalance.subscriptionId)
    if (key === undefined) return
    try { this.storage?.setItem(key, session) } catch { /* The return suggestion is optional. */ }
  }
  private syncEntitlements(freshTrialStatus = false): void {
    const status = this.latest
    const now = Date.now()
    const subscriptions = this.account.getSnapshot().plans?.subscriptions ?? []
    const paidGroupIds = [...new Set([
      ...(status?.paidGroupIds ?? []),
      ...subscriptions
        .filter(row => row.status === 'active' && row.freeTokenTrial !== true &&
          (row.renewsAt === null || Date.parse(row.renewsAt) > now))
        .map(row => row.planId),
    ])]
    const previous = this.state.getSnapshot().paidGroupIds ?? []
    if (!freshTrialStatus && previous.length === paidGroupIds.length &&
        previous.every(group => paidGroupIds.includes(group))) return
    const hasPlan = paidGroupIds.length > 0
    if (hasPlan) {
      this.quoteGeneration++
      this.shown.clear()
      this.shownBalanceRoutes.clear()
    }
    const balance = hasPlan ? undefined : status?.freeTokenBalance
    const newGrant = balance?.subscriptionId !== this.state.getSnapshot().freeTokenBalance?.subscriptionId
    this.patch({
      ...(hasPlan
        ? { notices: [], balancePaused: false, open: false, offer: null, quoting: false }
        : status === null ? {} : this.attention(status)),
      allNotices: hasPlan ? [] : status?.trials ?? [],
      paidGroupIds,
      inferenceBlocks: hasPlan ? [] : status?.inferenceBlocks,
      freeTokenBalance: balance,
      ...(newGrant ? {
        revisitedSession: balance?.subscriptionId === undefined ? undefined : this.revisitedSession(balance.subscriptionId),
      } : {}),
      ...(freshTrialStatus ? { stale: false } : {}),
    })
  }
  private relevant(status: TrialStatus): TrialNotice[] {
    return this.selectedGroup === null
      ? status.trials
      : status.trials.filter(notice => notice.groupId === this.selectedGroup)
  }
  private attention(status: TrialStatus): Partial<TrialSnapshot> {
    const balanceRoutes = new Set(status.inferenceBlocks?.filter(block => block.reason === 'balance').map(block => block.slug))
    for (const slug of this.shownBalanceRoutes) {
      if (!balanceRoutes.has(slug)) this.shownBalanceRoutes.delete(slug)
    }
    const slug = this.selectedSlug
    const balancePaused = slug !== null && balanceRoutes.has(slug)
    const notices = balancePaused && this.selectedGroup === null ? [] : this.relevant(status)
    const ended = notices.find(notice => notice.state === 'ended' && !this.shown.has(notice.id))
    if (ended) this.shown.add(ended.id)
    const firstBalanceNotice = balancePaused && !this.shownBalanceRoutes.has(slug)
    if (firstBalanceNotice) this.shownBalanceRoutes.add(slug)
    if (ended || firstBalanceNotice) {
      const modalReason = ended === undefined ? 'balance_refused' : ended.source === 'free_tokens' && ended.tokensRemaining === 0
        ? 'tokens_exhausted' : 'trial_ended'
      return { notices, balancePaused, open: true, openToPlans: false, modalReason }
    }
    if (!balancePaused && notices.length === 0) return { notices, balancePaused, open: false, offer: null }
    return { notices, balancePaused }
  }
  /**
   * Select the composer's server-routed group for trial notices on accounts without a plan.
   * @param group - focused group, or null when its plan has not resolved.
   * @param slug - focused routing slug, if the current selection is a Verboo model.
   */
  selectGroup(group: PlanId | null, slug: string | null = null): void {
    if (group === this.selectedGroup && slug === this.selectedSlug) return
    this.selectedGroup = group
    this.selectedSlug = slug
    this.quoteGeneration++
    if (!this.latest || this.state.getSnapshot().paidGroupIds?.length) return
    this.patch({ ...this.attention(this.latest), offer: null, quoting: false })
  }
  /** Pause an in-flight read when the app is hidden or offline. */
  pause(): void {
    this.abort?.abort()
    if (this.owner) this.patch({ stale: true })
  }
  /**
   * Explicitly reopen the offer without changing dismissal state or access.
   * @param plans - open the plan comparison directly.
   */
  show(plans = false): void {
    if (this.state.getSnapshot().paidGroupIds?.length) return
    this.patch({ open: true, openToPlans: plans, modalReason: 'manual' })
  }
  /**
   * Record the first visible render of a trial dialog.
   * @returns the opening reason on the first committed render of this modal.
   */
  markModalShown(): TrialModalReason | undefined {
    const { open, modalReason } = this.state.getSnapshot()
    if (!open || modalReason === undefined || this.modalReported) return undefined
    this.modalReported = true
    return modalReason
  }
  /**
   * Record the plans button when it first becomes visible in this opening.
   * @returns a new opaque correlation ID the first time the plans CTA is rendered.
   */
  markModalCtaShown(): string | undefined {
    if (!this.state.getSnapshot().open || this.modalCta !== undefined) return undefined
    const id = randomUUID()
    this.modalCta = { id, clicked: false }
    return id
  }
  /**
   * Record the first click on the plans button in this opening.
   * @returns the same opening ID on its first CTA click.
   */
  markModalCtaClicked(): string | undefined {
    if (!this.state.getSnapshot().open || this.modalCta === undefined || this.modalCta.clicked) return undefined
    this.modalCta.clicked = true
    return this.modalCta.id
  }
  /** Keep browsing available; no dismissal is stored across application launches. */
  close(): void {
    this.patch({ open: false })
  }
  /**
   * Select a current quote, discarding late replies from earlier plan selections.
   * @param planId - selected eligible catalog plan.
   * @param method - selected payment method; absent selects card.
   */
  async quote(planId: PlanId, method: 'card' | 'pix' = 'card'): Promise<void> {
    const notice = this.state.getSnapshot().notices[0]
    if (
      !notice ||
      this.state.getSnapshot().paying ||
      this.recovery?.attemptId ||
      this.state.getSnapshot().error === 'unconfirmed'
    )
      return
    const generation = this.generation
    const quoteGeneration = ++this.quoteGeneration
    this.patch({ offer: null, quoting: true, error: null })
    try {
      const result = await this.api.offer(notice.id, planId, method)
      if (
        generation !== this.generation ||
        quoteGeneration !== this.quoteGeneration
      )
        return
      if (result.ok) {
        this.patch({ offer: result.data })
        if (result.data.pending) {
          this.recovery = {
            requestId: randomUUID() as TrialAttemptId,
            planId,
            attemptId: result.data.pending.attemptId,
          }
          this.save()
          this.patch({ payment: result.data.pending })
        }
      } else this.patch({ error: 'quote' })
    } catch {
      if (
        generation === this.generation &&
        quoteGeneration === this.quoteGeneration
      )
        this.patch({ error: 'quote' })
    } finally {
      if (
        generation === this.generation &&
        quoteGeneration === this.quoteGeneration
      )
        this.patch({ quoting: false })
    }
  }
  /**
   * Save the original request before sending a payment; never retry automatically.
   * @param method - method displayed by the current, unexpired offer.
   */
  async confirm(method: 'card' | 'pix'): Promise<void> {
    const state = this.state.getSnapshot()
    if (!state.offer || state.paying || state.stale || state.error === 'unconfirmed' || this.recovery?.attemptId)
      return
    if (Date.parse(state.offer.expiresAt) <= Date.now()) {
      this.patch({ offer: null, error: 'quote' })
      return
    }
    const generation = this.generation
    if (this.recovery && this.recovery.planId !== state.offer.planId) {
      this.patch({ error: 'unconfirmed' })
      return
    }
    if (state.payment?.status === 'setup_required') return
    this.recovery ??= {
      requestId: randomUUID() as TrialAttemptId,
      planId: state.offer.planId,
      attemptId: state.offer.card ? (state.offer.attemptId ?? null) : null,
    }
    // A financial write is not safe if its recovery identity cannot survive a restart.
    if (!this.save()) {
      this.patch({ error: 'unconfirmed' })
      return
    }
    const recovery = this.recovery
    this.patch({ paying: true, error: null })
    try {
      const result = await this.api.confirm(
        state.offer.id,
        method,
        recovery.requestId,
      )
      if (generation !== this.generation || this.recovery !== recovery) return
      if (!result.ok) {
        if (result.code === 'quote_changed') {
          this.recovery = null
          this.save()
          this.patch({ offer: null, payment: null, error: 'quote' })
        } else this.patch({ error: 'unconfirmed' })
        return
      }
      if (result.data.status === 'reconfirm') {
        this.recovery = null
        this.save()
        this.selectGroup(state.offer.planId)
        this.patch({ offer: null, payment: null, paying: false })
        this.api.refreshPlans()
        await this.refresh()
        await this.quote(state.offer.planId)
        return
      }
      this.recovery.attemptId = result.data.attemptId
      this.recovery.setup = result.data.status === 'setup_required'
      this.save()
      this.patch({ payment: result.data })
      if (result.data.status === 'completed') {
        this.recovery = null
        this.save()
        this.patch({ open: false, offer: null, error: null })
        this.api.refreshPlans()
      }
      if (result.data.url) {
        try {
          await this.api.open(result.data.url)
        } catch {
          if (generation === this.generation)
            this.patch({ error: 'navigation' })
        }
      }
      if (generation === this.generation) await this.refresh()
    } catch {
      if (generation === this.generation) this.patch({ error: 'unconfirmed' })
    } finally {
      if (generation === this.generation) this.patch({ paying: false })
    }
  }
  /** Reopen the original provider destination; never creates a second payment. */
  async reopen(): Promise<void> {
    const generation = this.generation
    const { payment, paidGroupIds } = this.state.getSnapshot()
    if (!payment || paidGroupIds?.length) return
    try {
      let url = payment.url
      if (!url && payment.attemptId) {
        const result = await this.api.resume(
          payment.attemptId,
          this.state.getSnapshot().notices[0]?.id,
        )
        if (generation !== this.generation) return
        if (!result.ok) {
          this.patch({ error: 'unconfirmed' })
          return
        }
        url = result.data.url
        this.patch({ payment: result.data })
        if (result.data.status === 'completed') {
          this.recovery = null
          this.save()
          this.patch({ open: false, offer: null, error: null })
          this.api.refreshPlans()
          await this.refresh()
        }
      }
      if (url && generation === this.generation) await this.api.open(url)
    } catch {
      if (generation === this.generation) this.patch({ error: 'navigation' })
    }
  }
  /** Stop reads and invalidate late responses when the owning window closes. */
  dispose(): void {
    clearTimeout(this.receiptRefresh)
    this.receiptRefresh = undefined
    this.abort?.abort()
    this.generation++
    this.quoteGeneration++
  }
}
