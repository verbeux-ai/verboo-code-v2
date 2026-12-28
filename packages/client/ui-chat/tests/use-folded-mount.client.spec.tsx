// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFoldedMount } from '../src/client/chat/use-folded-mount.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function probe(opening = { current: true }) {
  const commits: boolean[] = []
  function Probe({ folded }: { readonly folded: boolean }) {
    commits.push(useFoldedMount(folded, opening))
    return null
  }
  return { commits, Probe }
}

describe('useFoldedMount', () => {
  it('leaves folded content out of the first commit only', () => {
    const { commits, Probe } = probe()
    const view = render(<Probe folded />)
    expect(commits).toEqual([false, true])
    view.rerender(<Probe folded={false} />)
    view.rerender(<Probe folded />)
    expect(commits.slice(2)).toEqual([true, true])
  })

  it('mounts folded content at once in a row added after the transcript opened', () => {
    const { commits, Probe } = probe({ current: false })
    render(<Probe folded />)
    expect(commits).toEqual([true])
  })

  it('mounts visible content at once and keeps it when it folds', () => {
    const { commits, Probe } = probe()
    const view = render(<Probe folded={false} />)
    view.rerender(<Probe folded />)
    expect(commits).toEqual([true, true])
  })

  it('mounts content in the commit that opens it, before the interruptible render', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    const { commits, Probe } = probe()
    const root = createRoot(document.createElement('div'))
    flushSync(() => { root.render(<Probe folded />) })
    expect(commits).toEqual([false])
    flushSync(() => { root.render(<Probe folded={false} />) })
    expect(commits).toEqual([false, true])
    root.unmount()
  })
})
