/** Contracts between the product's update bridge and the native updater. */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path: string) => readFile(join(DESKTOP, path), 'utf8')

const UPDATE_COMMANDS = ['update_snapshot', 'update_restart', 'update_retry', 'update_set_paused', 'update_cancel'] as const

describe('the product update bridge', () => {
  it('registers and grants the update commands used by the owned product window', async () => {
    const [bridge, main, permissions] = await Promise.all([
      read('tauri/bridge.js'),
      read('src-tauri/src/main.rs'),
      read('src-tauri/permissions/desktop.toml'),
    ])
    const product = /identifier = "desktop-native"[\s\S]*?commands\.allow = \[([^\]]*)\]/.exec(permissions)
    expect(product).not.toBeNull()
    expect(main).toContain('.webview("main")')
    expect(main).toContain('.permission("desktop-native")')
    expect(main).toContain('.local(false)')
    for (const command of UPDATE_COMMANDS) {
      expect(bridge).toContain(`invoke('${command}'`)
      expect(main).toContain(`update::${command}`)
      expect(product![1]).toContain(`"${command}"`)
    }
  })

  it('delivers native update phases and download progress to the sidebar', async () => {
    const [bridge, update, download] = await Promise.all([
      read('tauri/bridge.js'),
      read('src-tauri/src/update.rs'),
      read('src-tauri/src/update_download.rs'),
    ])
    for (const phase of ['idle', 'checking', 'verifying', 'cancelled', 'ready', 'installing', 'error']) {
      expect(update).toMatch(new RegExp(`(?:phase: |set_snapshot\\([^,]+, )"${phase}"`))
      expect(bridge).toContain(`'${phase}'`)
    }
    for (const phase of ['downloading', 'paused']) {
      expect(download).toContain(`progress("${phase}", percent(received, total))`)
      expect(bridge).toContain(`'${phase}'`)
    }
    expect(update).toContain('set_snapshot(&app, phase, percent)')
    expect(update).toContain('verboo-update-state')
    expect(bridge).toContain("window.addEventListener('verboo-update-state', onState)")
    expect(bridge).toContain('state = updateState(event.detail)')
    expect(bridge).toContain('listener(state)')
  })
})

describe('the staged update flow', () => {
  it('records the target before installation and clears it if installation fails', async () => {
    const update = await read('src-tauri/src/update.rs')
    const pending = update.slice(update.indexOf('fn install_pending_inner'), update.indexOf('async fn download_in_background'))
    const recovery = pending.indexOf('write_recovery_marker(app, &downloaded.update.version)')
    const marker = pending.indexOf('write_marker(app, APPLIED_FILE, &downloaded.update.version)')
    const install = pending.indexOf('downloaded.update.install(&downloaded.bytes)')
    const failure = pending.indexOf('Err(error) => {', install)
    expect(recovery).toBeGreaterThan(0)
    expect(marker).toBeGreaterThan(recovery)
    expect(install).toBeGreaterThan(marker)
    expect(failure).toBeGreaterThan(install)
    const onFailure = pending.slice(failure)
    expect(onFailure).toContain('fs::remove_file(path)')
    expect(onFailure).toContain('retire_failed_cache(&root, Some(&marker))')
  })

  it('verifies the staged package again before stopping the Host or installing it', async () => {
    const update = await read('src-tauri/src/update.rs')
    const restart = update.slice(update.indexOf('pub async fn update_restart'), update.indexOf('fn retire_failed_cache'))
    const verify = restart.indexOf('read_verified_package(&root, &downloaded.update)')
    const stop = restart.indexOf('stop_host.stop()')
    expect(verify).toBeGreaterThan(0)
    expect(stop).toBeGreaterThan(verify)
    expect(restart.indexOf('downloaded.update.install(&bytes)')).toBeGreaterThan(stop)
  })

  it('applies a staged update on the next launch and checks for updates in the background', async () => {
    const [main, update] = await Promise.all([
      read('src-tauri/src/main.rs'),
      read('src-tauri/src/update.rs'),
    ])
    expect(main).toContain('update::install(&app.handle())')
    expect(main).toContain('update::spawn(&app)')
    expect(main.indexOf('update::install_pending(&app')).toBeGreaterThan(0)
    expect(main.indexOf('update::spawn(&app)')).toBeGreaterThan(main.indexOf('update::install_pending(&app'))
    const background = update.slice(update.indexOf('pub fn spawn('), update.indexOf('#[cfg(test)]\nmod tests'))
    expect(background).toContain('std::thread::spawn')
    expect(background).toContain('update_background_failed')
    expect(background).not.toContain('startup_failure')
  })
})
