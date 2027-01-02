/** The account's own servers and what they are using. Buying and renewing stay on the website. */
import { useEffect, useRef, useState } from 'react'
import { Input, Modal, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CloudServer, CloudServerAction } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { PageProps } from './contracts.ts'
import type { Key } from './locales.ts'
import { Glyph } from './Glyph.tsx'
import { Busy, Notice, PageHead } from './PageParts.tsx'
import { VaultPage } from './VaultPage.tsx'
import type { VaultActions } from './vault.ts'
import { PinServer, ServerMeters, useServerReading, type ServerUsageProps } from './ServerUsage.tsx'
import base from './Product.module.css'
import css from './Servers.module.css'

/** Commands of the servers page. */
export interface ServersActions {
  loadServers(this: void): void
  controlServer(this: void, server: CloudServer, action: CloudServerAction): Promise<boolean>
  /** Change how the account calls a server; resolves to whether the name was stored. */
  renameServer(this: void, server: CloudServer, name: string): Promise<boolean>
  /** Choose whether the account hears by e-mail from a server while no application is open; resolves to whether it was stored. */
  setServerNotices(this: void, server: CloudServer, on: boolean): Promise<boolean>
  openServersSite(this: void): void
}
type Props = Pick<PageProps, 't' | 'refreshServerUsage'> & ServerUsageProps & ServersActions & VaultActions & {
  /** Milliseconds between reads while the page is open. */
  refreshMs?: number
}

const states = {
  creating: 'serverCreating', running: 'serverRunning', stopped: 'serverStopped', reinstalling: 'serverReinstalling',
  suspended: 'serverSuspended', terminating: 'serverTerminating', terminated: 'serverTerminated', unknown: 'serverUnknown',
} as const satisfies Record<CloudServer['status'], Key>

/** Longest name that the account service stores. */
const MAX_NAME = 60

/** What a running server is using now. */
function Usage({ server, ...props }: ServerUsageProps & { server: CloudServer }) {
  const reading = useServerReading(props, server)
  return <>
    <ServerMeters reading={reading} />
    {reading.notice !== undefined && <p className={css.muted} role="status">{reading.notice}</p>}
  </>
}

/** Whether the account hears by e-mail from a server while no application is open. */
function EmailNotices({ server, setServerNotices, t }: Pick<Props, 'setServerNotices' | 't'> & { server: CloudServer }) {
  const [chosen, setChosen] = useState<boolean | null>(null)
  const [failed, setFailed] = useState(false)
  const choose = async (on: boolean) => {
    setChosen(on)
    setFailed(false)
    setFailed(!await setServerNotices(server, on))
    setChosen(null)
  }
  const label = t('serverNotices')
  return <div className={css.notices}>
    <label className={base.settingsSwitch}><span>{label}<small>{t('serverNoticesHint')}</small></span>
      <Switch
        className={base.settingsSwitchControl} checked={chosen ?? server.emailNotices === true} disabled={chosen !== null} label={label}
        onChange={(on) => { void choose(on) }} /></label>
    {failed && <p className={css.muted} role="alert">{t('settingsSaveFailed')}</p>}
  </div>
}

/**
 * Show each server with what it is using, its address, paid period and controls.
 * @param props - account observations and server commands.
 * @returns the servers page.
 */
