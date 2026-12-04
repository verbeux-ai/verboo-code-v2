/** Selected page text stays scoped to the live document and the user-selected range. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const source = await readFile(new URL('../sidebar-guest.js', import.meta.url), 'utf8')
const url = 'https://orders.example/pedidos?state=test-session#customer'

function guest(t, html) {
  const { window } = new JSDOM('<title>Orders</title>' + html, { url, runScripts: 'outside-only' })
  t.after(() => window.close())
  window.TextEncoder = TextEncoder
  window.HTMLElement.prototype.getClientRects = () => [{ x: 0, y: 0, width: 100, height: 20 }]
  const listeners = new Map()
  const add = window.addEventListener.bind(window)
  window.addEventListener = (type, listener, options) => {
    listeners.set(type, [...(listeners.get(type) ?? []), listener])
    add(type, listener, options)
  }
  window.eval(source)
  const select = (selector) => {
    const selection = window.getSelection()
    const range = window.document.createRange()
    range.selectNodeContents(window.document.querySelector(selector))
    selection.removeAllRanges()
    selection.addRange(range)
  }
  return {
    window,
    select,
    finishSelection(selector) {
      const target = window.document.querySelector(selector)
      const gesture = { isTrusted: true, isPrimary: true, pointerId: 1, button: 0, pointerType: 'mouse',
        composedPath: () => [target] }
      for (const listener of listeners.get('pointerdown')) listener(gesture)
      select(selector)
      for (const listener of listeners.get('pointerup')) listener(gesture)
    },
    capture(expectedUrl = url, after = 0) {
      return JSON.parse(JSON.stringify(window.verbooSidebarGuest({ type: 'selection', expectedUrl, after })))
    },
  }
}

test('captures only the selected text with a dated page source and omits URL session parameters', t => {
  const page = guest(t, '<p>Outside</p><pre>Order\tTotal\n4821\t12990</pre>')
  assert.deepEqual(page.capture(), { status: 'empty' })
  page.select('pre')
  assert.deepEqual(page.capture(), { status: 'empty' })
  assert.deepEqual(page.capture('https://orders.example/other'), { status: 'changed' })
  page.window.getSelection().removeAllRanges()
  page.finishSelection('pre')
  const result = page.capture()
  assert.deepEqual(page.capture(), { status: 'empty' })
  assert.equal(new Date(result.capturedAt).toISOString(), result.capturedAt)
  assert.deepEqual({ ...result, capturedAt: undefined }, {
    status: 'selected',
    title: 'Orders',
    url: 'https://orders.example/pedidos',
    capturedAt: undefined,
    text: 'Order\tTotal\n4821\t12990',
  })
})

test('an observation taken before a handoff cannot dispatch in the new control generation', async t => {
  const { window } = guest(t, '<button id="send">Open invoice</button>')
  if (window.document.readyState === 'loading') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
  const send = window.document.querySelector('#send')
  send.style.visibility = 'visible'
  let submits = 0
  send.addEventListener('click', () => { submits++ })
  window.HTMLElement.prototype.scrollIntoView = () => {}
  const browser = window.verbooSidebarGuest
  const before = browser({ type: 'observe' }, 0)
  const click = { type: 'click', targetRef: before.controls[0].targetRef }
  assert.equal(browser({ type: 'act', observationRef: before.observationRef, action: click }, 2).status, 'interrupted')
  assert.equal(submits, 0)
  const after = browser({ type: 'observe' }, 2)
  assert.equal(browser({ type: 'act', observationRef: after.observationRef, action: click }, 2).status, 'applied')
  assert.equal(submits, 1)
})

test('requires fresh confirmation for a form submit and refuses to click when the expected text is already visible', async t => {
  const { window } = guest(t, '<form><input type="submit" style="visibility:visible" value="Apply"></form><p id="receipt"></p>')
  if (window.document.readyState === 'loading') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
  const document = window.document
  const receipt = document.querySelector('#receipt')
  // jsdom supplies no rendered text surface.
  Object.defineProperty(document.body, 'innerText', { get: () => receipt.textContent })
  window.HTMLElement.prototype.scrollIntoView = () => {}
  let submissions = 0
  document.querySelector('form').addEventListener('submit', event => {
    event.preventDefault()
    submissions++
    receipt.textContent = 'Order 4821 saved. Receipt QA-PROTOCOL-824.'
  })
  const browser = window.verbooSidebarGuest
  const click = (expectedText) => {
    const observation = browser({ type: 'observe' }, 0)
    assert.equal(observation.controls[0].needsEvidence, true)
    assert.equal(observation.controls[0].name, 'Apply')
    return browser({ type: 'act', observationRef: observation.observationRef,
      action: { type: 'click', targetRef: observation.controls[0].targetRef }, expectedText }, 0)
  }
  const expectedText = 'Order 4821 saved'
  const verify = origin => browser({ type: 'verify', expectedText, origin }, 0)

  assert.equal(verify('https://other.example').status, 'different-origin')
  assert.equal(verify('https://orders.example').status, 'evidence-missing')
  assert.equal(click().status, 'evidence-required')
  assert.equal(submissions, 0)
  assert.equal(click(expectedText).status, 'applied')
  const result = verify('https://orders.example')
  assert.equal(result.status, 'verified')
  assert.equal(result.receipt.text, 'Order 4821 saved. Receipt QA-PROTOCOL-824.')
  assert.equal(result.receipt.url, 'https://orders.example/pedidos')
  await new Promise(resolve => setTimeout(resolve, 550))
  assert.equal(click(expectedText).status, 'evidence-already-visible')
  assert.equal(submissions, 1)
})

test('refuses selections across sensitive inputs and measures the UTF-8 limit before returning any text', t => {
  const page = guest(t, '<section>Secret <input autocomplete="one-time-code"> field</section>'
    + '<p id="exact">' + 'á'.repeat(6_000) + '</p><p id="long">' + 'á'.repeat(6_001) + '</p>')
  page.finishSelection('section')
  assert.deepEqual(page.capture(), { status: 'sensitive' })
  page.finishSelection('#exact')
  assert.equal(page.capture().text, 'á'.repeat(6_000))
  page.finishSelection('#long')
  assert.deepEqual(page.capture(), { status: 'too-large' })
})

test('a picker owns user input for one page and an outdated cancel leaves the current picker active', async t => {
  const { window } = guest(t, '<button style="visibility:visible">Review order</button>')
  if (window.document.readyState === 'loading') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
  const browser = window.verbooSidebarGuest
  const before = browser({ type: 'observe' }, 0)
  const pick = (id, phase, expectedUrl = url) => browser({ type: 'picker', id, phase, expectedUrl })
  assert.equal(pick('first', 'start').status, 'picking')
  assert.equal(pick('second', 'start').status, 'picking')
  assert.equal(pick('first', 'cancel').status, 'cancelled')
  assert.equal(pick('second', 'check').status, 'picking')
  assert.equal(browser({ type: 'act', observationRef: before.observationRef,
    action: { type: 'click', targetRef: before.controls[0].targetRef } }, 0).status, 'interrupted')
  assert.equal(pick('second', 'check', 'https://orders.example/other').status, 'changed')
  assert.equal(pick('second', 'check').status, 'cancelled')
  assert.equal(window.document.querySelectorAll('[aria-hidden="true"]').length, 0)
})

test('the picker outline fades only when the system allows motion', t => {
  for (const motion of [true, false]) {
    const { window } = guest(t, '<p>Sample page</p>')
    window.matchMedia = query => ({ matches: motion && query === '(prefers-reduced-motion: no-preference)' })
    window.verbooSidebarGuest({ type: 'picker', id: 'motion', phase: 'start', expectedUrl: url })
    const [cover, outline] = window.document.querySelectorAll('[aria-hidden="true"]')
    assert.equal(cover.style.transition, '')
    assert.equal(outline.style.transition, motion ? 'opacity 120ms ease-out, background-color 120ms ease-out' : '')
    assert.equal(outline.style.pointerEvents, 'none')
    window.verbooSidebarGuest({ type: 'picker', id: 'motion', phase: 'cancel', expectedUrl: url })
    assert.equal(cover.isConnected, false)
    assert.equal(outline.isConnected, false)
  }
})

test('preview checks the rendered route and protects an active editor', async t => {
  const { window } = guest(t, '<h1>Preview target visible</h1><input aria-label="Draft">')
  if (window.document.readyState === 'loading') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
  Object.defineProperty(window.document.body, 'innerText', { value: 'Preview target visible' })
  const inspect = (expectedUrl, expectedText) => window.verbooSidebarGuest({ type: 'inspectPreview', expectedUrl, expectedText })
  assert.equal(inspect('https://orders.example/another', null).status, 'different-page')
  assert.equal(inspect(url, 'different text').matchesText, false)
  assert.equal(inspect(url, 'Preview target visible').canReload, true)
  window.document.querySelector('input').focus()
  const actual = inspect(url, 'Preview target visible')
  assert.equal(actual.matchesText, true)
  assert.equal(actual.canReload, false)
  assert.equal(typeof actual.documentId, 'string')
  const field = window.document.querySelector('input')
  field.value = 'An unfinished edit'
  field.blur()
  assert.equal(inspect(url, 'Preview target visible').canReload, false)
})

test('checks the selected route and reports actual appearance without applying a style', async t => {
  const { window } = guest(t, '<button id="target" style="visibility:visible; padding:24px; color:#a855f7">Example</button>')
  if (window.document.readyState === 'loading') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
  const command = {
    type: 'checkStyles', selector: '#target', url: 'https://orders.example/pedidos',
    styles: { padding: '24px', color: '#a855f7' },
  }
  const check = overrides => window.verbooSidebarGuest({ ...command, ...overrides }, 0)
  assert.equal(check().status, 'verified')
  assert.equal(check({ url: 'https://orders.example/another' }).status, 'different-page')
  assert.equal(check({ selector: '#missing' }).status, 'target-unavailable')
  const mismatch = check({ styles: { padding: '48px' } })
  assert.equal(mismatch.status, 'style-mismatch')
  assert.equal(mismatch.actual.padding, '24px')
  assert.equal(window.document.querySelector('#target').style.padding, '24px')
})
