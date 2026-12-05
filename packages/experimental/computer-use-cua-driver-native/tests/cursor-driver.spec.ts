import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cursorSession, openCursorDriver } from '../src/cursor-driver.ts'

const sdk = vi.hoisted(() => ({
  withOptions: vi.fn<(options: { environment: { name: string; value: string }[] }) => object>(),
  start: vi.fn<(_options: { signal: AbortSignal }) => Promise<{ socketPath: string }>>(),
  stop: vi.fn<() => Promise<void>>(),
  destroy: vi.fn<() => void>(),
  connect: vi.fn<(_path: string) => object>(),
  callTool: vi.fn<(_tool: string, _args: string, _options: { signal: AbortSignal }) => Promise<{ isError: boolean }>>(),
}))

vi.mock('@trycua/cua-driver', () => ({
  CuaDriver: { connect: sdk.connect },
  EmbeddedCuaDriverHost: { withOptions: sdk.withOptions },
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

beforeEach(() => {
  vi.resetAllMocks()
  sdk.withOptions.mockReturnValue({ start: sdk.start, stop: sdk.stop, uniffiDestroy: sdk.destroy })
  sdk.start.mockResolvedValue({ socketPath: 'fixture-cua-socket' })
  sdk.stop.mockResolvedValue(undefined)
  sdk.connect.mockReturnValue({ callTool: sdk.callTool })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform)
})

function driverHome(): string {
  const value = sdk.withOptions.mock.calls[0]?.[0].environment.find(entry => entry.name === 'CUA_DRIVER_RS_HOME')?.value
  if (value === undefined) throw new Error('Native fixture did not receive an isolated home')
  return value
}

it.each([
  ['win32', 'LOCALAPPDATA', ['Cua Driver', 'cursor-themes'], false],
  ['darwin', 'HOME', ['Library', 'Application Support', 'Cua Driver', 'cursor-themes'], false],
  ['linux', 'HOME', ['.local', 'share', 'cua-driver', 'cursor-themes'], true],
] as const)('stages the cursor inside a private driver home on %s', async (platform, homeKey, themeDir, wayland) => {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
  const signal = new AbortController().signal
  const driver = await openCursorDriver('fixture-helper', wayland, signal)
  const home = driverHome()
  try {
    expect((await stat(join(home, ...themeDir, 'ai.verbeux.verboo.cua-theme'))).size).toBeGreaterThan(0)
    expect(sdk.withOptions).toHaveBeenCalledWith({
      binaryPath: 'fixture-helper',
      hostBundleId: 'ai.verbeux.verboo-code',
      approveCapabilityManifest: false,
      approveSessionPolicy: false,
      dangerouslyBypassApprovals: false,
      inheritStderr: false,
      noOverlay: false,
      captureStderr: false,
      environment: [
        { name: homeKey, value: home },
        { name: 'CUA_DRIVER_RS_HOME', value: home },
        { name: 'CUA_TELEMETRY_ENABLED', value: 'false' },
        { name: 'CUA_DRIVER_RS_UPDATE_CHECK', value: '0' },
        ...(wayland ? [{ name: 'CUA_DRIVER_RS_ENABLE_WAYLAND', value: '1' }] : []),
      ],
    })
    expect(sdk.start).toHaveBeenCalledExactlyOnceWith({ signal })
    expect(sdk.connect).toHaveBeenCalledExactlyOnceWith('fixture-cua-socket')
  } finally {
    await driver.close()
  }
  expect(sdk.stop).toHaveBeenCalledOnce()
  expect(sdk.destroy).toHaveBeenCalledOnce()
  await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('cleans up an aborted start before accepting a native connection', async () => {
  const controller = new AbortController()
  const reason = new Error('Fixture startup cancelled')
  sdk.start.mockImplementationOnce(async () => {
    controller.abort(reason)
    return { socketPath: 'fixture-cua-socket' }
  })
  await expect(openCursorDriver('fixture-helper', true, controller.signal)).rejects.toBe(reason)
  expect(sdk.connect).not.toHaveBeenCalled()
  expect(sdk.stop).toHaveBeenCalledOnce()
  expect(sdk.destroy).toHaveBeenCalledOnce()
  await expect(stat(driverHome())).rejects.toMatchObject({ code: 'ENOENT' })
})

it('removes staged files if native startup fails before creating a handle', async () => {
  sdk.withOptions.mockImplementationOnce(() => { throw new Error('Fixture host creation failed') })
  await expect(openCursorDriver('fixture-helper', false, new AbortController().signal)).rejects.toThrow('host creation failed')
  expect(sdk.start).not.toHaveBeenCalled()
  expect(sdk.stop).not.toHaveBeenCalled()
  await expect(stat(driverHome())).rejects.toMatchObject({ code: 'ENOENT' })
})

it('removes the private home even if the native teardown cannot release its handle', async () => {
  const driver = await openCursorDriver('fixture-helper', false, new AbortController().signal)
  sdk.destroy.mockImplementationOnce(() => { throw new Error('Fixture teardown failed') })
  await expect(driver.close()).rejects.toThrow('teardown failed')
  await expect(stat(driverHome())).rejects.toMatchObject({ code: 'ENOENT' })
})

it('renews the cursor with the approved session options and reports a native rejection', async () => {
  const signal = new AbortController().signal
  const { driver, close } = await openCursorDriver('fixture-helper', false, signal)
  sdk.callTool.mockResolvedValueOnce({ isError: false }).mockResolvedValueOnce({ isError: true })
  try {
    await expect(cursorSession(driver, signal)).resolves.toBe('Verboo')
    const [tool, args, options] = sdk.callTool.mock.calls[0]!
    expect(tool).toBe('start_session')
    expect(options.signal).toBe(signal)
    expect(JSON.parse(args)).toMatchObject({
      session: 'Verboo', cursor_theme: { theme_id: 'ai.verbeux.verboo', reduced_motion: 'auto' },
      cursor_motion: { idle_hide_ms: 750, glide_duration_ms: 90 },
    })
    await expect(cursorSession(driver, signal)).rejects.toThrow('Could not prepare the Computer Use cursor session.')
  } finally {
    await close()
  }
})
