/** Credit top-ups started from this window. The Host keeps the attempt; the payment page is always external. */
import type { CreditTopup, Result } from '@deepseek-ai/dsh-api-verboo-product/types'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ProductSnapshot } from './model.ts'

/** Progress of the last top-up requested in this window. */
export interface CreditTopupState {
  phase: 'idle' | 'starting' | 'waiting' | 'paid' | 'unpaid' | 'terms' | 'failed'
}

/** Host operations and product effects of a top-up. */
export interface CreditTopupApi {
  start(this: void, amountUsd: number): Promise<Result<CreditTopup>>
  status(this: void, id: CreditTopup['id'], signal: AbortSignal): Promise<Result<CreditTopup>>
  terms(this: void): Promise<Result<string>>
  /** Present an external page; a refused page is reported by the product. */
  open(this: void, url: string): Promise<void>
  /** Credits were added to the account. */
  paid(this: void): void
}

/** Follows one top-up at a time and forgets it when the account changes. */
export class CreditTopups {
  /** Progress shown next to the amounts. */
  readonly state = createSnapshotStore<CreditTopupState>({ phase: 'idle' })
  private readonly owner: () => string | null | undefined
  private account: string | null | undefined
  private lifetime = new AbortController()
  private pending: CreditTopup | undefined
  private reading = false

  /**
   * @param api - Host operations and product effects.
   * @param account - observed account; another profile ends the followed top-up.
   */
  constructor(private readonly api: CreditTopupApi, account: ObservableSnapshot<Pick<ProductSnapshot, 'profile'>>) {
    this.owner = () => account.getSnapshot().profile?.id
    this.account = this.owner()
  }

  /** Forget the followed top-up after an account change. */
  adopt(): void {
    if (this.owner() === this.account) return
    this.account = this.owner()
    this.dismiss()
  }

  /** Stop following the top-up; a payment already made still reaches the balance. */
  dismiss(): void {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.pending = undefined
    this.reading = false
    this.state.set({ phase: 'idle' })
  }

  /** Clear a finished result once it was read; a top-up in progress is kept. */
  acknowledge(): void {
    const { phase } = this.state.getSnapshot()
    if (phase === 'paid' || phase === 'unpaid' || phase === 'failed') this.dismiss()
  }

  /**
   * Start a top-up and present its payment page.
   * @param amountUsd - chosen amount.
   * @returns after the page was presented or the refusal was published.
   */
  async start(amountUsd: number): Promise<void> {
    this.dismiss()
    const { signal } = this.lifetime
    this.state.set({ phase: 'starting' })
    try {
      const result = await this.api.start(amountUsd)
      if (signal.aborted) return
      if (!result.ok) {
        this.state.set({ phase: result.code === 'terms_required' ? 'terms' : 'failed' })
        return
      }
      this.settle(result.data)
    } catch (_error) {
      if (!signal.aborted) this.state.set({ phase: 'failed' })
      return
    }
    await this.reopen()
  }

  /**
   * Present the payment page of the followed top-up again.
   * @returns after the page was presented.
   */
  async reopen(): Promise<void> {
    if (this.pending?.url !== undefined) await this.api.open(this.pending.url)
  }

  /**
   * Present the terms the account has to accept first.
   * @returns after the page was presented.
   */
  async openTerms(): Promise<void> {
    const result = await this.api.terms()
    if (result.ok) await this.api.open(result.data)
  }

  /**
   * Read the followed top-up once; a failed read is repeated by the next call.
   * @returns after the reading was published.
   */
  async check(): Promise<void> {
    if (this.pending === undefined || this.reading) return
    const { signal } = this.lifetime
    this.reading = true
    try {
      const result = await this.api.status(this.pending.id, signal)
      if (signal.aborted) return
      if (result.ok) this.settle({ ...this.pending, ...result.data })
    } catch (_error) { /* The next check reads the same attempt. */ }
    if (!signal.aborted) this.reading = false
  }

  private settle(topup: CreditTopup): void {
    this.pending = topup.status === 'pending' ? topup : undefined
    this.state.set({ phase: topup.status === 'pending' ? 'waiting' : topup.status === 'paid' ? 'paid' : 'unpaid' })
    if (topup.status === 'paid') this.api.paid()
  }
}
