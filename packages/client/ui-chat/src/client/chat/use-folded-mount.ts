/** Mount folded transcript content after the visible rows. */
import { startTransition, useEffect, useState } from 'react'

/**
 * Leave content that starts folded out of the first commit, then mount it in an interruptible render.
 * Visible content always mounts in the same commit, and mounted content stays, so opening a fold can
 * measure it and browser find can reach it once the interruptible render completes.
 * @param folded - whether the content is currently hidden by a fold.
 * @returns whether the content renders in this commit.
 */
export function useFoldedMount(folded: boolean): boolean {
  const [mounted, setMounted] = useState(!folded)
  useEffect(() => {
    if (!mounted) startTransition(() => { setMounted(true) })
  }, [mounted])
  return mounted || !folded
}
