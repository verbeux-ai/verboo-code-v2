/** How the MCP servers of this computer work on the servers of the user, beside their state here. */
import { useEffect, useState } from 'react'
import type { CustomMcpServerView } from '@deepseek-ai/dsh-api-verboo-mcp/types'
import type { ServerMcp, ServerMcpState } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ProductProps } from './contracts.ts'
import type { Key } from './locales.ts'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'

/** Time between two looks, while a server prepares one and otherwise. */
const SOON_MS = 2_000
const LATER_MS = 15_000

const stateKeys: Record<Exclude<ServerMcpState['state'], 'local'>, Key> = {
  waiting: 'mcpServerStarting',
  starting: 'mcpServerStarting',
  ready: 'mcpServerReady',
  failed: 'mcpServerFailed',
}

const reasonKeys: Record<NonNullable<ServerMcpState['reason']>, Key> = {
  command_missing: 'mcpServerNoCommand',
  stopped: 'mcpServerStopped',
  refused: 'mcpServerRefused',
  unreachable: 'mcpServerUnreachable',
}

const preparing = ({ state }: ServerMcpState): boolean => state === 'waiting' || state === 'starting'

/**
 * Follow how the servers in use run the definitions, for as long as the page is open.
 * @param read - reads every server once.
 * @param definitions - definitions of this computer, or null before they are read.
 * @returns the latest answer, empty while no server is in use.
 */
export function useServerMcp(
  read: (signal: AbortSignal) => Promise<readonly ServerMcp[]>, definitions: readonly CustomMcpServerView[] | null,
): readonly ServerMcp[] {
  const [there, setThere] = useState<readonly ServerMcp[]>([])
  // What a server receives. The state of the connection of this computer changes more often and does not matter.
  const sent = (definitions ?? []).filter(one => one.enabled).map(one => `${one.name} ${one.updatedAt}`).join('\n')
  useEffect(() => {
    const left = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async (): Promise<void> => {
      const found = sent === '' ? [] : document.visibilityState === 'visible' ? await read(left.signal) : undefined
      if (left.signal.aborted) return
      if (found !== undefined) setThere(found)
      const soon = found?.some(server => server.states.some(preparing)) === true
      if (sent !== '') timer = setTimeout(() => { void look() }, soon ? SOON_MS : LATER_MS)
    }
    void look()
    return () => {
      left.abort()
      clearTimeout(timer)
    }
  }, [read, sent])
  return there
}

/** One definition on every server that answered. */
function statesOf(there: readonly ServerMcp[], name: string) {
  return there.flatMap(server => server.states.filter(one => one.name === name).map(one => ({ ...one, server })))
}

/**
 * Say in a few words how one definition works on the servers.
 * @param props.there - what the servers answered.
 * @param props.name - definition.
 * @param props.t - locale seat.
 * @returns one text for each server, or nothing while none uses it.
 */
export function ServerMcpStates({ there, name, t }: { there: readonly ServerMcp[]; name: string; t: ProductProps['t'] }) {
  const states = statesOf(there, name)
  // What needs this computer is on no server, however many there are.
  if (states.some(({ state }) => state === 'local')) {
    return <span className={css.mcpServer}><Glyph name="cloud-off" size={13} />{t('mcpServerLocal')}</span>
  }
  return <>{states.map(one => (
    <span key={one.server.server} className={css.mcpServer} data-failed={one.state === 'failed'}>
      <Glyph name={preparing(one) ? 'loader-circle' : 'cloud'} className={preparing(one) ? css.spin : undefined} size={13} />
      {t(stateKeys[one.state as keyof typeof stateKeys], { server: one.server.name ?? t('cloudServer') })}
    </span>
  ))}</>
}

/**
 * Explain why one definition does not work on a server.
 * @param props.there - what the servers answered.
 * @param props.name - definition.
 * @param props.t - locale seat.
 * @returns one paragraph for each server that failed.
 */
export function ServerMcpProblems({ there, name, t }: { there: readonly ServerMcp[]; name: string; t: ProductProps['t'] }) {
  return <>{statesOf(there, name).filter(({ state }) => state === 'failed').map(({ detail, reason, server }) => (
    <p key={server.server} className={css.mcpDiagnostic}>
      {reason !== undefined && t(reasonKeys[reason], { program: detail ?? '' })}
      {detail !== undefined && detail !== '' && reason !== 'command_missing' && <> <code>{detail}</code></>}
    </p>
  ))}</>
}
