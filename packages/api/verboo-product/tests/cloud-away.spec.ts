/** What the user missed is shown once, until it was seen. */
import type { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CloudAway } from '../src/cloud-away.ts'
import type { CloudHost } from '../src/cloud-host.ts'

beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

const host = (place: string, answer: object | undefined): CloudHost =>
  ({ place, link: { away: () => Promise.resolve(answer === undefined ? undefined : JSON.stringify(answer)) } }) as CloudHost
const talk = (id: string, at: string, state = 'finished') => ({ id: id as SessionId, state, at })

it('joins what every server tells, newest first', async () => {
  const changed = vi.fn()
  const away = new CloudAway(changed)
  expect(away.absence()).toBeNull()
  await away.connected(host('one', { since: '2027-01-01T08:00:00Z', conversations: [talk('a', '2027-01-01T09:00:00Z'), talk('b', '2027-01-01T10:00:00Z', 'waiting')] }))
  await away.connected(host('two', { since: '2027-01-01T07:00:00Z', conversations: [talk('c', '2027-01-01T09:30:00Z', 'failed')] }))
  await away.connected(host('three', { since: '2027-01-01T11:00:00Z', conversations: [talk('a', '2027-01-01T11:30:00Z', 'failed')] }))
  expect(away.absence()).toEqual({
    since: '2027-01-01T07:00:00Z',
    conversations: [talk('a', '2027-01-01T11:30:00Z', 'failed'), talk('b', '2027-01-01T10:00:00Z', 'waiting'), talk('c', '2027-01-01T09:30:00Z', 'failed')],
  })
  away.seen('b' as SessionId)
  away.seen('unknown' as SessionId)
  expect(away.absence()?.conversations.map(({ id }) => id)).toEqual(['a', 'c'])
  away.seen(null)
  expect(away.absence()).toBeNull()
  expect(changed).toHaveBeenCalledTimes(6)
})

it('says nothing about an older server, an empty absence, or a lost connection', async () => {
  const away = new CloudAway(vi.fn())
  await away.connected(host('one', undefined))
  await away.connected(host('two', { conversations: [] }))
  await away.connected(host('three', { since: '2027-01-01T08:00:00Z', conversations: [] }))
  const since = '2027-01-01T11:56:00Z'
  await away.connected(host('one', { since, conversations: [talk('a', since)] }))
  expect(away.absence()).toBeNull()
  await away.connected(host('one', { since: '2027-01-01T11:55:00Z', conversations: [talk('a', since)] }))
  expect(away.absence()?.conversations).toHaveLength(1)
})
