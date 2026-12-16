/** Account double mounted on the current remote contract, with host operations controlled by each test. */
import type { Context } from '@deepseek-ai/cordis'
import { vi } from 'vitest'
import { AccountRemoteService, type DeepSeekAccount } from '../src/index.ts'
import type { AccountUpdate } from '../src/types.ts'

export class AccountFixture extends AccountRemoteService {
  public constructor(ctx: Context) {
    super(ctx)
  }

  override getState = vi.fn<DeepSeekAccount['getState']>()
  override getProfile = vi.fn<DeepSeekAccount['getProfile']>()
  override getBalance = vi.fn<DeepSeekAccount['getBalance']>()
  override startSignIn = vi.fn<DeepSeekAccount['startSignIn']>()
  override cancelSignIn = vi.fn<DeepSeekAccount['cancelSignIn']>()
  override signOut = vi.fn<DeepSeekAccount['signOut']>()
  override getNotifications = vi.fn<DeepSeekAccount['getNotifications']>().mockResolvedValue(null)
  override getNotificationContent = vi.fn<DeepSeekAccount['getNotificationContent']>().mockResolvedValue(null)
  override reportNotificationEvent = vi.fn<DeepSeekAccount['reportNotificationEvent']>().mockResolvedValue(false)
  override hasRunningAccountTasks = vi.fn<DeepSeekAccount['hasRunningAccountTasks']>().mockReturnValue(false)
  override async *watchExpiry(): AsyncIterable<'session-expired'> {}
  override watchState(signal: AbortSignal): AsyncIterable<AccountUpdate> {
    return this.watch(signal)
  }

  watch = vi.fn<DeepSeekAccount['watch']>().mockImplementation(async function* () {})
  resolveToken = vi.fn<DeepSeekAccount['resolveToken']>().mockResolvedValue(undefined)
  rejectToken = vi.fn<DeepSeekAccount['rejectToken']>()
  getPlatformSession = vi.fn<DeepSeekAccount['getPlatformSession']>().mockResolvedValue(null)
  getDeviceIdentity = vi.fn<DeepSeekAccount['getDeviceIdentity']>()
  refreshRejectedToken = vi.fn<DeepSeekAccount['refreshRejectedToken']>()
}
