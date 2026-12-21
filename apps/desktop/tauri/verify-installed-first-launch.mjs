/** Observe one start of the installed native executable and terminate its owned process tree. */
import { execFile, spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const phases = new Set([
  'native_host_spawned', 'host_runtime_starting', 'host_profile_starting', 'host_profile_mounting',
  'host_profile_ready', 'native_host_ready', 'native_bridge_ready',
  'native_page_loaded', 'native_client_ready', 'host_shutdown_complete',
])
const startupFailures = new Set([
  'runtime_artifact_missing', 'runtime_config_unreadable', 'runtime_config_invalid',
  'host_home_unavailable', 'host_spawn_failed', 'host_ready_timeout',
  'host_exited_before_ready', 'host_boot_failed', 'host_disconnected', 'host_url_invalid',
  'desktop_authentication_failed', 'desktop_navigation_failed',
  'update_lock_unavailable', 'update_recovery_unavailable',
])

async function closeWindowsWindow(pid) {
  const command = [
    '$app = Get-Process -Id ([int]$env:VERBOO_SMOKE_PID) -ErrorAction SilentlyContinue',
    'if ($null -eq $app) { exit 0 }',
    'if (!$app.CloseMainWindow()) { exit 2 }',
    'if (!$app.WaitForExit(15000)) { exit 3 }',
  ].join('\n')
  try {
    await execute('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
      env: { ...process.env, VERBOO_SMOKE_PID: String(pid) },
      timeout: 20_000,
    })
    return true
  } catch (error) {
    if (error.code === 2 || error.code === 3) return false
    throw error
  }
}

async function stop(child, closed, verifyExitCode) {
  let closedWindow = false
  if (child.pid !== undefined) {
    if (process.platform === 'win32' && child.exitCode === null && child.signalCode === null) {
      // WebView can own protected descendants that taskkill cannot terminate on Windows ARM.
      try {
        closedWindow = await closeWindowsWindow(child.pid)
      } finally {
        if (!closedWindow && child.exitCode === null && child.signalCode === null) {
          await execute('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 10_000 })
        }
      }
    } else if (process.platform !== 'win32') {
      // An extracted AppImage may launch a child that outlives its wrapper.
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  }
  let timer
  try {
    const { code } = await Promise.race([
      closed,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Installed app did not stop after the startup check')), 10_000)
      }),
    ])
    if (closedWindow && verifyExitCode && code !== 0) {
      throw new Error('Installed app did not close cleanly after readiness (' + code + ')')
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Wait for the first mounted native product shell. Only fixed phase and failure codes enter CI logs.
 * @param {string} executable Absolute path to the installed application.
 * @param {{ args?: string[], timeoutMs?: number }} [options] Child arguments and deadline for subprocess fixtures.
 * @returns {Promise<Array<{ phase: string, elapsedMs: number }>>} Observed startup phases in order.
 */
export async function verifyInstalledFirstLaunch(executable, { args = [], timeoutMs = 90_000 } = {}) {
  // Tauri requires a canonical executable path on macOS, including when the
  // signed application was extracted under the system's temporary directory.
  const application = await realpath(executable)
  // The outer deadline also covers native window creation before the Host's 60-second deadline.
  const start = performance.now()
  const trace = []
  const child = spawn(application, args, {
    cwd: dirname(application), stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32',
  })
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
  const ready = Promise.withResolvers()
  child.once('error', ready.reject)
  child.once('close', (code, signal) => ready.reject(new Error('Installed app exited before readiness (' + (code ?? signal) + ')')))
  const lines = createInterface({ input: child.stderr, crlfDelay: Infinity })
  lines.on('line', line => {
    const code = /^Verboo Code: ([a-z_]+)(?:\s|$)/.exec(line)?.[1]
    if (startupFailures.has(code)) ready.reject(new Error('Installed app reported ' + code))
    if (!phases.has(code)) return
    trace.push({ phase: code, elapsedMs: Math.round(performance.now() - start) })
    if (code === 'native_client_ready') ready.resolve()
  })
  const timer = setTimeout(() => ready.reject(new Error('Installed app did not reach native readiness on first launch')), timeoutMs)
  let failure
  try {
    await ready.promise
  } catch (error) {
    const lastPhase = trace.at(-1)?.phase ?? 'no startup marker'
    const timings = trace.map(event => event.phase + '=' + event.elapsedMs + 'ms').join(', ')
    failure = new Error(error.message + '. Last phase: ' + lastPhase + '. Startup timings: ' + timings, { cause: error })
  } finally {
    clearTimeout(timer)
    try {
      await stop(child, closed, failure === undefined)
    } catch (error) {
      throw new AggregateError(failure ? [failure, error] : [error], 'Could not verify and stop the installed app')
    } finally {
      lines.close()
    }
  }
  if (failure) throw failure
  return trace
}

/** Check the Windows startup budgets on a trace from one cold launch. */
export function assertWindowsStartupPerformance(trace) {
  const elapsed = phase => trace.find(entry => entry.phase === phase)?.elapsedMs
  const spawned = elapsed('native_host_spawned')
  const hostReady = elapsed('native_host_ready')
  const clientReadyMs = elapsed('native_client_ready')
  const hostReadyMs = hostReady - spawned
  if (!Number.isFinite(hostReadyMs) || hostReadyMs < 0
    || !Number.isFinite(clientReadyMs) || clientReadyMs < hostReady || spawned < 0) {
    throw new Error('Incomplete Windows startup performance trace')
  }
  if (hostReadyMs > 35_000 || clientReadyMs > 45_000) {
    throw new Error(`Windows startup exceeded its budget (Host ${hostReadyMs}/35000 ms, client ${clientReadyMs}/45000 ms)`)
  }
  return { hostReadyMs, clientReadyMs }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const checkPerformance = args[0] === '--windows-performance'
  if (checkPerformance) args.shift()
  if (args.length !== 1) throw new Error('Provide exactly one path to the installed executable')
  const trace = await verifyInstalledFirstLaunch(resolve(args[0]))
  for (const { phase, elapsedMs } of trace) console.log('Desktop first launch: ' + phase + ' at ' + elapsedMs + ' ms')
  if (checkPerformance) assertWindowsStartupPerformance(trace)
}
