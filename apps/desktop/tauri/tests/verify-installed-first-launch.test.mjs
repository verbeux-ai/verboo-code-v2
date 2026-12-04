import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { assertWindowsStartupPerformance, verifyInstalledFirstLaunch } from '../verify-installed-first-launch.mjs'

test('accepts the native product shell and waits for the owned process to close', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-native-launch-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pidFile = join(root, 'pid')
  const trace = await verifyInstalledFirstLaunch(process.execPath, {
    args: ['--eval', [
      "require('node:fs').writeFileSync(" + JSON.stringify(pidFile) + ', String(process.pid))',
      "console.error('Verboo Code: host_profile_ready')",
      "console.error('Verboo Code: native_client_ready')",
      'setInterval(() => {}, 1000)',
    ].join('\n')],
  })
  assert.deepEqual(trace.map(entry => entry.phase), ['host_profile_ready', 'native_client_ready'])
  const pid = Number(await readFile(pidFile, 'utf8'))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('closes the application process spawned by a Unix package wrapper', {
  skip: process.platform === 'win32',
}, async () => {
  const app = [
    "console.error('Verboo Code: native_client_ready')",
    'setInterval(() => {}, 1000)',
  ].join('\n')
  const trace = await verifyInstalledFirstLaunch(process.execPath, {
    args: ['--eval', [
      "const { spawn } = require('node:child_process')",
      'spawn(process.execPath, [' + JSON.stringify('--eval') + ', ' + JSON.stringify(app)
        + '], { stdio: ["ignore", "ignore", "inherit"] })',
    ].join('\n')],
  })
  assert.deepEqual(trace.map(entry => entry.phase), ['native_client_ready'])
})

test('launches through the canonical path when the installer directory is a symlink', {
  skip: process.platform === 'win32',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-native-launch-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const application = await realpath(process.execPath)
  const linkedDirectory = join(root, 'installer-directory')
  await symlink(dirname(application), linkedDirectory, 'dir')
  const trace = await verifyInstalledFirstLaunch(join(linkedDirectory, basename(application)), {
    args: ['--eval', [
      'if (process.argv0 !== ' + JSON.stringify(application) + ') process.exit(1)',
      "console.error('Verboo Code: native_client_ready')",
      'setInterval(() => {}, 1000)',
    ].join('\n')],
  })
  assert.deepEqual(trace.map(entry => entry.phase), ['native_client_ready'])
})

test('reports the cold startup failure and the last phase without copying stderr', async () => {
  await assert.rejects(verifyInstalledFirstLaunch(process.execPath, {
    args: ['--eval', [
      "console.error('Verboo Code: host_profile_starting')",
      "console.error('Verboo Code: host_ready_timeout opaque-diagnostic-text')",
      'setInterval(() => {}, 1000)',
    ].join('\n')],
  }), error => error.message.includes('host_ready_timeout')
    && error.message.includes('Last phase: host_profile_starting')
    && !error.message.includes('opaque-diagnostic-text'))
})

test('rejects a clean process exit after only the Host is ready', async () => {
  await assert.rejects(verifyInstalledFirstLaunch(process.execPath, {
    args: ['--eval', "console.error('Verboo Code: native_host_ready')"],
  }), /exited before readiness.*Last phase: native_host_ready/)
})

test('bounds a live launch that never reports the native shell', async () => {
  await assert.rejects(verifyInstalledFirstLaunch(process.execPath, {
    args: ['--eval', 'setInterval(() => {}, 1000)'],
    timeoutMs: 500,
  }), /did not reach native readiness on first launch/)
})


test('requires Windows Host and client readiness within their startup budgets', () => {
  const trace = (spawned, host, client) => [
    { phase: 'native_host_spawned', elapsedMs: spawned },
    { phase: 'native_host_ready', elapsedMs: host },
    { phase: 'native_client_ready', elapsedMs: client },
  ]
  assert.deepEqual(assertWindowsStartupPerformance(trace(4_000, 39_000, 45_000)),
    { hostReadyMs: 35_000, clientReadyMs: 45_000 })
  assert.throws(() => assertWindowsStartupPerformance(trace(4_000, 39_001, 45_000)), /Host 35001\/35000 ms/)
  assert.throws(() => assertWindowsStartupPerformance(trace(4_000, 39_000, 45_001)), /client 45001\/45000 ms/)
  assert.throws(() => assertWindowsStartupPerformance(trace(4_000, 3_000, 45_000)), /Incomplete/)
  assert.throws(() => assertWindowsStartupPerformance(trace(4_000, 39_000, 45_000).slice(1)), /Incomplete/)
})
