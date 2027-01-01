/** Run the shared profile under Node and expose readiness and bounded shutdown to the Tauri parent. */
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { delimiter, dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { prepareWindowsStartupFiles, readInstallationResolution } from './installation-resolution.mjs'

const [cliManifest] = process.argv.slice(2)
// The packaged runtime keeps the program that copies project files beside this module.
const cloudFiles = resolve(import.meta.dirname, process.platform === 'win32' ? 'verboo-files.exe' : 'verboo-files')
if (process.env.VERBOO_TAURI_CLOUD_FILES === undefined && existsSync(cloudFiles)) process.env.VERBOO_TAURI_CLOUD_FILES = cloudFiles
const protocol = 'VERBOO_HOST_V1\t'
let outputOpen = true
const send = (message) => { if (outputOpen) process.stdout.write(`${protocol}${JSON.stringify(message)}\n`) }
let application
let stopping
let readyContext
let finishStartupFileCapture
const startupFiles = new AbortController()
const quitReservations = new Map()
const sidebarRequests = new Map()
const computerRequests = new Map()

/** Warm the native WebView on the same loopback listener the profile will adopt. */
async function bindStartupSplash(require, signal) {
  const bundle = createRequire(require.resolve('@deepseek-ai/dsh-web-app/package.json'))
  const frontend = dirname(bundle.resolve('@deepseek-ai/dsh-web-frontend/package.json'))
  const splash = await readFile(resolve(frontend, 'dist/desktop-startup.html'), { signal })
  const serveSplash = (req, res) => {
    if (req.url !== '/desktop-startup.html' || (req.method !== 'GET' && req.method !== 'HEAD')) return false
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': splash.length, 'Cache-Control': 'no-store' })
    res.end(req.method === 'HEAD' ? undefined : splash)
    return true
  }
  const onRequest = (req, res) => {
    if (serveSplash(req, res)) return
    res.writeHead(404).end()
  }
  const server = createServer(onRequest)
  let taken = false
  const close = () => {
    server.close()
    server.closeAllConnections()
  }
  server.on('error', close)
  signal.addEventListener('abort', close, { once: true })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    signal.throwIfAborted()
    send({ type: 'startup-preview', origin: `http://127.0.0.1:${server.address().port}` })
  } catch (error) {
    signal.removeEventListener('abort', close)
    close()
    throw error
  }
  return {
    take() {
      if (taken || signal.aborted || !server.listening) return undefined
      taken = true
      signal.removeEventListener('abort', close)
      server.off('error', close)
      server.off('request', onRequest)
      return { server, serveSplash }
    },
  }
}

function requestSidebar(sessionId, command, signal) {
  signal.throwIfAborted()
  if (!outputOpen || stopping !== undefined || sidebarRequests.size >= 24) {
    throw new Error('The desktop browser is unavailable.')
  }
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const clean = () => {
      sidebarRequests.delete(id)
      signal.removeEventListener('abort', abort)
      clearTimeout(timeout)
    }
    const cancel = (reason) => {
      clean()
      send({ type: 'sidebar-cancel', id })
      reject(reason)
    }
    const abort = () => cancel(signal.reason)
    const timeout = setTimeout(() => cancel(new Error(command.type === 'act'
      ? 'The sidebar action outcome is unknown. Observe the tab before acting again.'
      : 'The sidebar browser did not respond. Open the conversation and browser tab to continue.')), 15_000)
    signal.addEventListener('abort', abort, { once: true })
    sidebarRequests.set(id, result => { clean(); resolve(result) })
    send({ type: 'sidebar-request', id, sessionId, command })
  })
}

/** Run one native operation. A cancelled one settles only after the desktop released what it held. */
function requestComputer(sessionId, command, signal) {
  signal.throwIfAborted()
  if (!outputOpen || stopping !== undefined || computerRequests.size >= 24) {
    throw new Error('Computer control is unavailable.')
  }
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const settle = (finish) => {
      computerRequests.delete(id)
      signal.removeEventListener('abort', abort)
      clearTimeout(timeout)
      finish()
    }
    const cancel = () => { send({ type: 'computer-cancel', id }) }
    const abort = () => { cancel() }
    // A wait for the user ends by itself after ten minutes.
    const timeout = setTimeout(() => {
      cancel()
      settle(() => { reject(new Error('The desktop did not answer. Take a screenshot before acting again.')) })
    }, command.type === 'wait' ? 660_000 : 60_000)
    signal.addEventListener('abort', abort, { once: true })
    computerRequests.set(id, (result) => { settle(() => { signal.aborted ? reject(signal.reason) : resolve(result) }) })
    send({ type: 'computer-request', id, sessionId, command })
  })
}

/** Dispose the profile before the parent terminates Node; repeated requests share the same shutdown. */
function stop() {
  startupFiles.abort()
  stopping ??= (async () => {
    const running = await application?.catch(() => undefined)
    await running?.shutdown.shutdown(0)
    send({ type: 'stopped' })
    input.close()
    process.stdin.destroy()
  })()
  return stopping
}

