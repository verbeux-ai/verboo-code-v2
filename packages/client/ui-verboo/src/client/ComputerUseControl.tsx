/** Composer control that turns computer control on and off. */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MenuSurface, Switch, useAnchoredPosition, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ComputerUse, ComputerUseSnapshot } from './computer-use.ts'
import { Glyph } from './Glyph.tsx'
import css from './ComputerUseControl.module.css'

/** State and actions of the native computer control. */
export interface ComputerUseInjected {
  hooks: { computerUse: HostObservable<ComputerUseSnapshot> }
  computer: Pick<ComputerUse, 'refresh' | 'set' | 'setShortcut' | 'requestPermission' | 'toggleBar'>
}

/** Props of the composer control. */
export type ComputerUseControlProps =
  PropsRuntime<'conversation.input.left'> & PropsLocale<'verboo'> & InjectFace<ComputerUseInjected>

/**
 * Write a native combination the way each system prints it.
 * @param shortcut - combination such as `ctrl+space`.
 * @param mac - whether the keys use macOS symbols.
 * @param space - localized name of the space bar.
 * @returns the text on the button.
 */
export function shortcutLabel(shortcut: string, mac: boolean, space: string): string {
  const symbols: Record<string, string> = mac ? { ctrl: '⌃', alt: '⌥', shift: '⇧' } : { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' }
  return shortcut.split('+').map(key => key === 'space' ? space : symbols[key] ?? key).join(mac ? ' ' : ' + ')
}

/** Show whether conversations may control applications, and change it. */
export function ComputerUseControl({ useComputerUse, computer, t }: ComputerUseControlProps) {
  const { native: state, failed } = useComputerUse(value => value)
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const position = useAnchoredPosition({ open, anchorRef, panelRef, side: 'top', gap: 8, margin: 12, layoutKey: JSON.stringify([state, failed]) })
  useDismissOnOutsidePointer(anchorRef, open, setOpen, panelRef)
  const { refresh } = computer
  useEffect(() => {
    if (!open) return
    refresh()
    // Permissions change in the settings of the system, while this window is in the background.
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('focus', refresh) }
  }, [open, refresh])
  useEffect(() => {
    if (!open) return
    // A permission button disappears with the focus, so the panel does not wait for its own key events.
    const close = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      anchorRef.current?.focus()
    }
    window.addEventListener('keydown', close, true)
    return () => { window.removeEventListener('keydown', close, true) }
  }, [open])
  if (state === null) return null
  const mac = /Mac/u.test(navigator.platform)
  const shared = state.stop === 'desktop'
  const label = state.on ? t('computerOn') : t('computerOff')
  return (
    <>
      <button ref={anchorRef} type="button" className={css.trigger} data-on={state.on} aria-haspopup="dialog"
        aria-expanded={open} aria-label={label} title={label} onClick={() => { setOpen(value => !value) }}>
        <Glyph name="monitor" />
      </button>
      {open && createPortal(
        <MenuSurface ref={panelRef} role="dialog" aria-label={t('computerTitle')} opaque className={css.panel}
          style={{ ...position, visibility: position === null ? 'hidden' : 'visible' }}>
          <div className={css.head}>
            <span className={css.title}>{t('computerTitle')}</span>
            <Switch checked={state.on} label={t('computerTitle')} onChange={computer.set} />
          </div>
          <p className={css.text}>{t('computerDescription')}</p>
          {failed && <p className={css.warning} role="alert">{t('computerFailed')}</p>}
          {state.on && !state.captureAllowed && shared && <p className={css.text}>{t('computerShareHint')}</p>}
          {state.on && !state.captureAllowed && (
            <div className={css.row}>
              <span>{t(shared ? 'computerShare' : 'computerCapture')}</span>
              <button type="button" className={css.action} onClick={() => { computer.requestPermission('capture') }}>{t('computerPermit')}</button>
            </div>
          )}
          {state.on && !state.inputAllowed && !shared && (
            <div className={css.row}>
              <span>{t('computerInput')}</span>
              <button type="button" className={css.action} onClick={() => { computer.requestPermission('input') }}>{t('computerPermit')}</button>
            </div>
          )}
          {state.on && (
            <>
              <div className={css.row}>
                <span>{t('computerBar')}</span>
                <button type="button" className={css.action} onClick={() => { setOpen(false); computer.toggleBar() }}>{t('computerBarOpen')}</button>
              </div>
              {state.shortcuts.length > 0 && (
                <label className={css.row}>
                  <span>{t('computerShortcut')}</span>
                  <select className={css.select} value={state.shortcut} onChange={(event) => { computer.setShortcut(event.target.value) }}>
                    {state.shortcuts.map(shortcut => (
                      <option key={shortcut} value={shortcut}>{shortcutLabel(shortcut, mac, t('computerSpace'))}</option>
                    ))}
                  </select>
                </label>
              )}
              {state.shortcutTaken && <p className={css.warning} role="status">{t('computerShortcutTaken')}</p>}
              <p className={css.text}>{t(shared ? 'computerStopDesktop' : 'computerStop')}</p>
            </>
          )}
        </MenuSurface>,
        document.body,
      )}
    </>
  )
}
