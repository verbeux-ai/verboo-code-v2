/** The address of an automation is asked from the server that delivers it. */
import type { ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import { expect, it } from 'vitest'
import { taskAddress } from '../src/cloud-address.ts'
import type { CloudHost } from '../src/cloud-host.ts'
import { Engine, EngineLink } from './cloud-fixture.ts'

const task = 'task-1' as ScheduleId
const url = 'https://code.verboo.ai/api/hooks/secret'
const { signal } = new AbortController()

function fixture() {
  const engine = new Engine()
  const host = { link: new EngineLink(engine) } as Partial<CloudHost> as CloudHost
  return { engine, host }
}

it('reads, opens, renews and closes an address', async () => {
  const { engine, host } = fixture()
  engine.base = method => method === 'GET' ? { status: 200, text: JSON.stringify({ hooks: [{ task, url, lastAt: '2027-01-01T12:00:00Z' }] }) }
    : method === 'PUT' ? { status: 200, text: JSON.stringify({ task, url }) } : { status: 204, text: '' }
  expect(await taskAddress(host, task, 'read', signal)).toEqual({ state: 'open', url, lastAt: '2027-01-01T12:00:00Z' })
  expect(await taskAddress(host, 'other' as ScheduleId, 'read', signal)).toEqual({ state: 'closed' })
  expect(await taskAddress(host, task, 'open', signal)).toEqual({ state: 'open', url, lastAt: null })
  await taskAddress(host, task, 'renew', signal)
  expect(await taskAddress(host, task, 'close', signal)).toEqual({ state: 'closed' })
  expect(engine.asked).toEqual([
    ['GET', '/v1/cloud/hooks', undefined], ['GET', '/v1/cloud/hooks', undefined], ['PUT', '/v1/cloud/hooks/task-1', '{"renew":false}'],
    ['PUT', '/v1/cloud/hooks/task-1', '{"renew":true}'], ['DELETE', '/v1/cloud/hooks/task-1', undefined],
  ])
})

it('says why there is none', async () => {
  const { engine, host } = fixture()
  expect(await taskAddress('here', task, 'read', signal)).toEqual({ state: 'here' })
  expect(await taskAddress('waiting', task, 'open', signal)).toEqual({ state: 'waiting' })
  expect(await taskAddress(host, task, 'read', signal)).toEqual({ state: 'unavailable' })
  engine.base = () => ({ status: 502, text: '' })
  expect(await taskAddress(host, task, 'open', signal)).toEqual({ state: 'failed' })
  engine.base = () => ({ status: 200, text: '{}' })
  await expect(taskAddress(host, task, 'open', signal)).rejects.toThrow()
  engine.down = 'server_unreachable'
  expect(await taskAddress(host, task, 'open', signal)).toEqual({ state: 'waiting' })
})
