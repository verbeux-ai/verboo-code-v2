/** Browser tab of a conversation that works on a server: the page runs there, and this computer shows and controls it. */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular, IconDownloadOutlineRegular,
  IconEllipsisOutlineRegular, IconLinkOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, Menu, StateDot, Tooltip,
  writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ServerBrowserDownload, ServerBrowserState, ServerBrowserTab } from '@deepseek-ai/dsh-api-verboo-product/types'
import { parseBrowserAddress, type BrowserAddressFailure } from '../browser/url.ts'
import { copyLater, readClipboard } from './clipboard.ts'
import { pasteKeys } from './keys.ts'
import type { ServerBrowserView, ServerRoom } from './room.ts'
import { ServerPage, type PageHandle } from './ServerPage.tsx'
import { ForgetSite, PageFiles, PagePopupView, PageQuestion } from './ServerPopups.tsx'
import frame from '../view/Browser.module.css'
import css from './ServerBrowser.module.css'

/** What the tab needs of the browser on a server. */
export interface ServerBrowserInjected {
  readonly server: ServerRoom
  readonly hooks: { readonly serverBrowser: HostObservable<ServerBrowserView> }
  /** Uncover the conversation when this tab is in front of it. */
  readonly showConversation: () => void
}

/** Props of the tab while its conversation works on a server. */
export type ServerBrowserBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sidebarBrowser'> & InjectFace<ServerBrowserInjected>
type T = ServerBrowserBodyProps['t']

const MAC = /mac|iphone|ipad/iu.test(navigator.userAgent)
/** Help that this version can describe. Another one is shown as help in general. */
const ASKS = ['sign-in', 'captcha', 'verification-code', 'payment', 'choice'] as const

function siteOf(url: string | undefined): string {
  return url !== undefined && URL.canParse(url) ? new URL(url).host : ''
}

/** A page that was never opened has no address worth showing. */
function addressOf(tab: ServerBrowserTab | undefined): string {
  return tab === undefined || tab.url === 'about:blank' ? '' : tab.url
}

/**
 * Show and control the browser of a conversation on its server.
 * @param props - tab, room of the conversation and labels.
 * @returns controls around the live page.
 */
