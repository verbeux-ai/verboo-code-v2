import { useEffect, useRef, useState } from 'react'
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

  useEffect(() => {
    const native = globalThis.__VERBOO_DESKTOP__
    if (!native?.openSupportChat) return
    const current = new SupportChat(native)
    chat.current = current
    return () => {
      chat.current = null
      current.dispose()
    }
  }, [])

  const open = async () => {
    const current = chat.current
    if (!current || opening) return
    setOpening(true)
    const opened = await current.open(getSupportIdentity, {
      title: t('supportChat'), loading: t('supportChatLoading'), unavailable: t('supportChatUnavailable'),
    })
    if (chat.current === current) {
      setFailed(!opened)
      setOpening(false)
    }
  }

  return <>
    <Tooltip portal label={t('supportChat')}>
      <button type="button" className={css.navRow} aria-label={t('supportChat')} aria-haspopup="dialog"
        disabled={opening} aria-busy={opening} onClick={() => { void open() }}>
        <Glyph name={opening ? 'loader-circle' : 'message-square'} className={opening ? css.spin : undefined} />
      </button>
    </Tooltip>
    <Modal open={failed} onClose={() => { setFailed(false) }} title={t('supportChat')}
      description={t('supportChatUnavailable')} closeLabel={t('close')}
      footer={<button type="button" className={css.secondary} onClick={() => { setFailed(false) }}>
        {t('close')}
      </button>} />
  </>
}
