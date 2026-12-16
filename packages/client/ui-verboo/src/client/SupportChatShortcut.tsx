import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SidebarProps } from './contracts.ts'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'
import { SupportChat } from './support-chat.ts'

/** Signed-in desktop shortcut for the Verboo support inbox. */
export function SupportChatShortcut({ t, getSupportIdentity, requestSupportWelcome, welcomePage }:
  Pick<SidebarProps, 't' | 'getSupportIdentity'> & Partial<Pick<SidebarProps, 'requestSupportWelcome'>> & { welcomePage?: boolean }) {
  const chat = useRef<SupportChat | null>(null)
  const welcomeChecked = useRef(false)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const [unread, setUnread] = useState(0)
  const [widgetReady, setWidgetReady] = useState(false)
  const [welcomeThread, setWelcomeThread] = useState<string>()
  const [dismissedWelcome, setDismissedWelcome] = useState(false)
  const [notice, setNotice] = useState(false)
  const title = t('supportChat')
  const loading = t('supportChatLoading')
  const unavailable = t('supportChatUnavailable')

  useEffect(() => {
    const native = globalThis.__VERBOO_DESKTOP__
    if (!native?.openSupportChat) return
    const current = new SupportChat(native)
    chat.current = current
    const unsubscribe = current.subscribe((event) => {
      if (event.unread !== null) {
        setWidgetReady(true)
        setUnread(event.unread)
      }
      if (event.reply) setNotice(true)
      else if (event.unread === 0) setNotice(false)
    })
    void current.prepare(getSupportIdentity, { title, loading, unavailable })
    return () => {
      chat.current = null
      unsubscribe?.()
      current.dispose()
    }
  }, [getSupportIdentity, title, loading, unavailable])

  useEffect(() => {
    if (!welcomePage || !widgetReady || !requestSupportWelcome || welcomeChecked.current) return

    const abort = new AbortController()
    let timer: number | undefined
    const request = requestSupportWelcome
    async function deliver(attempt: number) {
      let result: Awaited<ReturnType<typeof request>> = undefined
      try {
        result = await request(abort.signal)
      } catch {
        // Delaying or failing to deliver a welcome must leave support usable.
      }
      if (abort.signal.aborted) return
      if (result?.conversationId) {
        welcomeChecked.current = true
        setWelcomeThread(result.conversationId)
        setDismissedWelcome(false)
      } else if (result === null) {
        welcomeChecked.current = true
      } else if (attempt < 2 && (result === undefined || result.pending)) {
        timer = window.setTimeout(() => { void deliver(attempt + 1) }, 2_000 * (attempt + 1))
      }
    }
    void deliver(0)
    return () => {
      abort.abort()
      window.clearTimeout(timer)
    }
  }, [requestSupportWelcome, welcomePage, widgetReady])

  const open = async () => {
    const current = chat.current
    if (!current || opening) return
    setOpening(true)
    const opened = await current.open(getSupportIdentity, { title, loading, unavailable }, welcomeThread)
    if (chat.current === current) {
      if (opened) {
        setNotice(false)
        setWelcomeThread(undefined)
      }
      setFailed(!opened)
      setOpening(false)
    }
  }

  const unreadCount = Math.max(unread, welcomeThread ? 1 : 0)
  let label = title
  if (unreadCount === 1) label = t('supportUnreadOne')
  if (unreadCount > 1) label = t('supportUnread', { count: String(unreadCount) })
  return <>
    <Tooltip portal label={label}>
      <button type="button" className={css.navRow} aria-label={label} aria-haspopup="dialog"
        disabled={opening} aria-busy={opening} onClick={() => { void open() }}>
        <Glyph name={opening ? 'loader-circle' : 'message-square'} className={opening ? css.spin : undefined} />
        {unreadCount > 0 && <span className={css.supportUnread} aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      </button>
    </Tooltip>
    {(notice || (welcomeThread && !dismissedWelcome)) && createPortal(<div className={css.supportNotice}>
      <Glyph name="message-square" size={16} />
      <p role="status">{t('supportNewReply')}</p>
      <button type="button" className={css.textButton} disabled={opening} onClick={() => { void open() }}>
        {t('supportViewReply')}
      </button>
      <button type="button" className={css.iconButton} aria-label={t('supportDismissNotice')} onClick={() => { setNotice(false); setDismissedWelcome(true) }}>
        <Glyph name="x" size={14} />
      </button>
    </div>, document.body)}
    <Modal open={failed} onClose={() => { setFailed(false) }} title={title}
      description={unavailable} closeLabel={t('close')}
      footer={<button type="button" className={css.secondary} onClick={() => { setFailed(false) }}>
        {t('close')}
      </button>} />
  </>
}