export function ServerBrowserBody(props: ServerBrowserBodyProps): ReactNode {
  const { server: room, useServerBrowser, useTabInfo, t } = props
  const view = useServerBrowser(value => value)
  const running = props.useSession(session => session.running)
  const { tab, sidebar } = useTabInfo()
  const pending: string | undefined = props.useSessionStatus(all => all.get(props.sessionId)?.pendingInteraction?.kind)
  const { page, connection } = view
  const active = page?.tabs.find(one => one.id === page.active)
  const address = addressOf(active)
  const site = siteOf(address)
  const ready = connection === 'open' && page !== undefined
  const asksHere = ready && page.ask !== undefined && (sidebar.fullscreen || pending !== 'server-request')

  const [draft, setDraft] = useState<{ readonly key: string; readonly value: string }>()
  const [failure, setFailure] = useState<{ readonly key: string; readonly reason: BrowserAddressFailure }>()
  const [menu, setMenu] = useState(false)
  const [downloads, setDownloads] = useState(false)
  const [forget, setForget] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const key = `${active?.id ?? ''} ${address}`
  const field = useRef<HTMLInputElement>(null)
  const live = useRef<PageHandle>(null)
  const focusPage = (): void => { live.current?.focus() }

  useEffect(() => tab.actions.bindCommands({ refresh: () => { room.send({ type: 'reload' }) } }), [tab.actions, room])
  const wanted = tab.navigation.params?.url
  useEffect(() => {
    if (wanted === undefined) return
    const parsed = parseBrowserAddress(wanted)
    if (parsed.ok) room.want(`${tab.id} ${parsed.target.url}`, parsed.target.url)
  }, [room, tab.id, wanted])

  // A download begins in the page, so its list opens by itself.
  const count = page?.downloads.length ?? 0
  const known = useRef<number>()
  useEffect(() => {
    if (page === undefined) return
    if (known.current !== undefined && count > known.current) setDownloads(true)
    known.current = count
  }, [count, page === undefined])

  useEffect(() => { setNotice(undefined) }, [key])
  useEffect(() => { setForget(undefined) }, [site])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const parsed = parseBrowserAddress(draft?.key === key ? draft.value : address)
    if (!parsed.ok) { setFailure({ key, reason: parsed.reason }); return }
    setFailure(undefined)
    setDraft(undefined)
    room.send({ type: 'open', url: parsed.target.url })
    focusPage()
  }
  const copied = (done: Promise<boolean>): void => { void done.then((ok) => { setNotice(ok ? undefined : t('server.copy-nothing')) }) }
  const actions = {
    copy: (cut: boolean) => { copied(copyLater(room.copy(cut))) },
    copyLink: (url: string) => { copied(writeClipboard(url)) },
    paste: () => {
      void readClipboard().then((text) => {
        if (text === undefined) setNotice(t('server.paste-keys', { keys: pasteKeys(MAC) }))
        else if (text !== '') room.send({ type: 'paste', text })
      })
    },
  }
  const dialog = ready ? page.dialog : undefined
  const chooser = ready ? page.chooser : undefined
  const cover = coverOf(view, active, address)
  const blocked = !ready || cover !== undefined || dialog !== undefined || chooser !== undefined || forget !== undefined
  const loading = active?.loading === true
  const refused = failure?.key === key ? failure.reason : undefined

  return <div className={frame.root} data-server-browser={connection}>
    <form className={`${frame.toolbar} ${css.bar}`} onSubmit={submit}>
      <button type="button" className={frame.tool} aria-label={t('back')} title={t('back')} disabled={!ready || !page.back}
        onClick={() => { room.send({ type: 'back' }) }}><IconChevronLeftOutlineRegular /></button>
      <button type="button" className={frame.tool} aria-label={t('forward')} title={t('forward')} disabled={!ready || !page.forward}
        onClick={() => { room.send({ type: 'forward' }) }}><IconChevronRightOutlineRegular /></button>
      <Tooltip label={t(loading ? 'server.stop' : 'reload')} shortcutKeys={loading ? undefined : tab.refreshShortcut?.keys} side="bottom" delayMs={500}>
        <button type="button" className={frame.tool} aria-label={t(loading ? 'server.stop' : 'reload')}
          aria-keyshortcuts={loading ? undefined : tab.refreshShortcut?.aria} disabled={!ready || address === ''}
          onClick={() => { room.send({ type: loading ? 'stop' : 'reload' }) }}>
          {loading ? <IconCloseOutlineRegular /> : <IconRefreshOutlineRegular />}
        </button>
      </Tooltip>
      <div className={frame.addressBox}>
        <input ref={field} className={frame.address} value={draft?.key === key ? draft.value : address} aria-label={t('address.placeholder')}
          placeholder={t('address.placeholder')} spellCheck={false} autoCapitalize="off" autoCorrect="off" disabled={!ready}
          aria-invalid={refused !== undefined} onFocus={(event) => { event.currentTarget.select() }}
          onChange={(event) => { setDraft({ key, value: event.currentTarget.value }); setFailure(undefined) }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || draft === undefined) return
            event.stopPropagation()
            setDraft(undefined)
            setFailure(undefined)
          }} />
        <button type="submit" className={`${frame.tool} ${frame.addressGo}`} aria-label={t('go')} title={t('go')}
          onMouseDown={(event) => { event.preventDefault() }}><IconLinkOutlineRegular /></button>
      </div>
      {ready && <Control page={page} running={running && pending === undefined} room={room} focusPage={focusPage} t={t} />}
      {count > 0 && <Tooltip label={t('downloads.title')} side="bottom" delayMs={400}>
        <button type="button" className={`${frame.tool} ${frame.changeButton}`} aria-label={t('downloads.title')} aria-pressed={downloads}
          onClick={() => { setDownloads(!downloads) }}><IconDownloadOutlineRegular size={16} /></button>
      </Tooltip>}
      <Menu open={menu} portal align="end" onClose={() => { setMenu(false) }} anchor={
        <button type="button" className={frame.tool} aria-label={t('server.more')} title={t('server.more')} aria-haspopup="menu" aria-expanded={menu}
          disabled={!ready} onClick={() => { setMenu(!menu) }}><IconEllipsisOutlineRegular /></button>}
      items={[
        { id: 'tab', label: t('server.new-tab') },
        ...site === '' ? [] : [{ type: 'separator' as const, id: 'before-site' }, { id: 'forget', label: t('server.forget', { site }) }],
      ]}
      onSelect={(id) => {
        setMenu(false)
        if (id === 'tab') { room.newTab(); field.current?.focus() }
        else setForget(site)
      }} />
    </form>
    {page !== undefined && page.tabs.length > 1 && <Tabs tabs={page.tabs} active={page.active} disabled={!ready} room={room} t={t} />}
    {downloads && page !== undefined && count > 0 && <Downloads entries={page.downloads} room={room} t={t} />}
    {/* The conversation beside this tab shows the same request. In full screen nothing else does. */}
    {asksHere && <Ask ask={page.ask} room={room} t={t} />}
    {!asksHere && sidebar.fullscreen && pending !== undefined && <div className={css.ask} role="alert">
      <div>{t('server.conversation-waits')}</div>
      <Button size="sm" variant="primary" onClick={props.showConversation}>{t('server.show-conversation')}</Button>
    </div>}
    {refused !== undefined && <div className={frame.failure} role="alert">{t(`error.${refused}`)}</div>}
    {notice !== undefined && <div className={css.notice} role="status">{notice}</div>}
    <div className={frame.content} aria-busy={loading || connection === 'connecting'}>
      <ServerPage room={room} visible={tab.visible} painted={view.painted && cover === undefined} cursor={view.cursor}
        mac={MAC} blocked={blocked}
        label={t('server.page', { title: active?.title || site })} hint={t('server.leave')} handle={live} copy={actions.copy}
        leave={() => { field.current?.focus() }}>
        {place => view.popup !== undefined && page !== undefined && !blocked && <PagePopupView popup={view.popup} place={place} room={room}
          page={page} actions={actions} focusPage={focusPage} t={t} />}
      </ServerPage>
      {cover !== undefined && <section className={css.cover} role="status">
        {cover.busy && <StateDot state="ongoing" />}
        <p>{t(cover.title)}</p>
        {cover.detail !== undefined && <small>{t(cover.detail)}</small>}
        {cover.retry && <Button size="sm" variant="outline" onClick={() => { room.send({ type: 'reload' }) }}>{t('server.retry')}</Button>}
      </section>}
      {cover === undefined && connection !== 'open' && <div className={css.lost} role="status"><StateDot state="ongoing" size={12} />{t('server.lost')}</div>}
      {cover === undefined && ready && !view.painted && <div className={frame.placeholder}><div className={frame.start}>{t('loading')}</div></div>}
      {dialog !== undefined && <PageQuestion key={`${dialog.type} ${dialog.message}`} dialog={dialog} site={site || t('type.label')} t={t}
        answer={(accept, text, user) => { room.send({ type: 'dialog', accept, text, user }); focusPage() }} />}
      {dialog === undefined && chooser !== undefined && <PageFiles multiple={chooser.multiple} site={site} room={room} t={t} />}
      {dialog === undefined && chooser === undefined && forget !== undefined && <ForgetSite site={forget} t={t}
        onCancel={() => { setForget(undefined); focusPage() }}
        onForget={() => { setForget(undefined); room.send({ type: 'site.clear' }); focusPage() }} />}
    </div>
  </div>
}