const input = createInterface({ input: process.stdin })
process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') { process.exitCode = 1 }
  outputOpen = false
  void stop()
})
input.on('line', (line) => {
  let request
  try { request = JSON.parse(line) } catch (error) {
    // A malformed parent message cannot become a command.
    send({ type: 'invalid-command' })
    return
  }
  if (request?.type === 'sidebar-reply') {
    if (typeof request.id === 'string' && Object.hasOwn(request, 'result')) {
      sidebarRequests.get(request.id)?.(request.result)
    }
    return
  }
  if (request?.type === 'computer-reply') {
    if (typeof request.id === 'string' && Object.hasOwn(request, 'result')) {
      computerRequests.get(request.id)?.(request.result)
    }
    return
  }
  if (request?.type === 'shutdown') { void stop(); return }
  if (typeof request?.type !== 'string' || !request.type.startsWith('quit-')) return
  if (!Number.isSafeInteger(request.requestId) || request.requestId < 1) return
  const reply = (kind, lease) => send({ type: 'quit-response', requestId: request.requestId, kind,
    ...(lease === undefined ? {} : { lease }) })
  const admission = readyContext?.agents?.exitAdmission
  if (admission === undefined || stopping !== undefined) {
    reply(admission === undefined && stopping === undefined && request.type === 'quit-cancel' ? 'cancelled' : 'unknown')
    return
  }
  try {
    if (request.type === 'quit-reserve') {
      const result = admission.tryReserve()
      if (result.kind === 'reserved') { quitReservations.set(request.requestId, result.id); reply('reserved', result.id) }
      else reply(result.kind === 'busy' ? 'busy' : 'unknown')
      return
    }
    if (request.type === 'quit-cancel' && Number.isSafeInteger(request.reservationRequestId)) {
      const lease = quitReservations.get(request.reservationRequestId)
      if (lease !== undefined) { admission.cancel(lease); quitReservations.delete(request.reservationRequestId) }
      reply('cancelled')
      return
    }
    if (!Number.isSafeInteger(request.lease) || request.lease < 1) { reply('unknown'); return }
    if (request.type === 'quit-cancel') {
      admission.cancel(request.lease)
      for (const [id, lease] of quitReservations) if (lease === request.lease) quitReservations.delete(id)
      reply('cancelled')
    } else if (request.type === 'quit-commit') {
      reply(admission.commit(request.lease) ? 'committed' : 'rejected')
    } else if (request.type === 'quit-finalize') {
      const finalized = admission.finalize(request.lease, () => {
        quitReservations.clear()
        // The ACK precedes shutdown, and the admission gate remains closed.
        reply('finalized')
        void stop()
      })
      if (!finalized) reply('rejected')
    } else reply('unknown')
  } catch (_error) { reply('unknown') }
})
input.once('close', () => { void stop() })

async function boot() {
  console.error('Verboo Code: host_runtime_starting')
  if (cliManifest === undefined) throw new Error('missing-cli-manifest')
  // createRequire accepts nonexistent paths and NODE_PATH can otherwise select an unrelated CLI.
  if (!(await stat(cliManifest)).isFile()) throw new Error('invalid-cli-manifest')
  const require = createRequire(pathToFileURL(cliManifest))
  const preview = process.platform === 'win32' && process.env.VERBOO_TAURI_EARLY_SPLASH === '1'
    ? bindStartupSplash(require, startupFiles.signal).catch(() => undefined)
    : undefined
  if (process.platform === 'win32') {
    finishStartupFileCapture = await prepareWindowsStartupFiles(
      process.env.VERBOO_TAURI_CAPTURE_STARTUP_FILES === '1', startupFiles.signal,
    )
  }
  const { runProfile } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh/profile-boot')).href)
  const { loadLayeredEnv } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  const managerManifest = require.resolve('pnpm')
  const manager = require('pnpm')
  const managerEntry = resolve(dirname(managerManifest), manager.bin.pnpm)
  const desktopStartupHttp = await preview
  console.error('Verboo Code: host_profile_starting')
  return runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'verboo',
    patchFiles: [fileURLToPath(new URL('./desktop.patch.yml', import.meta.url))],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    installationEntries: await readInstallationResolution(cliManifest),
    ...(desktopStartupHttp !== undefined ? {
      configureHostContext(context) {
        context.provide('desktopStartupHttp', desktopStartupHttp)
      },
    } : {}),
    packageManager: {
      command: process.execPath,
      args: [managerEntry],
      env: { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` },
    },
  })
}

application = boot()
try {
  const { ctx } = await application
  console.error('Verboo Code: host_profile_ready')
  startupFiles.abort()
  if (finishStartupFileCapture !== undefined) await finishStartupFileCapture()
  if (stopping !== undefined || input.closed) {
    await stop()
  } else {
    readyContext = ctx
    if (process.env.VERBOO_TAURI_SIDEBAR_AGENT === '1') {
      ctx.reflect.provide('desktopSidebarBrowser', { request: requestSidebar })
    }
    if (process.env.VERBOO_TAURI_COMPUTER_USE === '1') {
      ctx.reflect.provide('desktopComputer', { request: requestComputer })
    }
    const url = ctx.connection.authenticatedUrl(`${ctx.webServer.protocol}//127.0.0.1:${ctx.webServer.port}`)
    send({ type: 'ready', url, computerUseProvider: ctx.computerUse?.providerName })
  }
} catch (error) {
  startupFiles.abort()
  // The parent displays its own localized failure; diagnostic payloads never contain configuration or credentials.
  send({ type: 'fatal', code: 'host_boot_failed' })
  const names = error instanceof Error ? [...new Set(error.message.match(/@deepseek-ai\/[a-z0-9-]+/g) ?? [])].slice(0, 5) : []
  console.error('Verboo Code: host_boot_failed', error instanceof Error ? error.name : 'Error', ...names)
  input.close()
  process.exitCode = 1
}
