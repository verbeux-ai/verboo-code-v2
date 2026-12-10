import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'

assert.equal(process.platform, 'win32')
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'requires a disposable Windows runner')
const scenario = process.argv[2]
assert.ok(['normal', 'locked-executable'].includes(scenario))
const repo = 'verbeux-ai/verboo-code-v2'
const baseline = '0.2.2-alpha.50'
const target = '0.2.2-alpha.51'
const installerName = `Verboo-Code-v2-${baseline}-Windows-x64-Setup.exe`
const appDir = join(process.env.LOCALAPPDATA, 'Verboo Code')
const app = join(appDir, 'verboo-code-desktop.exe')
const profile = join(process.env.APPDATA, 'ai.verbeux.verboo-code')
const marker = join(profile, 'update-recovery-failed')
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

async function observeInstaller() {
  const ready = join(work, 'watching')
  const result = join(work, 'installer-exit.json')
  const worker = start('pwsh.exe', [...psPrefix, `
    $ErrorActionPreference = 'Stop'
    $query = "SELECT * FROM Win32_ProcessStopTrace WHERE ProcessName LIKE '%" + $env:QA_TARGET + "-installer.exe'"
    Register-CimIndicationEvent -Query $query -SourceIdentifier InstallerExit | Out-Null
    Set-Content -LiteralPath $env:QA_READY -Value 'ready'
    $event = Wait-Event -SourceIdentifier InstallerExit -Timeout 300
    if (!$event) { throw 'Updater installer did not exit within five minutes' }
    $details = $event.SourceEventArgs.NewEvent
    $info = @{ name = $details.ProcessName; pid = $details.ProcessID; code = $details.ExitStatus }
    $info | ConvertTo-Json -Compress | Set-Content -LiteralPath $env:QA_RESULT
  `], { env: { ...appEnv, QA_TARGET: target, QA_READY: ready, QA_RESULT: result } })
  try {
    await until('installer observer', () => stat(ready), 20_000)
    return { ...worker, result }
  } catch (error) {
    worker.child.kill()
    await worker.finished
    throw error
  }
}

async function lockExecutable() {
  const flag = join(work, 'unlock')
  const ready = join(work, 'locked')
  const worker = start('pwsh.exe', [...psPrefix, `
    $ErrorActionPreference = 'Stop'
    $handle = [IO.File]::Open($env:QA_APP, 'Open', 'Read', 'Read')
    try {
      Set-Content -LiteralPath $env:QA_READY -Value 'ready'
      while (!(Test-Path -LiteralPath $env:QA_UNLOCK)) { Start-Sleep -Milliseconds 150 }
    } finally { $handle.Dispose() }
  `], { env: { ...appEnv, QA_APP: app, QA_READY: ready, QA_UNLOCK: flag } })
  try {
    await until('read-only handle on installed executable', () => stat(ready), 15_000)
    return async () => {
      await writeFile(flag, '')
      assert.deepEqual(await worker.finished, { code: 0, signal: null }, 'executable unlocked')
    }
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
  const index = join(dist, 'index.html')
  const original = await readFile(index, 'utf8')
  assert.ok(original.includes('</body>'))
  await writeFile(asset, `
    const timer = setInterval(async () => {
      const updater = window.__VERBOO_UPDATE__;
      if ((await updater?.getState())?.phase !== 'ready') return;
      clearInterval(timer);
      const button = document.createElement('button');
      button.textContent = ${JSON.stringify(triggerText)};
      button.style.cssText = 'position:fixed;left:30px;top:80px;z-index:2147483647';
      button.onclick = async () => {
        button.disabled = true;
        try { await updater.install(false); }
        catch (error) { button.textContent = 'QA restart failed: ' + error; }
      };
      document.body.append(button);
    }, 300);
  `, { flag: 'wx' })
  try {
    await writeFile(index, original.replace('</body>', `<script type="module" src="/${assetName}"></script></body>`))
  } catch (error) {
    await rm(asset, { force: true })
    throw error
  }
  return async () => {
    if (await version() === baseline) await writeFile(index, original)
    await rm(asset, { force: true })
  }
}

async function findWindowText(pattern, pid = '', invoke = false) {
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
            if ($env:QA_INVOKE -eq '1') {
              $action = $item.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
              $action.Invoke()
            }
            Write-Output $process.Id
            return
          }
        }
      }
    }
  `
  const env = { ...appEnv, QA_PATTERN: pattern, QA_PID: String(pid), QA_INVOKE: invoke ? '1' : '0' }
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
const feedResponse = await fetch(`https://raw.githubusercontent.com/${repo}/update-feed/latest.json`, { signal: AbortSignal.timeout(20_000) })
assert.equal(feedResponse.ok, true)
const feed = await feedResponse.json()
assert.equal(feed.version, target, 'live update feed target')
assert.equal(feed.platforms['windows-x86_64-nsis'].url, targetAsset.url)
await execute('gh', ['release', 'download', `v${baseline}`, '--repo', repo, '--pattern', installerName, '--dir', work], { timeout: 180_000 })
const installer = join(work, installerName)
assert.equal(`sha256:${await digest(installer)}`, baselineAsset.digest, 'baseline installer digest')
assert.deepEqual(await start(installer, ['/S']).finished, { code: 0, signal: null })
assert.equal(await version(), baseline)
const baselineHash = await digest(app)
const userFile = join(profile, 'home', 'qa-updater-profile.txt')

