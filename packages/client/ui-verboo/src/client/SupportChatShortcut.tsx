import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SidebarProps } from './contracts.ts'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'
import { SupportChat } from './support-chat.ts'

/** Signed-in desktop shortcut for the Verboo support inbox. */
export function SupportChatShortcut({ t, getSupportIdentity }: Pick<SidebarProps, 't' | 'getSupportIdentity'>) {
  const chat = useRef<SupportChat | null>(null)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const [unread, setUnread] = useState(0)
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
      if (event.unread !== null) setUnread(event.unread)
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

  const open = async () => {
    const current = chat.current
    if (!current || opening) return
    setOpening(true)
    const opened = await current.open(getSupportIdentity, { title, loading, unavailable })
    if (chat.current === current) {
      if (opened) setNotice(false)
      setFailed(!opened)
      setOpening(false)
    }
  }

  let label = title
  if (unread === 1) label = t('supportUnreadOne')
  if (unread > 1) label = t('supportUnread', { count: String(unread) })
  return <>
    <Tooltip portal label={label}>
      <button type="button" className={css.navRow} aria-label={label} aria-haspopup="dialog"
        disabled={opening} aria-busy={opening} onClick={() => { void open() }}>
        <Glyph name={opening ? 'loader-circle' : 'message-square'} className={opening ? css.spin : undefined} />
        {unread > 0 && <span className={css.supportUnread} aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </button>
    </Tooltip>
    {notice && createPortal(<div className={css.supportNotice}>
      <Glyph name="message-square" size={16} />
      <p role="status">{t('supportNewReply')}</p>
      <button type="button" className={css.textButton} disabled={opening} onClick={() => { void open() }}>
        {t('supportViewReply')}
      </button>
      <button type="button" className={css.iconButton} aria-label={t('supportDismissNotice')} onClick={() => { setNotice(false) }}>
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
