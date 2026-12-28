/** Mount folded transcript content after the rows that open a transcript. */
import { startTransition, useEffect, useState } from 'react'

/** Whether the transcript has yet to show its first rows. */
export interface TranscriptOpening {
  readonly current: boolean
}

/**
 * While a transcript opens, leave content that starts folded out of the first commit, then mount it in an
 * interruptible render. Rows added later mount complete: a second pass over a long transcript costs more
 * than it saves. Visible content always mounts in the same commit, and mounted content stays, so opening a
 * fold can measure it and browser find can reach it once the interruptible render completes.
 * @param folded - whether the content is currently hidden by a fold.
 * @param opening - read once, when the content's row mounts.
 * @returns whether the content renders in this commit.
 */
export function useFoldedMount(folded: boolean, opening: TranscriptOpening): boolean {
  const [mounted, setMounted] = useState(() => !folded || !opening.current)
  useEffect(() => {
    if (!mounted) startTransition(() => { setMounted(true) })
  }, [mounted])
  return mounted || !folded
}
