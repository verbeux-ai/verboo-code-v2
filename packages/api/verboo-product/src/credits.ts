/** Credit balance and top-ups of the signed-in account. Payment always happens on the provider's own page. */
import { randomUUID } from 'node:crypto'
import type { AccountSessionId } from '@deepseek-ai/dsh-deepseek-account/types'
import { AccountRequestError } from '@deepseek-ai/dsh-verboo-account'
import { z } from 'zod'
import { paymentURL } from './trial.ts'
import type { CreditTopup, CreditTopupId, CreditTopupAmounts, CreditWallet } from './types.ts'

const WALLET = '/api/me/token-wallet'
const TOPUPS = `${WALLET}/topups`
/** Ledger entries that add credits; the newest one is the reference for what was used since. */
const CREDIT_KINDS = ['topup', 'signup_bonus', 'admin_adjustment'] as const

const usd = z.string().regex(/^-?\d+(\.\d+)?$/)
const wallet = z.object({ data: z.object({ balanceUsd: usd }) })
const entries = z.object({ data: z.array(z.object({
  amountUsd: usd, balanceAfterUsd: usd, createdAt: z.iso.datetime({ offset: true }),
})).max(1) })
const topup = z.object({ data: z.object({
  id: z.uuid().transform(value => value as CreditTopupId),
  status: z.enum(['pending', 'paid', 'failed', 'expired', 'refunded', 'chargeback']),
  action: z.object({ url: z.string().optional() }).optional(),
}) })

/** Authenticated product request bound to one login. */
type Request = (
  path: string, session: AccountSessionId, method?: string, body?: unknown, correlationId?: string, signal?: AbortSignal,
) => Promise<unknown>

/** The account paying for a top-up and the login that authorizes it. */
interface Owner {
  key: string
  session: AccountSessionId
}

function decodeTopup(value: unknown): CreditTopup {
  const { id, status, action } = topup.parse(value).data
  if (!action?.url) return { id, status }
  const url = paymentURL(action.url)
  if (new URL(url).hostname !== 'checkout.stripe.com') throw new AccountRequestError('contract_error')
  return { id, status, url }
}

/** Balance reads and top-up attempts of one Host instance. */
export class CreditWallets {
  /** Last balance of a login and the balance right after its newest credit. */
  private reading: { session: AccountSessionId; balance: number; fullUsd?: string | undefined } | undefined
  /** Attempts without a final status, so a repeated click reopens the same checkout. */
  private readonly attempts = new Map<string, CreditTopupId>()

  /**
   * @param request - authenticated request that rejects a response from another login.
   * @param owner - current paying account.
   * @param amounts - top-up choices shown with the balance.
   * @param publish - receives whether a login has credits after each balance read and each confirmed payment.
   */
  constructor(
    private readonly request: Request,
    private readonly owner: () => Promise<Owner>,
    private readonly amounts: CreditTopupAmounts,
    private readonly publish: (session: AccountSessionId, available: boolean) => void,
  ) {}

  /**
   * Read the balance. The ledger is read only when credits were added since the last balance.
   * @param session - login that owns the wallet.
   * @param signal - cancellation of the owning read.
   * @returns the balance and the amounts that can be added.
   */
  async wallet(session: AccountSessionId, signal: AbortSignal): Promise<CreditWallet> {
    const read = (path: string) => this.request(path, session, 'GET', undefined, undefined, signal)
    const { balanceUsd } = wallet.parse(await read(WALLET)).data
    const balance = Number(balanceUsd)
    const previous = this.reading?.session === session ? this.reading : undefined
    const added = previous === undefined || balance > previous.balance
    const fullUsd = balance === 0 && previous === undefined ? undefined
      : added ? await this.newestCredit(read) : previous.fullUsd
    this.reading = { session, balance, fullUsd }
    this.publish(session, balance !== 0)
    return { balanceUsd, ...(fullUsd === undefined ? {} : { fullUsd }), topup: this.amounts }
  }

  /**
   * Start one top-up or return to the one still waiting for payment.
   * @param amountUsd - US dollar amount with at most two decimals; the server owns the accepted range.
   * @returns the attempt and the payment page.
   */
  async start(amountUsd: number): Promise<CreditTopup> {
    const amount = amountUsd.toFixed(2)
    if (Number(amount) !== amountUsd) throw new AccountRequestError('contract_error')
    const owner = await this.owner()
    const attempt = `${owner.key}:${amount}`
    const resumed = this.attempts.has(attempt)
    const started = await this.submit(owner, attempt, amount)
    // The checkout this click meant to reopen has ended unpaid, so it needs a new one.
    const current = resumed && started.status !== 'pending' && started.status !== 'paid'
      ? await this.submit(owner, attempt, amount) : started
    if (current.status === 'pending' && current.url === undefined) throw new AccountRequestError('contract_error')
    return current
  }

  /**
   * Read one top-up after the payment page was opened.
   * @param id - attempt returned by {@link start}.
   * @param signal - cancellation of the owning read.
   * @returns the attempt's current status.
   */
  async status(id: CreditTopupId, signal: AbortSignal): Promise<CreditTopup> {
    const { session } = await this.owner()
    const current = decodeTopup(await this.request(`${TOPUPS}/${z.uuid().parse(id)}`, session, 'GET', undefined, id, signal))
    this.settle(current, session)
    return current
  }

  private async submit(owner: Owner, attempt: string, amount: string): Promise<CreditTopup> {
    const id = this.attempts.get(attempt) ?? randomUUID() as CreditTopupId
    this.attempts.set(attempt, id)
    try {
      const current = decodeTopup(await this.request(TOPUPS, owner.session, 'POST',
        { requestId: id, amountUsd: amount, provider: 'stripe' }, id))
      this.settle(current, owner.session)
      return current
    } catch (error) {
      // A refused attempt is over; after a lost response the same identity finds the checkout that may exist.
      if (error instanceof AccountRequestError && error.status !== undefined && error.status < 500) this.attempts.delete(attempt)
      throw error
    }
  }

  private settle(current: CreditTopup, session: AccountSessionId): void {
    if (current.status === 'pending') return
    if (current.status === 'paid') this.publish(session, true)
    const attempt = [...this.attempts.keys()].find(key => this.attempts.get(key) === current.id)
    if (attempt !== undefined) this.attempts.delete(attempt)
  }

  /** The balance stays useful without its reference, so a failed ledger read only leaves it out. */
  private async newestCredit(read: (path: string) => Promise<unknown>): Promise<string | undefined> {
    try {
      const credits: z.infer<typeof entries>['data'] = []
      for (const kind of CREDIT_KINDS) credits.push(...entries.parse(await read(`${WALLET}/entries?limit=1&kind=${kind}`)).data)
      return credits.filter(entry => Number(entry.amountUsd) > 0)
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0]?.balanceAfterUsd
    } catch (_error) {
      return undefined
    }
  }
}
