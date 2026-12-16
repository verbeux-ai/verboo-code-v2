import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { beforeEach } from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'

const html = await readFile(new URL('../ui/support-chat.html', import.meta.url), 'utf8')
const script = await readFile(new URL('../ui/support-chat.js', import.meta.url), 'utf8')

beforeEach(t => t.mock.timers.enable({ apis: ['setTimeout'] }))

function fixture(t, show = true) {
  const dom = new JSDOM(html, { url: 'http://tauri.localhost/support-chat.html' })
  t.after(() => dom.window.close())
  const { document, Event } = dom.window
  const calls = []
  const routes = []
  const handlers = new Map()
  const operation = 'fixture-operation'
  const window = {
    Event,
    location: { assign: path => routes.push(path) },
    Quackback(command, ...args) {
      if (command === 'on') handlers.set(args[0], args[1])
      else calls.push([command, ...args])
    },
  }
  runInNewContext(script, {
    window, document, Number,
    setTimeout, clearTimeout,
  })
  window.startVerbooSupportChat({ operation, ssoToken: 'header.payload.signature', loading: 'Opening chat', unavailable: 'Chat unavailable' }, show)
  const sdk = document.querySelector('script[src^="https:"]')
  return { window, sdk, calls, handlers, routes, status: document.querySelector('#status') }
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


test('observes unread replies without opening the chat window', t => {
  const { sdk, calls, handlers, routes, window } = fixture(t, false)
  sdk.dispatchEvent(new window.Event('load'))
  handlers.get('unread')({ messages: 8 })
  assert.deepEqual(routes, [])
  handlers.get('identify')({ success: true, anonymous: false, user: { id: 'fixture' } })
  assert.deepEqual(calls.map(call => call[0]), ['init'])
  handlers.get('unread')({ messages: 2 })
  handlers.get('message')({ conversationId: 'private-thread', preview: 'Private reply text' })
  t.mock.timers.tick(25)
  assert.deepEqual(routes, ['/support-chat/event/fixture-operation/activity/2/1'])

  window.showVerbooSupportChat('header.payload.replacement')
  assert.deepEqual(calls.map(call => call[0]), ['init', 'open'])
  assert.equal(calls[1][1].view, 'messages')
  assert.equal(calls[1][1].conversationId, 'private-thread')
  handlers.get('close')()
  assert.equal(routes.at(-1), '/support-chat/event/fixture-operation/hide')
})

test('opens a confirmed welcome when the widget did not announce a new reply', t => {
  const { sdk, calls, handlers, routes, window } = fixture(t, false)
  sdk.dispatchEvent(new window.Event('load'))
  handlers.get('identify')({ success: true, anonymous: false, user: { id: 'fixture' } })
  t.mock.timers.tick(25)
  assert.deepEqual(routes, ['/support-chat/event/fixture-operation/activity/0/0'])

  const conversation = 'conversation_01h455vb4pex5vsknk084sn02q'
  window.showVerbooSupportChat('header.payload.replacement', conversation)
  assert.equal(calls[1][0], 'open')
  assert.equal(calls[1][1].view, 'messages')
  assert.equal(calls[1][1].conversationId, conversation)
})
