/** Small pieces that join announcements of several Hosts into one stream. */
import { Deque } from '@deepseek-ai/dsh-deque'

/** Frames waiting for one listener of this computer. */
export class Outlet<Frame> {
  private readonly frames = new Deque<Frame>()
  private wake: () => void = () => undefined
  private end: { error?: unknown } | undefined

  /**
   * Leave a frame for the listener.
   * @param frame - the next one it receives.
   */
  push(frame: Frame): void {
    this.frames.pushBack(frame)
    this.wake()
  }

  /**
   * Pass every item of a source on, and end with it.
   * @param source - announcements of this Host.
   * @param each - decides what the listener receives.
   */
  async follow(source: AsyncIterable<unknown>, each: (frame: Frame) => void): Promise<void> {
    try {
      for await (const frame of source) each(frame as Frame)
      this.end = {}
    } catch (error) {
      this.end = { error }
    }
    this.wake()
  }

  /**
   * Read what was left here.
   * @returns the frames in order, until the followed source ends.
   */
  async *read(): AsyncGenerator<Frame> {
    for (;;) {
      if (this.frames.size > 0) yield this.frames.popFront() as Frame
      else if (this.end === undefined) await new Promise<void>((resolve) => { this.wake = resolve })
      else if ('error' in this.end) throw this.end.error
      else return
    }
  }
}

/**
 * Wait for a signal.
 * @param signal - signal to observe.
 * @returns once it was aborted.
 */
export function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}

/**
 * Wait for a time or a signal, whichever comes first, and leave no listener behind.
 * @param ms - longest wait.
 * @param signal - ends the wait.
 * @returns once either came.
 */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      resolve()
    }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end)
    if (signal.aborted) end()
  })
}

/**
 * Repeat a source until a signal ends it, without waiting for its next item.
 * @param source - stream of one side.
 * @param signal - ends the repetition.
 * @returns the items received before that.
 */
export async function *until(source: AsyncIterable<unknown>, signal: AbortSignal): AsyncGenerator {
  const iterator = source[Symbol.asyncIterator]()
  // One listener serves the whole stream: racing each item against a shared promise would retain them all.
  let next = Promise.withResolvers<IteratorResult<unknown> | undefined>()
  const end = () => { next.resolve(undefined) }
  signal.addEventListener('abort', end, { once: true })
  try {
    while (!signal.aborted) {
      next = Promise.withResolvers()
      iterator.next().then(next.resolve, next.reject)
      const item = await next.promise
      if (item === undefined || item.done === true) return
      yield item.value
    }
  } finally {
    signal.removeEventListener('abort', end)
    void iterator.return?.().catch(() => undefined)
  }
}
