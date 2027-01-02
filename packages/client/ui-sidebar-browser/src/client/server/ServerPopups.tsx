/** Menus, pickers and questions that a page opens outside its picture. */
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Button, Menu, MenuSurface, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { ServerBrowserState } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { PagePlace } from './ServerPage.tsx'
import type { PagePopup, ServerRoom } from './room.ts'
import type { ServerFileRefusal } from './contracts.ts'
import css from './ServerBrowser.module.css'

type T = TranslateNS<'sidebarBrowser'>
type Of<Type extends PagePopup['type']> = Extract<PagePopup, { type: Type }>

/** What the menu of a place of the page can do. */
export interface PageMenuActions {
  copy(cut: boolean): void
  paste(): void
  copyLink(url: string): void
}

interface PopupProps {
  readonly popup: PagePopup
  readonly place: PagePlace
  readonly room: ServerRoom
  readonly page: ServerBrowserState
  readonly actions: PageMenuActions
  readonly focusPage: () => void
  readonly t: T
}

/**
 * Show what the page opened, where the page opened it.
 * @param props - popup, the place of the page and what the user can do.
 * @returns a menu or a picker.
 */
export function PagePopupView(props: PopupProps): ReactNode {
  const { popup } = props
  if (popup.type === 'select') return <Options {...props} popup={popup} />
  if (popup.type === 'pick') return <Picker key={`${popup.kind} ${popup.x} ${popup.y} ${popup.value}`} {...props} popup={popup} />
  return <PageMenu {...props} popup={popup} />
}

/** Letters typed within this time look for one option. */
const TYPING_MS = 800

function Options({ popup, place, room, focusPage }: PopupProps & { popup: Of<'select'> }): ReactNode {
  const typed = useRef({ text: '', at: 0 })
  const close = (): void => { room.send({ type: 'choose', index: -1 }); focusPage() }
  const items: MenuEntry[] = []
  for (const [index, option] of popup.options.entries()) {
    if (option.group !== undefined && option.group !== popup.options[index - 1]?.group) items.push({ type: 'label', id: `group ${index}`, text: option.group })
    items.push({ id: String(index), label: option.label || '\u00A0', disabled: option.disabled })
  }
  const find = (event: KeyboardEvent): void => {
    if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === ' ' && typed.current.text === '') return
    event.preventDefault()
    const now = Date.now()
    const text = (now - typed.current.at < TYPING_MS ? typed.current.text : '') + event.key.toLocaleLowerCase()
    typed.current = { text, at: now }
    const rows = (event.target as HTMLElement).closest('[role="menu"]')?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
    /* v8 ignore next -- keys arrive from the rows of the menu. */
    if (rows === undefined) return
    Array.from(rows).find(row => row.textContent.trim().toLocaleLowerCase().startsWith(text))?.focus()
  }
  return <div onKeyDown={find}>
    <Menu key={`${popup.x} ${popup.y}`} open anchor={null} portal opaque autoFocus compact minWidthFromAnchor
      getAnchorRect={() => place.rect(popup.x, popup.y, popup.width, popup.height)}
      items={items} selectedId={String(popup.selected)} onClose={close}
      onSelect={(id) => { room.send({ type: 'choose', index: Number(id) }); focusPage() }} />
  </div>
}

