/** What a server is using: three meters shared by the Servers page and the panel of its ball in the sidebar. */
import { useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CloudServer } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ServerPins, SidebarProps } from './contracts.ts'
import { Glyph } from './Glyph.tsx'
import { serverReading, serverUsageAddress, type ServerReading } from './server-usage.ts'
import { UsageBall, UsageNotice } from './UsageBall.tsx'
import { shortPercent, usageLevel } from './usage-percent.ts'
import product from './Product.module.css'
import css from './Servers.module.css'

/** Observations that a reading needs. */
export type ServerUsageProps = Pick<SidebarProps, 't' | 'useProduct' | 'usePreferences' | 'useResource'> & ServerPins

const share = (used: number | undefined) => used === undefined ? '–' : shortPercent(used)

/**
 * Read one server while the caller stays on screen.
 * @param props - account observations and copy.
 * @param server - server from the latest list.
 * @returns the latest reading.
 */
export function useServerReading(props: ServerUsageProps, server: CloudServer): ServerReading {
  const resource = props.useResource<'verboo-server-usage'>(props.useProduct(state => serverUsageAddress(state, server.id)))
  return serverReading(server, resource, props.usePreferences(state => state.locale), props.t)
}

/**
 * Show memory, processor and disk of a server.
 * @param props - the reading.
 * @returns one labeled bar for each.
 */
export function ServerMeters({ reading }: { reading: ServerReading }) {
  return <ul className={css.meters} data-stale={reading.stale || undefined} data-verboo-server-meters>
    {reading.meters.map(({ id, icon, name, used, detail }) => {
      const text = share(used)
      return <li key={id} data-meter={id} data-level={used === undefined ? undefined : usageLevel(100 - used)}>
        <div className={css.meterName}><Glyph name={icon} size={14} /><span>{name}</span><strong>{text}</strong></div>
        <span className={css.meterBar} role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={Math.round(used ?? 0)} aria-valuetext={detail === '' ? text : `${text}, ${detail}`}>
          <span style={{ width: `${String(used ?? 0)}%` }} />
        </span>
        <p className={css.muted}>{detail}</p>
      </li>
    })}
  </ul>
}

/**
 * Keep the reading of a server in the sidebar, or take it out.
 * @param props - the server, its current choice and the command that stores another one.
 * @returns a switch that moves once the choice is stored.
 */
export function PinServer({ server, usePinnedServers, pinServer, t }: Pick<ServerUsageProps, 't'> & ServerPins & { server: CloudServer }) {
  const pinned = usePinnedServers(state => state.value?.pinnedServers[server.id] === true)
  const [failed, setFailed] = useState(false)
  return <div className={css.pin}>
    <label className={product.settingsSwitch}>
      <span>{t('serverPin')}</span>
      <Switch className={product.settingsSwitchControl} label={t('serverPin')} checked={pinned} onChange={(next) => {
        void pinServer(server.id, next).then((saved) => { setFailed(!saved) })
      }} />
    </label>
    {failed && <p className={product.error} role="alert">{t('actionFailed')}</p>}
  </div>
}

/**
 * Show the servers that the user keeps in the sidebar.
 * @param props - account observations, pins and the sidebar layout.
 * @returns one ball for each pinned server that can be read.
 */
export function ServerBalls(props: ServerUsageProps & { wide: boolean; refreshServerUsage: () => void }) {
  const servers = props.useProduct(state => state.servers?.servers)
  const pinned = props.usePinnedServers(state => state.value?.pinnedServers)
  return servers?.filter(({ id, status }) => pinned?.[id] === true && (status === 'running' || status === 'stopped'))
    .map(server => <ServerBall key={server.id} {...props} server={server} />)
}

function ServerBall(props: ServerUsageProps & { wide: boolean; refreshServerUsage: () => void; server: CloudServer }) {
  const { server, t } = props
  const reading = useServerReading(props, server)
  const [memory, cpu] = reading.meters
  const label = [server.name, ...reading.meters.map(({ name, used }) => `${name} ${share(used)}`), ...reading.notice === undefined ? [] : [reading.notice]]
  return <UsageBall kind="server" wide={props.wide} title={server.name} label={label.join(' · ')} number={share(cpu.used)}
    used={[memory.used, cpu.used]} stale={reading.stale} mark={<Glyph name="gauge" />}
    refreshLabel={t('refresh')} onRefresh={props.refreshServerUsage}>
    <ServerMeters reading={reading} />
    {reading.notice !== undefined && <UsageNotice>{reading.notice}</UsageNotice>}
    <PinServer server={server} usePinnedServers={props.usePinnedServers} pinServer={props.pinServer} t={t} />
  </UsageBall>
}