export function ServersPage(props: Props) {
  const { t, refreshMs = 10_000 } = props
  const servers = props.useProduct(state => state.servers)
  const failed = props.useProduct(state => state.serversFailed)
  const locale = props.usePreferences(value => value.locale)
  const [sending, setSending] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<'sent' | 'failed' | null>(null)
  const [erasing, setErasing] = useState<CloudServer | null>(null)
  const [typed, setTyped] = useState('')
  const [renaming, setRenaming] = useState<CloudServer | null>(null)
  const [name, setName] = useState('')
  const [unnamed, setUnnamed] = useState(false)
  const [vault, setVault] = useState<CloudServer | null>(null)
  const load = useRef(props.loadServers)
  load.current = props.loadServers
  useEffect(() => {
    load.current()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load.current() }, refreshMs)
    return () => { clearInterval(timer) }
  }, [refreshMs])
  const send = async (server: CloudServer, action: CloudServerAction) => {
    setSending(server.id)
    setOutcome(null)
    const accepted = await props.controlServer(server, action)
    setSending(null)
    setErasing(null)
    setOutcome(accepted ? 'sent' : 'failed')
  }
  const rename = async (server: CloudServer) => {
    setSending(server.id)
    setUnnamed(false)
    const stored = await props.renameServer(server, name.trim())
    setSending(null)
    if (stored) setRenaming(null)
    setUnnamed(!stored)
  }
  if (vault !== null) return <main className={base.page} data-verboo-page="vault">
    <VaultPage {...props} locale={locale} server={vault} onBack={() => { setVault(null) }} />
  </main>
  const until = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  return <main className={base.page} data-verboo-page="servers">
    <PageHead title={t('servers')} description={t('serversSubtitle')} t={t} onRefresh={() => {
      props.loadServers()
      props.refreshServerUsage()
    }} />
    {outcome !== null && <Notice text={t(outcome === 'sent' ? 'serverCommandSent' : 'serverCommandFailed')} error={outcome === 'failed'} icon="circle-check" />}
    {failed && <Notice error text={t('serversFailed')} retry={props.loadServers} label={t('retry')} />}
    {servers === null ? !failed && <Busy label={t('loading')} /> : <>
      {servers.servers.length === 0 && servers.waiting === 0 && <p className={css.muted}>{t('serversEmpty')}</p>}
      <ul className={css.list} aria-label={t('servers')}>
        {servers.servers.map((server) => {
          const stopped = server.status === 'stopped'
          const busy = sending !== null
          return <li key={server.id} className={css.server}>
            <div className={css.heading}>
              <div>
                <div className={css.name}>
                  <h2>{server.name}</h2>
                  <button type="button" className={base.iconButton} aria-label={`${t('serverRename')}: ${server.name}`} title={t('serverRename')}
                    onClick={() => {
                      setName(server.name)
                      setUnnamed(false)
                      setRenaming(server)
                    }}><Glyph name="pencil" size={14} /></button>
                </div>
                {server.plan && <p className={css.muted}>{server.plan.name}, {t('serverSpecs', {
                  cpu: String(server.plan.vcpu), memory: String(server.plan.memoryGb), disk: String(server.plan.diskGb),
                })}</p>}
              </div>
              <span className={css.status} data-status={server.status}>
                {(server.status === 'creating' || server.status === 'reinstalling') && <Glyph name="loader-circle" size={14} className={base.spin} />}
                {t(states[server.status])}
              </span>
            </div>
            {server.status === 'running' && <Usage {...props} server={server} />}
            <dl className={css.facts}>
              {server.address && <div><dt>{t('serverAddress')}</dt><dd className={css.address}>{server.address}</dd></div>}
              {server.status !== 'creating' && <div><dt>{t('serverUntil')}</dt><dd>{until.format(new Date(server.expiresAt))}</dd></div>}
            </dl>
            {server.emailNotices !== null && <EmailNotices server={server} setServerNotices={props.setServerNotices} t={t} />}
            <div className={css.actions}>
              {server.status === 'running' && <button type="button" className={base.secondary} onClick={() => { setVault(server) }}>
                <Glyph name="shield-check" size={14} />{t('vault')}
              </button>}
              {(stopped || server.status === 'running') && <>
                <button type="button" className={base.secondary} disabled={busy}
                  onClick={() => { void send(server, stopped ? 'start' : 'stop') }}>{t(stopped ? 'serverStart' : 'serverStop')}</button>
                {!stopped && <button type="button" className={base.secondary} disabled={busy}
                  onClick={() => { void send(server, 'restart') }}>{t('serverRestart')}</button>}
                <button type="button" className={base.textButton} data-tone="danger" disabled={busy}
                  onClick={() => { setTyped(''); setErasing(server) }}>{t('serverReinstall')}</button>
              </>}
              {server.renewable && <button type="button" className={base.textButton} onClick={props.openServersSite}>
                {t('serverRenew')}<Glyph name="external-link" size={13} />
              </button>}
              {(stopped || server.status === 'running') && <PinServer server={server} t={t}
                usePinnedServers={props.usePinnedServers} pinServer={props.pinServer} />}
            </div>
          </li>
        })}
      </ul>
      {(servers.canBuy || servers.waiting > 0) && <div className={css.buy}>
        <p className={css.muted}>{t(servers.waiting > 0 ? 'serversWaiting' : 'serversBuyHint')}</p>
        <button type="button" className={base.primary} onClick={props.openServersSite}>
          {t(servers.waiting > 0 ? 'serversCreate' : 'serversBuy')}<Glyph name="external-link" size={14} />
        </button>
      </div>}
    </>}
    <Modal open={renaming !== null} onClose={() => { setRenaming(null) }} title={t('serverRename')}
      closeLabel={t('close')} className={base.confirmDialog as string}
      footer={<>
        <button type="button" className={base.secondary} onClick={() => { setRenaming(null) }}>{t('cancel')}</button>
        <button type="submit" form="verboo-server-name" className={base.primary} disabled={name.trim() === '' || sending !== null}>{t('save')}</button>
      </>}>
      <form id="verboo-server-name" className={base.connectForm} onSubmit={(event) => {
        event.preventDefault()
        if (renaming !== null && name.trim() !== '' && sending === null) void rename(renaming)
      }}>
        <label htmlFor="verboo-server-name-field">{t('serverName')}</label>
        <input id="verboo-server-name-field" value={name} maxLength={MAX_NAME} autoComplete="off" data-modal-autofocus
          onChange={(event) => { setName(event.target.value) }} />
        {unnamed && <p className={base.error} role="alert">{t('serverRenameFailed')}</p>}
      </form>
    </Modal>
    <Modal open={erasing !== null} onClose={() => { setErasing(null) }} title={t('serverReinstallTitle', { name: erasing?.name ?? '' })}
      description={t('serverReinstallDescription')} closeLabel={t('close')} className={base.confirmDialog as string}
      footer={<>
        <button type="button" className={base.secondary} onClick={() => { setErasing(null) }}>{t('cancel')}</button>
        <button type="button" className={base.primary} disabled={erasing === null || typed !== erasing.name || sending !== null}
          onClick={erasing === null ? undefined : () => { void send(erasing, 'reinstall') }}>{t('serverReinstallAction')}</button>
      </>}>
      <label className={css.confirm}>
        <span>{t('serverReinstallConfirm', { name: erasing?.name ?? '' })}</span>
        <Input value={typed} autoComplete="off" onChange={(event) => { setTyped(event.target.value) }} />
      </label>
    </Modal>
  </main>
}
