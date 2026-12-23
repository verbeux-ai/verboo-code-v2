import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { ProductIssue, ProductIssueReason } from '@deepseek-ai/dsh-host-verboo-analytics/types'

const ALERT_SELECTOR = '[role="alert"], [data-verboo-issue]'
const alertReasons = new Map<string, ProductIssueReason>([
  ['update_failed', 'update_failed'],
  ['attachment_upload_failed', 'attachment_upload_failed'],
  ['signin_failed', 'signin_failed'],
  ['connection_failed', 'connection_failed'],
  ['tools', 'tools'],
])

/**
 * Observe visible alerts and renderer errors without inspecting their text.
 * @param report - local allowlisted observation sink.
 * @param subscribeComponentErrors - observe errors caught by the renderer's component boundaries.
 * @returns cleanup for component and window listeners and the visibility observers.
 */
export function observeDesktopIssues(
  report: (issue: ProductIssue) => void,
  subscribeComponentErrors: (listener: (error: unknown) => void) => () => void,
): () => void {
  const seen = new WeakSet<Element>()
  const visible = new Set<Element>()
  const exceptions = new WeakSet<object>()
  function onRendererFailure(reason: 'renderer_exception' | 'renderer_rejection', error: unknown): void {
    if (typeof error === 'object' && error !== null) {
      if (exceptions.has(error)) return
      exceptions.add(error)
    }
    report({ kind: 'renderer', id: randomUUID(), reason })
  }
  const onError = (event: ErrorEvent) => { onRendererFailure('renderer_exception', event.error) }
  const onRejection = (event: PromiseRejectionEvent) => { onRendererFailure('renderer_rejection', event.reason) }
  const stopComponentErrors = subscribeComponentErrors((error) => { onRendererFailure('renderer_exception', error) })
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)

  const stopErrors = () => {
    stopComponentErrors()
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
  }
  if (typeof IntersectionObserver !== 'function') return stopErrors

  const reportVisible = () => {
    if (document.visibilityState !== 'visible') return
    for (const element of visible) {
      visible.delete(element)
      observer.unobserve(element)
      if (!element.isConnected) continue
      const reason = alertReasons.get(element.getAttribute('data-verboo-issue') ?? '') ?? 'ui_alert'
      report({ kind: 'interface', id: randomUUID(), reason })
    }
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio > 0) visible.add(entry.target)
      else visible.delete(entry.target)
    }
    reportVisible()
  })
  const observe = (element: Element) => {
    if (seen.has(element)) return
    seen.add(element)
    observer.observe(element)
  }
  const scan = (node: Node, visit: (element: Element) => void) => {
    if (!(node instanceof Element)) return
    if (node.matches(ALERT_SELECTOR)) visit(node)
    node.querySelectorAll(ALERT_SELECTOR).forEach(visit)
  }
  const remove = (element: Element) => {
    if (element.isConnected) return
    seen.delete(element)
    visible.delete(element)
    observer.unobserve(element)
  }
  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes' && record.target instanceof Element) {
        if (record.target.matches(ALERT_SELECTOR)) observe(record.target)
        else {
          seen.delete(record.target)
          visible.delete(record.target)
          observer.unobserve(record.target)
        }
        continue
      }
      record.removedNodes.forEach((node) => { scan(node, remove) })
      record.addedNodes.forEach((node) => { scan(node, observe) })
    }
  })
  scan(document.body, observe)
  mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role', 'data-verboo-issue'] })
  document.addEventListener('visibilitychange', reportVisible)
  return () => {
    stopErrors()
    mutations.disconnect()
    observer.disconnect()
    document.removeEventListener('visibilitychange', reportVisible)
  }
}