interface Cover {
  readonly title: Parameters<T>[0]
  readonly detail?: Parameters<T>[0]
  readonly busy?: boolean
  readonly retry?: boolean
}

const faultText = (fault: NonNullable<ServerBrowserTab['fault']>): Cover['title'] => `server.fault-${fault}`

/** What replaces the page, when there is none to show. */
function coverOf(view: ServerBrowserView, active: ServerBrowserTab | undefined, address: string): Cover | undefined {
  if (view.connection === 'unavailable') return { title: 'server.unavailable', detail: 'server.unavailable-detail' }
  if (view.connection === 'preparing') return { title: 'server.preparing', detail: 'server.preparing-detail', busy: true }
  if (view.page === undefined) return { title: 'server.connecting', busy: true }
  if (active?.fault !== undefined) return { title: faultText(active.fault), retry: view.connection === 'open' }
  if (address === '' && active?.loading !== true) return { title: 'server.start', detail: 'server.start-detail' }
  return undefined
}

function Tabs({ tabs, active, disabled, room, t }: {
  readonly tabs: readonly ServerBrowserTab[]
  readonly active: string | undefined
  readonly disabled: boolean
  readonly room: ServerRoom
  readonly t: T
}): ReactNode {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active])
  const nameOf = (one: ServerBrowserTab): string => one.title || siteOf(addressOf(one)) || t('server.new-tab')
  return <div className={css.tabs}>
    <div ref={list} role="tablist" aria-label={t('server.tabs')} className={css.tabList} onKeyDown={(event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      const next = all[all.indexOf(event.target as HTMLButtonElement) + step]
      if (step === 0 || next === undefined) return
      event.preventDefault()
      next.focus()
      next.click()
    }}>
      {tabs.map(one => <div key={one.id} className={css.tab} data-active={one.id === active || undefined}>
        <button type="button" role="tab" aria-selected={one.id === active} tabIndex={one.id === active ? 0 : -1} title={nameOf(one)} disabled={disabled}
          onClick={() => { room.send({ type: 'tab.select', tab: one.id }) }}>{nameOf(one)}</button>
        <button type="button" className={css.tabClose} aria-label={t('server.close-tab', { title: nameOf(one) })} disabled={disabled}
          tabIndex={one.id === active ? 0 : -1} onClick={() => { room.send({ type: 'tab.close', tab: one.id }) }}><IconCloseOutlineRegular size={12} /></button>
      </div>)}
    </div>
    <button type="button" className={frame.tool} aria-label={t('server.new-tab')} title={t('server.new-tab')} disabled={disabled}
      onClick={room.newTab}><IconPlusOutlineRegular size={14} /></button>
  </div>
}

