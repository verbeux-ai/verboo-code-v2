import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-external-links/client'
import css from './WindowZoom.module.css'

const MIN = 50
const MAX = 300
const DEFAULT = 100
const STEP = 10
const HIDE_AFTER = 2400
type Adjustment = -1 | 1 | 0
type Zoom = NonNullable<NonNullable<typeof globalThis.__VERBOO_DESKTOP__>['zoom']>

function shortcut(event: KeyboardEvent, mac: boolean): Adjustment | undefined {
  if (event.defaultPrevented || event.isComposing || event.altKey
    || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return undefined
  if (event.key === '+' || event.key === '=' && !event.shiftKey || event.code === 'NumpadAdd') return 1
  if (event.shiftKey) return undefined
  if (event.key === '-' || event.code === 'NumpadSubtract') return -1
  if (event.key === '0' || event.code === 'Numpad0') return 0
  return undefined
}

function ZoomControls({ zoom, t }: PropsLocale<'verboo'> & { zoom: Zoom }) {
  const [percent, setPercent] = useState(DEFAULT)
  const [visible, setVisible] = useState(false)
  const [failed, setFailed] = useState(false)
  const current = useRef(DEFAULT)
  const pending = useRef(Promise.resolve())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hovered = useRef(false)
  const focused = useRef(false)
  const mounted = useRef(false)

  const scheduleHide = useCallback(() => {
    clearTimeout(timer.current)
    if (!hovered.current && !focused.current) timer.current = setTimeout(() => { setVisible(false) }, HIDE_AFTER)
  }, [])

  const adjust = useCallback((delta: Adjustment) => {
    pending.current = pending.current.then(async () => {
      const isMounted = () => mounted.current
      if (!isMounted()) return
      const previous = current.current
      const next = delta === 0 ? DEFAULT : Math.min(MAX, Math.max(MIN, previous + delta * STEP))
      try {
        if (next !== previous) await zoom.set(next)
        current.current = next
        if (!isMounted()) return
        setPercent(next)
        setFailed(false)
      } catch {
        if (!isMounted()) return
        setFailed(true)
      }
      setVisible(true)
      scheduleHide()
    })
  }, [scheduleHide, zoom])

  useEffect(() => {
    mounted.current = true
    const mac = /Mac/.test(navigator.platform)
    pending.current = zoom.read().then((value) => {
      if (!mounted.current) return
      current.current = value
      setPercent(value)
    }).catch(() => {})
    const keydown = (event: KeyboardEvent) => {
      const delta = shortcut(event, mac)
      if (delta === undefined) return
      event.preventDefault()
      event.stopPropagation()
      adjust(delta)
    }
    window.addEventListener('keydown', keydown, true)
    return () => {
      mounted.current = false
      window.removeEventListener('keydown', keydown, true)
      clearTimeout(timer.current)
    }
  }, [adjust, zoom])

  if (!visible) return null
  return createPortal(<div className={css.controls} data-verboo-window-zoom="" data-no-window-drag=""
    role="group" aria-label={t('windowZoom')}
    onMouseEnter={() => { hovered.current = true; scheduleHide() }}
    onMouseLeave={() => { hovered.current = false; scheduleHide() }}
    onFocus={() => { focused.current = true; scheduleHide() }}
    onBlur={(event) => {
      if (event.currentTarget.contains(event.relatedTarget)) return
      focused.current = false
      scheduleHide()
    }}>
    <button type="button" aria-label={t('windowZoomOut')} disabled={percent === MIN} onClick={() => { adjust(-1) }}>−</button>
    <span className={css.percent} role="status">{percent}%</span>
    <button type="button" aria-label={t('windowZoomIn')} disabled={percent === MAX} onClick={() => { adjust(1) }}>+</button>
    <button type="button" className={css.reset} disabled={percent === DEFAULT} onClick={() => { adjust(0) }}>{t('windowZoomReset')}</button>
    {failed && <span className={css.failure} role="alert">{t('windowZoomFailed')}</span>}
  </div>, document.body)
}

/** App zoom is provided by the owned desktop webview. */
export function WindowZoom(props: PropsLocale<'verboo'>) {
  const zoom = globalThis.__VERBOO_DESKTOP__?.zoom
  return zoom ? <ZoomControls {...props} zoom={zoom} /> : null
}
