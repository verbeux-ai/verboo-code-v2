import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'

assert.equal(process.platform, 'win32')
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'requires a disposable Windows runner')
const scenario = process.argv[2]
assert.ok(['normal', 'interrupted-installer'].includes(scenario))
const repo = 'verbeux-ai/verboo-code-v2'
const buildConfig = JSON.parse(process.env.TAURI_CONFIG)
const baseline = buildConfig.version
const [feedUrl] = buildConfig.plugins.updater.endpoints
const target = process.env.QA_TARGET_VERSION
const installerName = `Verboo-Code-v2-${baseline}-Windows-x64-Setup.exe`
const appDir = join(process.env.LOCALAPPDATA, 'Verboo Code')
const app = join(appDir, 'verboo-code-desktop.exe')
const profile = join(process.env.APPDATA, 'ai.verbeux.verboo-code')
const marker = join(profile, 'update-recovery-failed')
const applied = join(profile, 'update-applied')
const cache = join(process.env.LOCALAPPDATA, 'ai.verbeux.verboo-code', 'pending-update', 'package')
const work = await mkdtemp(join(process.env.RUNNER_TEMP, 'verboo-relaunch-'))
const execute = promisify(execFile)
const appEnv = { ...process.env }
delete appEnv.GH_TOKEN
delete appEnv.GITHUB_TOKEN
const psPrefix = ['-NoProfile', '-NonInteractive', '-Command']
const powershell = (script, env = {}) => execute('pwsh.exe', [...psPrefix, script], {
  env: { ...appEnv, ...env }, timeout: 25_000,
})
const triggerText = 'Start native update QA'
const waitNotice = 'An update may be in progress|Uma atualização pode estar em andamento'
const signIn = '(Sign in|Continue) with Verboo|(Entrar|Continuar) com Verboo'

async function until(label, check, timeout = 150_000) {
  const deadline = Date.now() + timeout
  let detail
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      detail = error.message
    }
    await pause(300)
  }
  throw new Error(`${label} timed out${detail ? ` (${detail})` : ''}`)
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function start(file, args = [], extra = {}) {
  const child = spawn(file, args, { stdio: 'inherit', env: appEnv, ...extra })
  const finished = once(child, 'exit').then(([code, signal]) => ({ code, signal }))
  finished.catch(() => {})
  return { child, finished }
}

async function version() {
  const key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Verboo Code'
  const { stdout } = await powershell(`(Get-ItemProperty -LiteralPath '${key}').DisplayVersion`)
  return stdout.trim()
}

async function installerProcess() {
  const { stdout } = await powershell(`
    Get-Process -Name ('*' + $env:QA_TARGET + '-installer') -ErrorAction SilentlyContinue |
      Select-Object -First 1 Id,MainWindowTitle | ConvertTo-Json -Compress
  `, { QA_TARGET: target })
  return stdout.trim() ? JSON.parse(stdout) : undefined
}

async function watchForInstaller() {
  const ready = join(work, 'installer-watcher-ready')
  const result = join(work, 'suspended-installer')
  const worker = start('pwsh.exe', [...psPrefix, `
    $ErrorActionPreference = 'Stop'
    Add-Type -TypeDefinition @'
    using System;
    using System.Runtime.InteropServices;
    public static class UpdateQa {
      [DllImport("ntdll.dll")]
      public static extern int NtSuspendProcess(IntPtr processHandle);
    }
'@
    Set-Content -LiteralPath $env:QA_READY -Value 'ready'
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    while ($deadline.Elapsed.TotalSeconds -lt 75) {
      $process = Get-Process -Name ('*' + $env:QA_TARGET + '-installer') -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($process) {
        if ([UpdateQa]::NtSuspendProcess($process.Handle) -ne 0) { throw 'Could not suspend the installer' }
        Set-Content -LiteralPath $env:QA_RESULT -Value $process.Id
        exit 0
      }
      Start-Sleep -Milliseconds 10
    }
    throw 'The real updater process was not observed'
  `], { env: { ...appEnv, QA_TARGET: target, QA_READY: ready, QA_RESULT: result } })
  try {
    await until('installer watcher ready', () => stat(ready), 25_000)
    return { ...worker, result }
  } catch (error) {
    worker.child.kill()
    await worker.finished
    throw error
  }
}