function PageMenu({ popup, place, room, page, actions, focusPage, t }: PopupProps & { popup: Of<'context'> }): ReactNode {
  const { link } = popup
  const items: MenuEntry[] = [
    ...link === undefined ? [] : [
      { id: 'open', label: t('server.open-link') }, { id: 'link', label: t('server.copy-link') }, { type: 'separator' as const, id: 'after-link' },
    ],
    ...popup.editable ? [{ id: 'cut', label: t('server.cut'), disabled: !popup.selected }] : [],
    ...popup.editable || popup.selected ? [{ id: 'copy', label: t('server.copy'), disabled: !popup.selected }] : [],
    ...popup.editable ? [{ id: 'paste', label: t('server.paste') }] : [],
    ...popup.editable || popup.selected ? [{ type: 'separator' as const, id: 'after-edit' }] : [],
    { id: 'back', label: t('back'), disabled: !page.back }, { id: 'forward', label: t('forward'), disabled: !page.forward }, { id: 'reload', label: t('reload') },
  ]
  const choose = (id: string): void => {
    room.dismiss()
    focusPage()
    if (id === 'open' && link !== undefined) room.send({ type: 'tab.new', url: link })
    else if (id === 'link' && link !== undefined) actions.copyLink(link)
    else if (id === 'copy' || id === 'cut') actions.copy(id === 'cut')
    else if (id === 'paste') actions.paste()
    else room.send({ type: id as 'back' | 'forward' | 'reload' })
  }
  return <Menu key={`${popup.x} ${popup.y}`} open anchor={null} portal opaque autoFocus contextual
    getAnchorRect={() => place.rect(popup.x, popup.y, 0, 0)} items={items} onSelect={choose}
    onClose={() => { room.dismiss(); focusPage() }} />
}

function Picker({ popup, place, room, focusPage, t }: PopupProps & { popup: Of<'pick'> }): ReactNode {
  const [value, setValue] = useState(popup.value)
  const card = useRef<HTMLDivElement>(null)
  const title = popup.kind === 'color' ? t('server.pick-color') : popup.kind === 'time' ? t('server.pick-time') : t('server.pick-date')
  const close = (): void => { room.dismiss(); focusPage() }
  const send = (text: string): void => { room.send({ type: 'pick', text }); focusPage() }
  useEffect(() => {
    const outside = (event: PointerEvent): void => { if (!card.current?.contains(event.target as Node)) room.dismiss() }
    document.addEventListener('pointerdown', outside, true)
    return () => { document.removeEventListener('pointerdown', outside, true) }
  }, [room])
  return <MenuSurface ref={card} compact opaque role="dialog" aria-label={title} className={css.picker}
    style={{ '--server-x': `${popup.x * place.zoom}px`, '--server-y': `${(popup.y + popup.height) * place.zoom + 4}px` } as React.CSSProperties}>
    <form onSubmit={(event) => { event.preventDefault(); send(value) }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
      <input autoFocus className={popup.kind === 'color' ? css.swatch : css.entry} type={popup.kind} aria-label={title} value={value} min={popup.min || undefined} max={popup.max || undefined}
        step={popup.step || undefined} onChange={(event) => { setValue(event.currentTarget.value) }} />
      <div className={css.cardActions}>
        {popup.kind !== 'color' && popup.value !== '' && <Button size="sm" onClick={() => { send('') }}>{t('server.clear')}</Button>}
        <Button type="submit" size="sm" variant="primary">{t('server.apply')}</Button>
      </div>
    </form>
  </MenuSurface>
}

/** One question in front of the page, which waits behind it. */
function Card({ title, detail, onCancel, onSubmit, children }: {
  readonly title: string
  readonly detail?: string | undefined
  readonly onCancel: () => void
  readonly onSubmit: () => void
  readonly children: ReactNode
}): ReactNode {
  const id = useId()
  return <div className={css.veil}>
    <form className={css.card} role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={detail === undefined ? undefined : `${id}-detail`}
      onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit() }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel() } }}>
      <h3 id={`${id}-title`}>{title}</h3>
      {detail !== undefined && detail !== '' && <p id={`${id}-detail`}>{detail}</p>}
      {children}
    </form>
  </div>
}

/**
 * Show a question of the page. The page waits for the answer.
 * @param props - question, the site that asks and the way back.
 * @returns a card in front of the page.
 */
