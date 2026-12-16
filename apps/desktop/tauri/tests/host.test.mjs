/** Real-profile integration coverage for the Tauri-owned Node process. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveWindowsKeyring } from '../prepare-runtime.mjs'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const host = process.env.VERBOO_TEST_HOST_MODULE ?? join(repository, 'apps/desktop/tauri/host.mjs')
const manifest = process.env.VERBOO_TEST_CLI_MANIFEST ?? join(repository, 'apps/cli/package.json')
const prefix = 'VERBOO_HOST_V1\t'

async function start(t, cli = manifest, profilePatch) {
  const home = await mkdtemp(join(tmpdir(), 'verboo-tauri-host-'))
  if (profilePatch !== undefined) await writeFile(join(home, 'cordis.patch.yml'), profilePatch)
  const probe = pathToFileURL(fileURLToPath(new URL('./fixtures/browser-opener-probe.mjs', import.meta.url))).href
  const child = spawn(process.execPath, ['--import', probe, host, cli], {
    cwd: repository,
    env: { ...process.env, DSH_HOME: home, VERBOO_TAURI_COMPUTER_USE: '1', VERBOO_TAURI_SIDEBAR_AGENT: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const events = []
  const waiters = []
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (!line.startsWith(prefix)) return
    const event = JSON.parse(line.slice(prefix.length))
    events.push(event)
    for (const waiter of waiters) waiter(event)
  })
  // Drain plugin diagnostics without ever printing configuration or a bootstrap URL.
  const diagnostics = createInterface({ input: child.stderr })
  const browserRequests = []
  diagnostics.on('line', line => {
    if (line.startsWith('Verboo Code: host_boot_failed')) t.diagnostic(line)
    if (line === 'VERBOO_TEST_BROWSER_HANDOFF') browserRequests.push(line)
  })
  const exit = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null) { child.kill('SIGTERM'); await exit }
    lines.close()
    diagnostics.close()
    await rm(home, { recursive: true, force: true })
  })
  const event = (type, predicate = () => true) => {
    const present = events.find(event => event.type === type && predicate(event))
    if (present !== undefined) return Promise.resolve(present)
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error(`Host did not emit ${type}`)), 30_000)
      waiters.push((event) => {
        if (event.type === type && predicate(event)) { clearTimeout(deadline); resolve(event) }
      })
      exit.then(() => { clearTimeout(deadline); reject(new Error(`Host exited before ${type}`)) })
    })
  }
  return { child, event, exit, events, browserRequests, home }
}

test('the packaged Windows runtime carries the CRT and loads the sign-in credential store', {
  skip: process.platform !== 'win32' || process.env.VERBOO_TEST_CLI_MANIFEST === undefined,
}, async () => {
  const binding = resolveWindowsKeyring(manifest)
  const dll = await readFile(join(dirname(binding), 'vcruntime140.dll'))
  assert.equal(dll.toString('ascii', 0, 2), 'MZ')
  const { AsyncEntry } = createRequire(import.meta.url)(binding)
  const entry = new AsyncEntry('Verboo Code packaging smoke', 'runtime-load')
  await entry.getSecret()
})

test('the startup source archive relocates and gives ordinary module loading back control after readiness', async (t) => {
  const stage = await mkdtemp(join(tmpdir(), 'verboo-startup-source-'))
  const relocated = stage + '-relocated'
  t.after(async () => {
    await rm(stage, { recursive: true, force: true })
    await rm(relocated, { recursive: true, force: true })
  })
  const helper = 'installation-resolution.mjs'
  await copyFile(new URL('../' + helper, import.meta.url), join(stage, helper))
  await writeFile(join(stage, 'entry.mjs'), 'export const value = "packaged"')
  const capture = await import(pathToFileURL(join(stage, helper)).href)
  const record = await capture.prepareWindowsStartupFiles(true, new AbortController().signal)
  assert.equal(typeof record, 'function')
  await import(pathToFileURL(join(stage, 'entry.mjs')).href)
  await record()

  await rename(stage, relocated)
  await writeFile(join(relocated, 'entry.mjs'), 'export const value = "disk"')
  await writeFile(join(relocated, 'extension.mjs'), 'export const value = "extension"')
  const load = await import(pathToFileURL(join(relocated, helper)).href)
  const abort = new AbortController()
  t.after(() => { abort.abort() })
  await load.prepareWindowsStartupFiles(false, abort.signal)
  const entry = pathToFileURL(join(relocated, 'entry.mjs')).href
  assert.equal((await import(entry)).value, 'packaged')
  assert.equal((await import(pathToFileURL(join(relocated, 'extension.mjs')).href)).value, 'extension')
  abort.abort()
  assert.equal((await import(entry + '?after')).value, 'disk')
})

test('replays packaged module resolution and untyped CommonJS sources after relocation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-startup-resolution-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stage = join(root, 'stage')
  const relocated = join(root, 'relocated')
  const plugin = join('application', 'node_modules', 'conditional')
  const helper = 'installation-resolution.mjs'
  const writeExports = (dir, esm, cjs) => writeFile(join(dir, plugin, 'package.json'),
    JSON.stringify({ name: 'conditional', exports: { import: esm, require: cjs } }))
  await mkdir(join(stage, plugin), { recursive: true })
  await copyFile(new URL('../' + helper, import.meta.url), join(stage, helper))
  await writeExports(stage, './import.mjs', './require.js')
  await writeFile(join(stage, plugin, 'import.mjs'), 'export default "packaged import"')
  await writeFile(join(stage, plugin, 'require.js'), 'module.exports = require("./value.json").value')
  await writeFile(join(stage, plugin, 'value.json'), '{"value":"packaged require"}')
  const relativeEntry = join('application', 'entry.mjs')
  await writeFile(join(stage, relativeEntry), [
    'import { createRequire } from "node:module"',
    'import chosen from "conditional"',
    'export default [chosen, createRequire(import.meta.url)("conditional")]',
  ].join('\n'))
  const capture = await import(pathToFileURL(join(stage, helper)).href)
  const record = await capture.prepareWindowsStartupFiles(true, new AbortController().signal)
  assert.deepEqual((await import(pathToFileURL(join(stage, relativeEntry)).href)).default,
    ['packaged import', 'packaged require'])
  await record()
  const archive = JSON.parse(gunzipSync(await readFile(join(stage, 'startup-sources.json.gz'))))
  assert.ok(archive.sources.some(([path, format]) => path.endsWith('/require.js') && format === null))
  assert.ok(archive.sources.some(([path, format]) => path.endsWith('/value.json') && (format === null || format === 'json')))

  await rename(stage, relocated)
  await writeExports(relocated, './disk.mjs', './disk.cjs')
  await writeFile(join(relocated, plugin, 'disk.mjs'), 'export default "disk import"')
  await writeFile(join(relocated, plugin, 'disk.cjs'), 'module.exports = "disk require"')
  await rm(join(relocated, plugin, 'require.js'))
  await rm(join(relocated, plugin, 'value.json'))
  const external = join(root, 'extension.mjs')
  await writeFile(external, 'export default "external plugin"')
  const load = await import(pathToFileURL(join(relocated, helper)).href)
  const abort = new AbortController()
  t.after(() => { abort.abort() })
  await load.prepareWindowsStartupFiles(false, abort.signal)
  assert.deepEqual((await import(pathToFileURL(join(relocated, relativeEntry)).href)).default,
    ['packaged import', 'packaged require'])
  assert.equal((await import(pathToFileURL(external).href)).default, 'external plugin')
  abort.abort()
  const laterEntry = join(relocated, 'application', 'later.mjs')
  await writeFile(laterEntry, 'export { default } from "conditional"')
  assert.equal((await import(pathToFileURL(laterEntry).href)).default, 'disk import')
})

test('idle exit admission can be cancelled without terminating the Host', { timeout: 45_000 }, async (t) => {
  const { child, event, exit } = await start(t)
  await event('ready')
  child.stdin.write('{"type":"quit-reserve","requestId":1}\n')
  const reservation = await event('quit-response', event => event.requestId === 1)
  assert.equal(reservation.kind, 'reserved', 'a fully initialized empty Host must prove idle')
  assert.ok(Number.isSafeInteger(reservation.lease))
  child.stdin.write(`${JSON.stringify({ type: 'quit-commit', requestId: 2, lease: reservation.lease })}\n`)
  assert.equal((await event('quit-response', event => event.requestId === 2)).kind, 'committed')
  child.stdin.write(`${JSON.stringify({ type: 'quit-cancel', requestId: 3, lease: reservation.lease })}\n`)
  assert.equal((await event('quit-response', event => event.requestId === 3)).kind, 'cancelled')
  assert.equal(child.exitCode, null)
  child.stdin.write('{"type":"shutdown"}\n')
  assert.equal((await exit)[0], 0)
})

test('committed idle exit stops the real Host with saved context waiting for a turn', { timeout: 45_000 }, async (t) => {
  const fixture = new URL('./fixtures/idle-queued-context.mjs', import.meta.url)
  const patch = `- insert:\n    - id: idle-context-fixture\n      name: ${JSON.stringify(fixture.href)}\n`
  const { child, event, exit, events, home } = await start(t, manifest, patch)
  await event('ready')
  assert.equal(await readFile(join(home, 'idle-context-ready'), 'utf8'), 'ready')
  child.stdin.write('{"type":"quit-reserve","requestId":1}\n')
  const reservation = await event('quit-response', event => event.requestId === 1)
  assert.equal(reservation.kind, 'reserved')
  child.stdin.write(`${JSON.stringify({ type: 'quit-commit', requestId: 2, lease: reservation.lease })}\n`)
  assert.equal((await event('quit-response', event => event.requestId === 2)).kind, 'committed')
  child.stdin.write(`${JSON.stringify({ type: 'quit-finalize', requestId: 3, lease: reservation.lease })}\n`)
  assert.equal((await event('quit-response', event => event.requestId === 3)).kind, 'finalized')
  assert.equal((await exit)[0], 0)
  assert.equal(await readFile(join(home, 'idle-context-after-stop'), 'utf8'), '1')
  assert.equal(events.filter(event => event.type === 'stopped').length, 1)
})

test('keeps chat in the native window even when a user patch enables browser startup', { timeout: 45_000 }, async (t) => {
  const patch = '- id: web-runtime\n  config:\n    openBrowser: true\n    printUrl: false\n    surfaceContext: true\n'
  const { child, event, exit, browserRequests } = await start(t, manifest, patch)
  const { url } = await event('ready')
  const response = await fetch(new URL(url).origin)
  assert.equal(response.status, 401)
  child.stdin.write('{"type":"shutdown"}\n')
  assert.equal((await exit)[0], 0)
  assert.deepEqual(browserRequests, [], 'desktop startup must never hand the chat to the system browser')
})

test('serves authenticated application assets and disposes the same Host after repeated shutdown', { timeout: 45_000 }, async (t) => {
  const { child, event, exit, events, browserRequests } = await start(t)
  const { url, computerUseProvider } = await event('ready')
  if (process.env.VERBOO_TEST_CLI_MANIFEST !== undefined)
    assert.equal(computerUseProvider, 'cua-driver-native', 'the packaged Host must register Desktop Computer Use')
  const origin = new URL(url).origin
  const unauthorized = await fetch(origin)
  assert.equal(unauthorized.status, 401)
  const startup = await fetch(new URL('/desktop-startup.html', origin))
  assert.equal(startup.status, 200)
  const startupHtml = await startup.text()
  const bundledStartup = await readFile(new URL('../ui/index.html', import.meta.url), 'utf8')
  assert.equal(startupHtml, bundledStartup)
  assert.match(startupHtml, /class="verboo-startup-symbol"[^>]*>∞<\/span>/)
  const bootstrap = await fetch(url, { redirect: 'manual' })
  const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie, 'the owned WebView must receive an authentication cookie')
  const page = await fetch(origin, { headers: { cookie } })
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /<div id="root">/)
  assert.match(html, /class="verboo-startup-symbol">∞<\/span>/)
  const getStartupStyle = (document) => document.match(/<style id="verboo-startup-style">([\s\S]*?)<\/style>/)?.[1]?.trim()
  const startupStyle = getStartupStyle(startupHtml)
  assert.ok(startupStyle?.includes('prefers-reduced-motion'))
  assert.equal(getStartupStyle(html), startupStyle)
  const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(match => match[1])
  assert.ok(assets.some(asset => asset.endsWith('.js')), 'the loaded document must have a JavaScript entry')
  assert.ok(assets.some(asset => asset.endsWith('.css')), 'the loaded document must have a stylesheet')
  for (const asset of assets) {
    const response = await fetch(new URL(asset, origin), { headers: { cookie } })
    assert.equal(response.status, 200)
    await response.arrayBuffer()
  }
  child.stdin.write('{"type":"shutdown"}\n{"type":"shutdown"}\n')
  const [code] = await exit
  assert.equal(code, 0)
  assert.equal(events.filter(event => event.type === 'stopped').length, 1)
  assert.deepEqual(browserRequests, [], 'normal desktop startup must keep the chat in its native window')
  await assert.rejects(fetch(origin))
  const observation = {
    authenticationRequired: unauthorized.status,
    authenticatedPage: page.status,
    shutdownExit: code,
    events: events.map(event => event.type),
  }
  const expected = JSON.parse(await readFile(new URL('./host.expected.json', import.meta.url), 'utf8'))
  assert.deepEqual(observation, expected)
})

test('parent disconnection during startup leaves no Host process', { timeout: 30_000 }, async (t) => {
  const { child, exit } = await start(t)
  child.stdin.end()
  const [code] = await exit
  assert.equal(code, 0)
})

test('parent disconnection after readiness closes pipes and disposes the Host', { timeout: 30_000 }, async (t) => {
  const { child, event, exit } = await start(t)
  const { url } = await event('ready')
  child.stdout.destroy()
  child.stdin.end()
  const [code] = await exit
  assert.equal(code, 0)
  await assert.rejects(fetch(new URL(url).origin))
})

test('failed startup reports a fixed code and exits unsuccessfully', { timeout: 10_000 }, async (t) => {
  const { event, exit } = await start(t, join(repository, 'missing-tauri-runtime/package.json'))
  const failure = await event('fatal')
  const [code] = await exit
  assert.deepEqual(failure, { type: 'fatal', code: 'host_boot_failed' })
  assert.equal(code, 1)
})

test('malformed input cannot stop the live Host', { timeout: 45_000 }, async (t) => {
  const { child, event, exit } = await start(t)
  await event('ready')
  child.stdin.write('not json\n')
  assert.deepEqual(await event('invalid-command'), { type: 'invalid-command' })
  assert.equal(child.exitCode, null)
  child.stdin.write('{"type":"shutdown"}\n')
  assert.equal((await exit)[0], 0)
})
