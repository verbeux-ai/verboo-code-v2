// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { observeDesktopIssues } from '../src/client/desktop-issues.ts'

const issueId: unknown = expect.stringMatching(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i)
const noComponentErrors = () => () => {}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('reports only visible alerts and deduplicates uncaught errors without forwarding their contents', async () => {
  let notify: IntersectionObserverCallback | undefined
  const observe = vi.fn()
  const disconnect = vi.fn()
  const unobserve = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { notify = callback }
    observe = observe
    disconnect = disconnect
    unobserve = unobserve
  })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const element = document.createElement('p')
  element.setAttribute('role', 'alert')
  element.setAttribute('data-verboo-issue', 'update_failed')
  element.textContent = 'PRIVATE local alert'
  document.body.append(element)
  const report = vi.fn()
  const stop = observeDesktopIssues(report, noComponentErrors)
  try {
    expect(observe).toHaveBeenCalledExactlyOnceWith(element)
    Reflect.apply(notify!, undefined, [[{ target: element, isIntersecting: false, intersectionRatio: 0 }]])
    expect(report).not.toHaveBeenCalled()
    Reflect.apply(notify!, undefined, [[{ target: element, isIntersecting: true, intersectionRatio: 1 }]])
    expect(report).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(report).toHaveBeenCalledExactlyOnceWith({ kind: 'interface', id: issueId, reason: 'update_failed' })
    expect(unobserve).toHaveBeenCalledWith(element)

    const error = new Error('PRIVATE exception')
    window.dispatchEvent(new ErrorEvent('error', { error, message: error.message }))
    window.dispatchEvent(new ErrorEvent('error', { error, message: error.message }))
    expect(report).toHaveBeenCalledTimes(2)
    expect(report.mock.calls[1]).toEqual([{ kind: 'renderer', id: issueId, reason: 'renderer_exception' }])
    expect(JSON.stringify(report.mock.calls)).not.toContain('PRIVATE')

    const late = document.createElement('span')
    document.body.append(late)
    late.setAttribute('data-verboo-issue', 'attachment_upload_failed')
    await Promise.resolve()
    expect(observe).toHaveBeenCalledWith(late)
  } finally {
    stop()
  }
  expect(disconnect).toHaveBeenCalledOnce()
})

it('observes contained renderer faults once and removes both listeners without viewport support', () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const report = vi.fn()
  const componentErrors = new Set<(error: unknown) => void>()
  const stop = observeDesktopIssues(report, (listener) => {
    componentErrors.add(listener)
    return () => { componentErrors.delete(listener) }
  })
  const error = new Error('Private component error')
  const rejected = Object.assign(new Event('unhandledrejection'), { reason: 'Private arbitrary rejection' })
  try {
    for (const emit of componentErrors) emit(error)
    expect(report).toHaveBeenCalledExactlyOnceWith({ kind: 'renderer', id: issueId, reason: 'renderer_exception' })
    window.dispatchEvent(new ErrorEvent('error', { error }))
    window.dispatchEvent(rejected)
    expect(report.mock.calls).toEqual([
      [{ kind: 'renderer', id: issueId, reason: 'renderer_exception' }],
      [{ kind: 'renderer', id: issueId, reason: 'renderer_rejection' }],
    ])
  } finally {
    stop()
  }
  window.dispatchEvent(rejected)
  expect(componentErrors.size).toBe(0)
  expect(report).toHaveBeenCalledTimes(2)
})

it('tracks alerts added to existing elements and ignores notices removed before they became visible', async () => {
  let notify: IntersectionObserverCallback | undefined
  const observe = vi.fn()
  const unobserve = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { notify = callback }
    observe = observe
    unobserve = unobserve
    disconnect() {}
  })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const report = vi.fn()
  const stop = observeDesktopIssues(report, noComponentErrors)
  const element = document.createElement('section')
  const removed = document.createElement('p')
  const container = document.createElement('section')
  const active = document.createElement('p')
  active.setAttribute('role', 'alert')
  try {
    document.body.append('ordinary text', element, removed, container, active)
    element.setAttribute('role', 'alert')
    element.setAttribute('data-verboo-issue', 'unknown-local-key')
    removed.setAttribute('role', 'alert')
    await Promise.resolve()
    expect(observe.mock.calls.filter(([item]) => item === element)).toHaveLength(1)
    container.append(active)
    await Promise.resolve()
    expect(observe.mock.calls.filter(([item]) => item === active)).toHaveLength(1)
    Reflect.apply(notify!, undefined, [[
      { target: element, isIntersecting: true, intersectionRatio: 1 },
      { target: removed, isIntersecting: true, intersectionRatio: 1 },
    ]])
    removed.remove()
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(report).toHaveBeenCalledExactlyOnceWith({ kind: 'interface', id: issueId, reason: 'ui_alert' })
    Reflect.apply(notify!, undefined, [[{ target: active, isIntersecting: true, intersectionRatio: 1 }]])
    expect(report).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenLastCalledWith({ kind: 'interface', id: issueId, reason: 'ui_alert' })
    element.removeAttribute('role')
    element.removeAttribute('data-verboo-issue')
    await Promise.resolve()
    expect(unobserve).toHaveBeenCalledWith(removed)
    expect(unobserve).toHaveBeenCalledWith(element)
  } finally {
    stop()
  }
})
