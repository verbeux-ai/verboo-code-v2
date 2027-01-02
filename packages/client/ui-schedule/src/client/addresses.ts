/** Web addresses that start tasks, offered by the product that receives the requests. */
import type { ScheduleId } from '@deepseek-ai/dsh-schedule/client'

/** Web address of one task, or why it has none. */
export type ScheduleAddress =
  | {
    readonly state: 'open'
    /** Whoever has it can start the task. */
    readonly url: string
    /** When the latest request reached the task, or null. */
    readonly lastAt: string | null
  }
  | {
    /**
     * `closed`: nobody can call it. `here`: its project works on this computer, which receives no requests. `waiting`: the
     * place that receives them does not answer yet. `unavailable`: that place is from before addresses existed. `failed`: the
     * outcome of the request is unknown.
     */
    readonly state: 'closed' | 'here' | 'waiting' | 'unavailable' | 'failed'
  }

/** Optional service of a product that can receive requests for tasks. */
export interface ScheduleAddresses {
  /**
   * Tell whether new tasks may depend on an address.
   * @returns true while the account has somewhere to receive the requests.
   */
  offered(this: void): boolean
  /**
   * Read or change the address of one task. It never rejects.
   * @param task - the task that the address starts.
   * @param action - `open` keeps an address that already exists, and `renew` replaces it.
   * @param signal - cancels the wait for the answer.
   * @returns the address after the action.
   */
  request(this: void, task: ScheduleId, action: 'read' | 'open' | 'renew' | 'close', signal: AbortSignal): Promise<ScheduleAddress>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Web addresses that start tasks. */
    scheduleAddresses: ScheduleAddresses
  }
}