async function addTestButton() {
  const cliManifest = join(appDir, 'runtime', 'application', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  const webApp = createRequire(cliManifest).resolve('@deepseek-ai/dsh-web-app/package.json')
  const frontend = createRequire(webApp).resolve('@deepseek-ai/dsh-web-frontend/package.json')
  const dist = join(dirname(frontend), 'dist')
  const assetName = 'verboo-relaunch-qa.js'
  const asset = join(dist, assetName)
  const trigger = join(dist, 'verboo-relaunch-qa.start')
  const index = join(dist, 'index.html')
  const original = await readFile(index, 'utf8')
  assert.ok(original.includes('</body>'))
  await writeFile(asset, `
    const timer = setInterval(async () => {
      const updater = window.__VERBOO_UPDATE__;
      if ((await updater?.getState())?.phase !== 'ready') return;
      let status = document.getElementById('qa-updater-status');
      if (!status) {
        status = document.createElement('button');
        status.id = 'qa-updater-status';
        status.textContent = ${JSON.stringify(triggerText)};
        status.style.cssText = 'position:fixed;left:30px;top:80px;z-index:2147483647';
        document.body.append(status);
      }
      if (!(await fetch('/verboo-relaunch-qa.start', { method: 'HEAD', cache: 'no-store' })).ok || status.disabled) return;
      clearInterval(timer);
      status.disabled = true;
      try { await updater.install(false); }
      catch (error) { status.textContent = 'QA restart failed: ' + error; }
    }, 300);
  `, { flag: 'wx' })
  try {
    await writeFile(index, original.replace('</body>', `<script type="module" src="/${assetName}"></script></body>`))
  } catch (error) {
    await rm(asset, { force: true })
    throw error
  }
  return {
    restart: () => writeFile(trigger, 'go', { flag: 'wx' }),
    async restore() {
      if (await version() === baseline) await writeFile(index, original)
      await rm(asset, { force: true })
      await rm(trigger, { force: true })
    },
  }
}

async function findWindowText(pattern, pid = '') {
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $enabled = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsEnabledProperty, $true)
    $root = [Windows.Automation.AutomationElement]::RootElement
    Get-Process -Name verboo-code-desktop -ErrorAction SilentlyContinue | ForEach-Object {
      $process = $_
      if ($env:QA_PID -and $process.Id -ne [int]$env:QA_PID) { return }
      $owner = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $process.Id)
      foreach ($window in $root.FindAll([Windows.Automation.TreeScope]::Children, $owner)) {
        $elements = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $enabled)
        foreach ($item in $elements) {
          if ($item.Current.Name -match $env:QA_PATTERN) {
            Write-Output $process.Id
            return
          }
        }
      }
    }
  `
  const env = { ...appEnv, QA_PATTERN: pattern, QA_PID: String(pid) }
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key]
  const { stdout } = await execute('powershell.exe', [...psPrefix, script], { env, timeout: 15_000 })
  return Number(stdout.trim().split(/\s+/)[0])
}

const windows = await powershell("(Get-CimInstance Win32_OperatingSystem).Caption")
console.log(`${scenario}: ${windows.stdout.trim()}; ${baseline} -> ${target}`)
await assert.rejects(stat(profile), { code: 'ENOENT' }, 'runner must have a fresh Verboo profile')
const meta = await execute('gh', ['release', 'view', `v${baseline}`, '--repo', repo, '--json', 'isDraft,assets'])
const release = JSON.parse(meta.stdout)
assert.equal(release.isDraft, false)
const baselineAsset = release.assets.find(asset => asset.name === installerName)
assert.match(baselineAsset?.digest ?? '', /^sha256:[a-f0-9]{64}$/)
const targetMeta = await execute('gh', ['release', 'view', `v${target}`, '--repo', repo, '--json', 'isDraft,assets'])
const targetRelease = JSON.parse(targetMeta.stdout)
assert.equal(targetRelease.isDraft, false)
const targetAsset = targetRelease.assets.find(asset => asset.name === 'VerbooCodeSetup.exe')
assert.match(targetAsset?.digest ?? '', /^sha256:[a-f0-9]{64}$/)
const feedResponse = await fetch(feedUrl, { signal: AbortSignal.timeout(20_000) })
assert.equal(feedResponse.ok, true)
const feed = await feedResponse.json()
assert.equal(feed.version, target, 'pinned update feed target')
assert.equal(feed.platforms['windows-x86_64-nsis'].url, targetAsset.url)
await execute('gh', ['release', 'download', `v${baseline}`, '--repo', repo, '--pattern', installerName, '--dir', work], { timeout: 180_000 })
const installer = join(work, installerName)
assert.equal(`sha256:${await digest(installer)}`, baselineAsset.digest, 'baseline installer digest')
assert.deepEqual(await start(installer, ['/S']).finished, { code: 0, signal: null })
assert.equal(await version(), baseline)
const built = join('apps', 'desktop', '.desktop-build', 'tauri', 'target', 'release', 'verboo-code-desktop.exe')
await copyFile(built, app)
const baselineHash = await digest(app)
const userFile = join(profile, 'home', 'qa-updater-profile.txt')

let desktop
let frontend
let watcher
let suspendedInstaller
try {
  frontend = await addTestButton()
  desktop = start(app, [], { cwd: appDir })
  desktop.finished.then(exit => console.log('Original desktop process exited:', exit)).catch(() => {})
  await until('ready update in original Verboo app', () => findWindowText(triggerText, desktop.child.pid), 180_000)
  console.log('Official package staged and native Restart action is ready')
  await writeFile(userFile, 'user data before updating')
  assert.equal(`sha256:${await digest(cache)}`, targetAsset.digest, 'package downloaded by the app')
  if (scenario === 'interrupted-installer') watcher = await watchForInstaller()
  const requested = Date.now()
  await frontend.restart()
  console.log('Requested native Restart in the original desktop process')
  if (watcher) {
    const pid = await until('real NSIS is suspended before it replaces files', async () =>
      Number((await readFile(watcher.result, 'utf8')).trim()), 45_000)
    suspendedInstaller = pid
    assert.deepEqual(await watcher.finished, { code: 0, signal: null })
    console.log('Suspended the actual NSIS installer:', pid)
  }
  const launched = await until('actual NSIS process launch', installerProcess, 45_000)
  console.log('NSIS installer launched:', launched)
  await until('old app process exit', () => desktop.child.exitCode !== null, 25_000)
  assert.deepEqual(await desktop.finished, { code: 0, signal: null }, 'old app exit')

  if (scenario === 'normal') {
    await until('new version registered by NSIS', async () => (await version()) === target, 150_000)
    assert.notEqual(await digest(app), baselineHash)
    const pid = await until('automatically reopened sign-in interface', () => findWindowText(signIn))
    assert.notEqual(pid, desktop.child.pid)
    await assert.rejects(stat(marker), { code: 'ENOENT' })
    console.log(`PASS: official updater reopened ${target} automatically in ${Date.now() - requested} ms; the marker cleared.`)
  } else {
    assert.equal(launched.Id, suspendedInstaller)
    assert.equal(await digest(app), baselineHash, 'installer is paused before replacing the old app')
    desktop = start(app, [], { cwd: appDir })
    await until('startup waits while the installer is alive', () => findWindowText(waitNotice, desktop.child.pid))
    assert.equal((await readFile(marker, 'utf8')).trim(), target)
    assert.equal((await installerProcess()).Id, launched.Id)
    console.log('PASS: the old version is still guarded while the real installer is running')
    desktop.child.kill()
    await desktop.finished
    await powershell('Stop-Process -Id ([int]$env:QA_INSTALLER_PID) -Force', { QA_INSTALLER_PID: String(launched.Id) })
    suspendedInstaller = undefined
    await until('installer no longer running', async () => !(await installerProcess()), 45_000)
    assert.equal(await version(), baseline)
    assert.equal(await digest(app), baselineHash, 'old executable was not replaced')
    assert.equal((await readFile(marker, 'utf8')).trim(), target)
    desktop = start(app, [], { cwd: appDir })
    await until('old app opens with a working interface', () => findWindowText(signIn, desktop.child.pid))
    await assert.rejects(stat(marker), { code: 'ENOENT' })
    await assert.rejects(stat(applied), { code: 'ENOENT' })
    await assert.rejects(stat(cache), { code: 'ENOENT' })
    console.log(`PASS: after NSIS stopped, the unchanged ${baseline} opened normally and discarded the failed update.`)
  }
  assert.equal(await readFile(userFile, 'utf8'), 'user data before updating')
} catch (error) {
  console.error('Windows updater test failed:', error)
  throw error
} finally {
  try {
    if (suspendedInstaller) {
      await powershell('Stop-Process -Id ([int]$env:QA_INSTALLER_PID) -Force', { QA_INSTALLER_PID: String(suspendedInstaller) })
    }
    if (watcher) {
      if (watcher.child.exitCode === null && watcher.child.signalCode === null) watcher.child.kill()
      await watcher.finished
    }
  } finally {
    await powershell("Get-Process -Name 'verboo-code-desktop' -ErrorAction SilentlyContinue | Stop-Process -Force")
    if (desktop) await desktop.finished
    if (frontend) await frontend.restore()
  }
}