/** What the assistant needs from the user. */
function Ask({ ask: { id, reason, message }, room, t }: {
  readonly ask: NonNullable<ServerBrowserState['ask']>
  readonly room: ServerRoom
  readonly t: T
}): ReactNode {
  return <div className={css.ask} role="alert">
    <div><div>{t(`server.ask-${ASKS.find(one => one === reason) ?? 'other'}`)}</div>{message !== '' && <small>{message}</small>}</div>
    <Button size="sm" variant="primary" onClick={() => { room.send({ type: 'ask.done', id }) }}>{t('server.done')}</Button>
  </div>
}

/**
 * Who uses the page. It changes often while the assistant works, so it takes
 * its place from the address and the page keeps its size.
 */
function Control({ page, running, room, focusPage, t }: {
  readonly page: ServerBrowserState
  readonly running: boolean
  readonly room: ServerRoom
  readonly focusPage: () => void
  readonly t: T
}): ReactNode {
  if (page.ask !== undefined || !page.attached || !page.user && !running) return null
  return <div className={css.control}>
    <span role="status" title={page.user ? t('server.waits') : undefined}>{t(page.user ? 'control.user' : 'server.assistant')}</span>
    <Button variant="outline" size="sm" onClick={() => {
      room.send({ type: page.user ? 'give' : 'take' })
      if (!page.user) focusPage()
    }}>{t(page.user ? 'control.resume' : 'control.take')}</Button>
  </div>
}

function Downloads({ entries, room, t }: {
  readonly entries: readonly ServerBrowserDownload[]
  readonly room: ServerRoom
  readonly t: T
}): ReactNode {
  const [saved, setSaved] = useState<Readonly<Record<string, 'saving' | 'saved' | 'save-failed'>>>({})
  const save = async (entry: ServerBrowserDownload): Promise<void> => {
    setSaved(known => ({ ...known, [entry.id]: 'saving' }))
    const result = await room.save(entry).catch(() => ({ ok: false } as const))
    setSaved(known => ({ ...known, [entry.id]: result.ok ? 'saved' : 'save-failed' }))
  }
  return <section className={frame.downloads} aria-label={t('downloads.title')}>
    <ul aria-live="polite">{entries.toReversed().map((entry) => {
      const state = saved[entry.id]
      const percent = entry.status === 'downloading' && entry.size > 0 ? Math.min(99, Math.floor(entry.received / entry.size * 100)) : undefined
      return <li key={entry.id}>
        <div><span title={entry.name}>{entry.name}</span>
          <small role={state === 'save-failed' ? 'alert' : undefined}>
            {state === undefined ? t(`downloads.${entry.status}`) : t(`server.${state}`)}{percent !== undefined && ` ${percent}%`}
          </small></div>
        {entry.status === 'complete' && state !== 'saved' && <Button size="sm" disabled={state === 'saving'} onClick={() => { void save(entry) }}>
          {t('server.save')}</Button>}
      </li>
    })}</ul>
  </section>
}
