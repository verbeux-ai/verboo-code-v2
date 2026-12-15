import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const html = await readFile(new URL('../ui/support-chat.html', import.meta.url), 'utf8')
const script = await readFile(new URL('../ui/support-chat.js', import.meta.url), 'utf8')

function fixture(t) {
  const dom = new JSDOM(html, { url: 'http://tauri.localhost/support-chat.html', runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const { window } = dom
  const calls = []
  const handlers = new Map()
  window.Quackback = (command, ...args) => {
    if (command === 'on') handlers.set(args[0], args[1])
    else calls.push([command, ...args])
  }
  window.eval(script)
  window.startVerbooSupportChat({ ssoToken: 'header.payload.signature', loading: 'Opening chat', unavailable: 'Chat unavailable' })
  const sdk = window.document.querySelector('script[src^="https:"]')
  return { window, sdk, calls, handlers, status: window.document.querySelector('#status') }
}

test('opens the real chat view only after the isolated widget confirms the signed identity', t => {
  const { sdk, calls, handlers, status, window } = fixture(t)
  assert.equal(sdk.src, 'https://verboo.quackback.io/api/widget/sdk.js')
  assert.equal(window.startVerbooSupportChat, undefined)
  assert.equal(status.textContent, 'Opening chat')
  sdk.dispatchEvent(new window.Event('load'))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'init')
  assert.equal(calls[0][1].identity.ssoToken, 'header.payload.signature')
  assert.equal(calls[0][1].tracking, false)
  assert.equal(calls[0][1].launcher, false)
  assert.equal(calls[0][1].locale, 'en')

  handlers.get('identify')({ success: true, anonymous: false, user: { id: 'fixture' } })
  assert.equal(status.hidden, true)
  assert.equal(calls[1][0], 'open')
  assert.equal(calls[1][1].view, 'chat')
})

test('keeps the chat closed when identity is rejected or the SDK does not load', t => {
  const rejected = fixture(t)
  rejected.sdk.dispatchEvent(new rejected.window.Event('load'))
  rejected.handlers.get('identify')({ success: false, anonymous: false, user: null })
  assert.equal(rejected.status.textContent, 'Chat unavailable')
  assert.deepEqual(rejected.calls.map(call => call[0]), ['init'])
  const unavailable = fixture(t)
  unavailable.sdk.dispatchEvent(new unavailable.window.Event('error'))
  assert.equal(unavailable.status.textContent, 'Chat unavailable')
  assert.deepEqual(unavailable.calls, [])
})
