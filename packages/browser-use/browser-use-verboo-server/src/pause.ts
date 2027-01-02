/** The wait before something is asked again. @module */

/** Time between two attempts. */
export const AGAIN_MS = 5_000

/**
 * Wait before another attempt, or return at once when there will be none.
 * @param signal - ends the wait.
 * @returns when the time passed or the signal was aborted.
 */
export function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, AGAIN_MS)
    signal.addEventListener('abort', done, { once: true })
  })
}
