import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CuaDriver } from '@trycua/cua-driver'

const theme = 'ai.verbeux.verboo'
const session = 'Verboo'

/**
 * Start a private native driver that can render the bundled Verboo cursor.
 * @param binaryPath - Absolute path to the staged helper.
 * @param wayland - Whether the desktop uses Wayland.
 * @param signal - Provider lifetime signal.
 * @returns The connected driver and its process cleanup function.
 */
export async function openCursorDriver(binaryPath: string, wayland: boolean, signal: AbortSignal):
Promise<{ driver: CuaDriver; close: () => Promise<void> }> {
  const { CuaDriver, EmbeddedCuaDriverHost } = await import('@trycua/cua-driver')
  const home = await mkdtemp(join(tmpdir(), 'verboo-computer-use-'))
  let host: InstanceType<typeof EmbeddedCuaDriverHost> | undefined
  const close = async () => {
    try {
      await host?.stop()
    } finally {
      try {
        host?.uniffiDestroy()
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    }
  }
  try {
    const store = process.platform === 'win32'
      ? join(home, 'Cua Driver', 'cursor-themes')
      : process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'Cua Driver', 'cursor-themes')
        : join(home, '.local', 'share', 'cua-driver', 'cursor-themes')
    await mkdir(store, { recursive: true })
    await copyFile(new URL('../assets/ai.verbeux.verboo.cua-theme', import.meta.url), join(store, theme + '.cua-theme'))
    const environment = [
      { name: process.platform === 'win32' ? 'LOCALAPPDATA' : 'HOME', value: home },
      { name: 'CUA_DRIVER_RS_HOME', value: home },
      { name: 'CUA_TELEMETRY_ENABLED', value: 'false' },
      { name: 'CUA_DRIVER_RS_UPDATE_CHECK', value: '0' },
    ]
    if (wayland) environment.push({ name: 'CUA_DRIVER_RS_ENABLE_WAYLAND', value: '1' })
    host = EmbeddedCuaDriverHost.withOptions({
      binaryPath,
      hostBundleId: 'ai.verbeux.verboo-code',
      approveCapabilityManifest: false,
      approveSessionPolicy: false,
      dangerouslyBypassApprovals: false,
      inheritStderr: false,
      noOverlay: false,
      captureStderr: false,
      environment,
    }) as InstanceType<typeof EmbeddedCuaDriverHost>
    const connection = await host.start({ signal })
    signal.throwIfAborted()
    return { driver: CuaDriver.connect(connection.socketPath) as CuaDriver, close }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * Renew the cursor session before an approved window operation.
 * @param driver - Connected private driver.
 * @param signal - Current tool call signal.
 * @returns The session name to pass to the window operation.
 */
export async function cursorSession(driver: CuaDriver, signal: AbortSignal): Promise<string> {
  const result = await driver.callTool('start_session', JSON.stringify({
    session,
    cursor_theme: { theme_id: theme, reduced_motion: 'auto' },
    cursor_motion: {
      idle_hide_ms: 750,
      glide_duration_ms: 90,
      timing: 'fixed',
      effects: { trail: 'off', glow: 'off', magnet: 'off', ripple: 'off', squish: 'off' },
    },
  }), { signal })
  if (result.isError) throw new Error('Could not prepare the Computer Use cursor session.')
  return session
}
