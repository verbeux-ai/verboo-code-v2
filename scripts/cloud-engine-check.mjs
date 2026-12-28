/**
 * Check that a running cloud engine serves a conversation and refuses to be changed.
 * Usage: node scripts/cloud-engine-check.mjs <URL that the engine printed> <projects folder>
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

const [address, projects] = process.argv.slice(2)
const { origin } = new URL(address)
const entered = await fetch(address, { redirect: 'manual' })
const cookie = entered.headers.getSetCookie().map(one => one.split(';')[0]).join('; ')

async function call(method, args) {
  const response = await fetch(`${origin}/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
    signal: AbortSignal.timeout(60_000),
  })
  // A Service that is not there answers 404, and one that is there refuses.
  if (response.status === 404) return { ok: false, error: { code: 'gateway/method-unavailable' } }
  assert.equal(response.status, 200, `${method} answered ${response.status}`)
  return (await response.json()).result
}

async function answer(method, args) {
  const result = await call(method, args)
  assert(result.ok, `${method}: ${JSON.stringify(result.error)}`)
  return result.value
}

for (const method of [
  'settings/describe', 'settings/update', 'credentials/describe', 'pluginManager/listBundles', 'pluginManager/installBundle',
  'dynamicCordisRunner/inventory', 'directoryPicker/list', 'verbooMcp/probe', 'verbooMcp/save',
]) {
  const result = await call(method, {})
  assert.equal(result.error?.code, 'gateway/method-unavailable', `${method} was not refused`)
}

// The agent of a conversation loads every plugin of its preset, so one that waits for a disabled service fails here.
const sessionId = `session-${randomUUID()}`
const directory = `${projects}/check-${randomUUID()}`
await answer('sessionTransfer/write', {
  sessionId,
  batch: { header: { version: 4, id: sessionId, createdAt: Date.now(), cwd: directory, isSeeded: false }, inheritedEventCount: 0, offset: 0, events: [], place: 'check' },
})
await answer('sessionTransfer/open', { sessionId, directory })
assert((await answer('commands/list', { agentId: sessionId })).length > 0, 'the conversation has no commands')

const bytes = Buffer.from(randomUUID())
const ref = { attachmentId: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, name: 'check.txt', bytes: bytes.length }
await answer('sessionTransfer/store', { ref, part: { offset: 0, data: bytes.toString('base64'), more: false } })
assert.deepEqual(await answer('sessionTransfer/missing', { refs: [ref] }), [], 'the attachment was not stored')

await answer('workspace/deleteSession', { request: { sessionId, stopActivity: true } })
console.log('The engine serves conversations and refuses to be changed.')