let observer
let unlock
let desktop
let restoreFrontend
try {
  restoreFrontend = await addTestButton()
  desktop = start(app, [], { cwd: appDir })
  await until('ready update in original Verboo app', () => findWindowText(triggerText, desktop.child.pid), 180_000)
  console.log('Official package staged and native Restart action is ready')
  await writeFile(userFile, 'user data before updating')
  assert.equal(`sha256:${await digest(cache)}`, targetAsset.digest, 'package downloaded by the app')
  observer = await observeInstaller()
  if (scenario === 'locked-executable') unlock = await lockExecutable()
  const requested = Date.now()
  assert.equal(await findWindowText(triggerText, desktop.child.pid, true), desktop.child.pid, 'native restart invoked')
  const installerExit = await until('actual NSIS installer exit', async () => JSON.parse(await readFile(observer.result, 'utf8')), 180_000)
  console.log('Started installer and observed its exit:', installerExit)
  const desktopExit = await desktop.finished
  assert.deepEqual(desktopExit, { code: 0, signal: null }, 'old app exit')
  console.log('Version after installer exit:', await version(), `(${Date.now() - requested} ms from restart request)`)
  assert.equal(await readFile(userFile, 'utf8'), 'user data before updating')

  if (scenario === 'normal') {
    assert.equal(installerExit.code, 0)
    assert.equal(await version(), target)
    assert.notEqual(await digest(app), baselineHash)
    const pid = await until('automatically reopened sign-in interface', () => findWindowText('(Sign in|Continue) with Verboo|(Entrar|Continuar) com Verboo'))
    assert.notEqual(pid, desktop.child.pid)
    await assert.rejects(stat(marker), { code: 'ENOENT' })
    console.log(`PASS: official updater reopened alpha.51 automatically in ${Date.now() - requested} ms; the marker cleared.`)
  } else {
    assert.equal(await version(), baseline)
    assert.equal(await digest(app), baselineHash, 'locked executable was not replaced')
    assert.equal((await readFile(marker, 'utf8')).trim(), target)
    await unlock()
    unlock = undefined
    desktop = start(app, [], { cwd: appDir })
    await until('old app shows update-in-progress after installer exit', () =>
      findWindowText('An update may be in progress|Uma atualização pode estar em andamento', desktop.child.pid))
    assert.equal((await readFile(marker, 'utf8')).trim(), target)
    console.log('PASS: after NSIS exited, manually opening the unchanged alpha.50 displayed the update-in-progress dialog and kept the marker.')
  }
} finally {
  try {
    if (unlock) await unlock()
  } finally {
    if (observer) {
      if (observer.child.exitCode === null) observer.child.kill()
      await observer.finished
    }
    await powershell("Get-Process -Name 'verboo-code-desktop' -ErrorAction SilentlyContinue | Stop-Process -Force")
    if (desktop) await desktop.finished
    if (restoreFrontend) await restoreFrontend()
  }
}
