import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

type NativeSupport = NonNullable<typeof globalThis.__VERBOO_DESKTOP__>
type SupportPresentation = Parameters<NonNullable<NativeSupport['openSupportChat']>>[0]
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
   * @returns whether the native window accepted the request.
   */
  open(getIdentity: (signal: AbortSignal) => Promise<string | undefined>, labels: SupportLabels): Promise<boolean> {
    this.opening ??= this.show(getIdentity, labels).finally(() => { this.opening = undefined })
    return this.opening
  }

  private async show(getIdentity: (signal: AbortSignal) => Promise<string | undefined>, labels: SupportLabels): Promise<boolean> {
    const signal = this.lifetime.signal
    try {
      if (!this.native.openSupportChat) return false
      signal.throwIfAborted()
      const ssoToken = await getIdentity(signal)
      signal.throwIfAborted()
      if (!ssoToken) return false
      this.presented = true
      await this.native.openSupportChat({ ...labels, ssoToken, operation: this.operation })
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
