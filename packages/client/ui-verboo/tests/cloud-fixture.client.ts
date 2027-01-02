import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CloudFilesState, CloudPlace, CloudServer, CloudServerId } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CloudQuestioned, CloudSnapshot } from '../src/client/cloud.ts'
import { en, type Key } from '../src/client/locales.ts'

/** English copy with its values filled in, as the locale service does. */
export const t = ((key: Key, values: Record<string, string | number> = {}) =>
  en[key].replace(/\{(\w+)\}/gu, (_match, name: string) => String(values[name]))) as PropsLocale<'verboo'>['t']

export const shop = '00000000-0000-4000-8000-000000000601' as CloudServerId
export const lab = '00000000-0000-4000-8000-000000000602' as CloudServerId

export const site = { path: '/work/site', title: 'Site', sessionId: 'site-talk' as SessionId }
export const blog = { path: '/work/blog', title: 'Blog', sessionId: 'blog-talk' as SessionId }

export function server(id: CloudServerId, name: string, status: CloudServer['status'] = 'running'): CloudServer {
  return { id, name, status, plan: null, address: null, expiresAt: '2027-01-24T12:00:00Z', renewable: true, emailNotices: null }
}

export function filesOf(change: Partial<CloudFilesState> = {}): CloudFilesState {
  return { state: 'same', files: 0, allFiles: 0, size: 0, copied: 0, received: 0, expected: 0, conflicts: [], problems: [], more: 0, ...change }
}

export function placeOf(change: Partial<CloudPlace> = {}): CloudPlace {
  return { path: site.path, server: shop, directory: null, away: false, secrets: false, files: null, going: false, ...change }
}

export function snapshotOf(change: Partial<CloudQuestioned> = {}): CloudQuestioned {
  return {
    offered: true, servers: [{ id: shop, name: 'Shop', status: 'running' }], place: null, next: null, state: 'ready',
    change: null, asked: null, ...change,
  }
}

/** Answer as the keyed Hook that the sidebar uses for each project. */
export function projectCloud(at: (path: string) => CloudSnapshot | undefined) {
  function use(path: string): CloudSnapshot | undefined
  function use<Selected>(path: string, select: (cloud: CloudSnapshot | undefined) => Selected): Selected
  function use(path: string, select: (cloud: CloudSnapshot | undefined) => unknown = cloud => cloud): unknown {
    return select(at(path))
  }
  return use
}
