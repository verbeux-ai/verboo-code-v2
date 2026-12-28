/** Account reads that nobody waits for share few connections, so what the user does never queues behind them. */

/** Runs reads in order, a few at a time. The page has a small, fixed number of connections to its Host for everything it does. */
export class BackgroundReads {
  private readonly waiting = new Set<() => void>()
  private running = 0

  /** @param limit - reads that may run together. */
  constructor(private readonly limit: number) {}

  /**
   * Run one read when its turn comes.
   * @param read - starts the read. An aborted one has to settle by itself.
   * @param signal - cancellation of the read, which ends its wait.
   * @returns what the read settles with.
   */
  run<Value>(read: () => Promise<Value>, signal?: AbortSignal): Promise<Value> {
    if (this.running < this.limit || signal?.aborted === true) return this.start(read)
    return new Promise((resolve) => {
      const begin = () => {
        this.waiting.delete(begin)
        signal?.removeEventListener('abort', begin)
        resolve(this.start(read))
      }
      this.waiting.add(begin)
      signal?.addEventListener('abort', begin)
    })
  }

  private async start<Value>(read: () => Promise<Value>): Promise<Value> {
    this.running += 1
    try {
      return await read()
    } finally {
      this.running -= 1
      const [next] = this.waiting
      if (this.running < this.limit) next?.()
    }
  }
}
