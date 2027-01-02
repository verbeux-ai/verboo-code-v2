/** Web addresses that start the automations of a server. */
import type { ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import { z } from 'zod'
import type { CloudHost } from './cloud-host.ts'
import { CloudUnreachable } from './cloud-link.ts'
import type { TaskAddress } from './types.ts'

const address = z.object({ task: z.string(), url: z.url(), lastAt: z.iso.datetime({ offset: true }).optional() })
const addresses = z.object({ hooks: z.array(address) })

/**
 * Read, open, renew or close the web address of one automation.
 * @param host - server that delivers the automation, or why there is none.
 * @param task - the automation.
 * @param action - what to do. An address that is renewed stops working.
 * @param signal - caller cancellation.
 * @returns the address, or why there is none.
 */
export async function taskAddress(
  host: CloudHost | 'here' | 'waiting', task: ScheduleId, action: 'read' | 'open' | 'renew' | 'close', signal: AbortSignal,
): Promise<TaskAddress> {
  if (typeof host === 'string') return { state: host }
  try {
    const answer = action === 'read' ? await host.link.ask('GET', '/v1/cloud/hooks', undefined, signal)
      : await host.link.ask(action === 'close' ? 'DELETE' : 'PUT', `/v1/cloud/hooks/${encodeURIComponent(task)}`,
        action === 'close' ? undefined : JSON.stringify({ renew: action === 'renew' }), signal)
    // A server from before this feature does not know the path.
    if (answer.status === 404) return { state: 'unavailable' }
    if (answer.status === 204) return { state: 'closed' }
    if (answer.status !== 200) return { state: 'failed' }
    const value: unknown = JSON.parse(answer.text)
    const found = action === 'read' ? addresses.parse(value).hooks.find(one => one.task === task) : address.parse(value)
    return found === undefined ? { state: 'closed' } : { state: 'open', url: found.url, lastAt: found.lastAt ?? null }
  } catch (error) {
    if (error instanceof CloudUnreachable) return { state: 'waiting' }
    throw error
  }
}
