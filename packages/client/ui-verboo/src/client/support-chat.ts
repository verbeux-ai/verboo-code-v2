import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

type NativeSupport = NonNullable<typeof globalThis.__VERBOO_DESKTOP__>
type SupportPresentation = Parameters<NonNullable<NativeSupport['openSupportChat']>>[0]
type ReadSupportIdentity = (signal: AbortSignal) => Promise<string | undefined>
type SupportListener = Parameters<NonNullable<NativeSupport['watchSupportChat']>>[0]
type SupportLabels = Pick<SupportPresentation, 'title' | 'loading' | 'unavailable'>

/** Owns the lifetime of one signed-in account's isolated native support window. */
export class SupportChat {
  private readonly lifetime = new AbortController()
  private readonly operation = randomUUID()
  private opening: Promise<boolean> | undefined
  private presented = false

  constructor(private readonly native: NativeSupport) {}

  /**
   * Open the support window using the signed identity of the current account.
   * @param getIdentity - request a short-lived widget token through the authenticated Host.
   * @param labels - native window labels in the user's locale.
   * @param conversationId - confirmed conversation to open directly, when available.
   * @returns whether the native window accepted the request.
   */
  open(getIdentity: ReadSupportIdentity, labels: SupportLabels, conversationId?: string): Promise<boolean> {
    this.opening ??= this.show(getIdentity, labels, true, conversationId).finally(() => { this.opening = undefined })
    return this.opening
  }

  /**
   * Keep the authenticated support session alive while its window is hidden.
   * @param getIdentity - request a short-lived widget token through the authenticated Host.
   * @param labels - native window labels in the user's locale.
   * @returns whether the native window accepted the request.
   */
  prepare(getIdentity: ReadSupportIdentity, labels: SupportLabels): Promise<boolean> {
    return this.show(getIdentity, labels, false)
  }

  /**
   * Observe support updates scoped to the current window and account.
   * @param listener - receive the unread count and new-reply flag.
   * @returns a function that unsubscribes from native updates, when supported.
   */
  subscribe(listener: SupportListener): (() => void) | undefined {
    return this.native.watchSupportChat?.((event) => {
      if (!this.lifetime.signal.aborted && event.operation === this.operation) listener(event)
    })
  }

  private async show(getIdentity: ReadSupportIdentity, labels: SupportLabels, show: boolean, conversationId?: string): Promise<boolean> {
    const signal = this.lifetime.signal
    try {
      if (!this.native.openSupportChat) return false
      signal.throwIfAborted()
      const ssoToken = await getIdentity(signal)
      signal.throwIfAborted()
      if (!ssoToken) return false
      this.presented = true
      await this.native.openSupportChat({
        ...labels, ssoToken, operation: this.operation, show, ...(conversationId ? { conversationId } : {}),
      })
      if (signal.aborted) {
        await this.native.closeSupportChat?.(this.operation)
        return false
      }
      return true
    } catch {
      return false
    }
  }

  /** Cancel the pending identity request and close any window owned by this account. */
  dispose(): void {
    this.lifetime.abort()
    if (this.presented) void this.native.closeSupportChat?.(this.operation).catch(() => {})
  }
}