export function PageQuestion({ dialog, site, answer, t }: {
  readonly dialog: NonNullable<ServerBrowserState['dialog']>
  readonly site: string
  readonly answer: (accept: boolean, text: string, user: string) => void
  readonly t: T
}): ReactNode {
  const [text, setText] = useState(dialog.value ?? '')
  const [user, setUser] = useState('')
  const auth = dialog.type === 'auth'
  const alone = dialog.type === 'alert'
  return <Card title={t(auth ? 'server.auth' : 'server.says', { site })} detail={dialog.message}
    onCancel={() => { answer(alone, '', '') }} onSubmit={() => { answer(true, text, user) }}>
    {auth && <input autoFocus className={css.entry} aria-label={t('server.username')} placeholder={t('server.username')} autoComplete="off" autoCapitalize="off"
      spellCheck={false} value={user} onChange={(event) => { setUser(event.currentTarget.value) }} />}
    {(auth || dialog.type === 'prompt') && <input autoFocus={!auth} className={css.entry} type={auth ? 'password' : 'text'} autoComplete="off"
      aria-label={auth ? t('server.password') : dialog.message} placeholder={auth ? t('server.password') : undefined}
      value={text} onChange={(event) => { setText(event.currentTarget.value) }} />}
    <div className={css.cardActions}>
      {!alone && <Button size="sm" onClick={() => { answer(false, '', '') }}>{t('change.cancel')}</Button>}
      <Button autoFocus={alone || dialog.type === 'confirm'} type="submit" size="sm" variant="primary">{t(auth ? 'server.sign-in' : 'server.ok')}</Button>
    </div>
  </Card>
}

/**
 * Ask for the files that the page waits for.
 * @param props - whether the page takes several, and the way to it.
 * @returns a card in front of the page.
 */
export function PageFiles({ multiple, site, room, t }: {
  readonly multiple: boolean
  readonly site: string
  readonly room: ServerRoom
  readonly t: T
}): ReactNode {
  const input = useRef<HTMLInputElement>(null)
  const [sending, setSending] = useState<AbortController>()
  const [refusal, setRefusal] = useState<ServerFileRefusal>()
  const live = useRef<AbortController>()
  useEffect(() => () => { live.current?.abort() }, [])
  const cancel = (): void => {
    if (sending === undefined) room.send({ type: 'chooser.cancel' })
    else sending.abort()
  }
  const upload = async (files: readonly File[]): Promise<void> => {
    if (files.length === 0) return
    const control = new AbortController()
    live.current = control
    setRefusal(undefined)
    setSending(control)
    const result = await room.upload(files, control.signal).catch(() => 'failed' as const)
    setSending(undefined)
    if (result !== null && !control.signal.aborted) setRefusal(result)
  }
  return <Card title={t(multiple ? 'server.files' : 'server.file', { site })} onCancel={cancel} onSubmit={() => { input.current?.click() }}>
    <input ref={input} type="file" hidden multiple={multiple} data-server-files="" onChange={(event) => {
      const files = [...event.currentTarget.files ?? []]
      event.currentTarget.value = ''
      void upload(files)
    }} />
    {refusal !== undefined && <p role="alert" className={css.refusal}>{t(`server.file-${refusal}`)}</p>}
    <div className={css.cardActions}>
      <Button size="sm" onClick={cancel}>{t('change.cancel')}</Button>
      <Button autoFocus type="submit" size="sm" variant="primary" disabled={sending !== undefined} aria-busy={sending !== undefined}>
        {t(sending === undefined ? multiple ? 'server.choose-files' : 'server.choose-file' : 'server.sending')}
      </Button>
    </div>
  </Card>
}

/**
 * Ask before the browser of the server forgets a site.
 * @param props - site and answers.
 * @returns a card in front of the page.
 */
export function ForgetSite({ site, onCancel, onForget, t }: {
  readonly site: string
  readonly onCancel: () => void
  readonly onForget: () => void
  readonly t: T
}): ReactNode {
  return <Card title={t('server.forget', { site })} detail={t('server.forget-detail', { site })} onCancel={onCancel} onSubmit={onForget}>
    <div className={css.cardActions}>
      <Button autoFocus size="sm" onClick={onCancel}>{t('change.cancel')}</Button>
      <Button type="submit" size="sm" variant="primary">{t('server.forget-action')}</Button>
    </div>
  </Card>
}
