/** The picture of a page on a server, with the keyboard and the mouse of this computer on it. */
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react'
import type { ServerBrowserInput } from '@deepseek-ai/dsh-api-verboo-product/types'
import { keyInput, mouseButton, mouseModifiers, readKey } from './keys.ts'
import type { PageImage, ServerRoom, ServerScreen } from './room.ts'
import css from './ServerBrowser.module.css'

type Key = Parameters<typeof keyInput>[0]
type Mouse = Extract<ServerBrowserInput, { type: 'mouse' }>

/** Where the picture is now, for what is shown over it. */
export interface PagePlace {
  /** Pixels of the screen for each pixel of the page. */
  readonly zoom: number
  /** Turn a place of the page into one of the window. */
  rect(x: number, y: number, width: number, height: number): DOMRect | null
}

/** Actions on the page from the controls around it. */
export interface PageHandle {
  focus(): void
}

interface Props {
  readonly room: ServerRoom
  /** Someone is looking at the tab. */
  readonly visible: boolean
  readonly painted: boolean
  readonly cursor: string
  readonly label: string
  readonly hint: string
  readonly mac: boolean
  /** Something in front of the page waits for an answer. */
  readonly blocked: boolean
  /** Puts the focus back on the controls around the page. */
  readonly leave: () => void
  readonly copy: (cut: boolean) => void
  readonly handle: Ref<PageHandle>
  readonly children: (place: PagePlace) => ReactNode
}

/** Time without a new size before the page takes it. */
const SETTLE_MS = 120
/** Pixels for one line of a wheel that counts lines. */
const LINE = 32
const BUTTONS = { left: 1, right: 2, middle: 4, back: 8, forward: 16 } as const

/**
 * Show the page and pass on what the user does in it.
 * @param props - room, labels and what is over the page.
 * @returns picture of the page with an invisible field that takes the keyboard.
 */
export function ServerPage({ room, visible, painted, cursor, label, hint, mac, blocked, leave, copy, handle, children }: Props): ReactNode {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const page = useRef({ width: 1, height: 1 })
  const [space, setRoom] = useState({ width: 0, height: 0 })
  const [shape, setShape] = useState(page.current)
  const pressed = useRef(new Map<string, Key>())
  const drag = useRef<AbortController>()
  const waiting = useRef<{ move?: Mouse; wheel?: Mouse; frame?: number }>({})
  const hintId = useId()
  // Only someone who came with the keyboard needs to know how to leave with it.
  const [keyed, setKeyed] = useState(false)
  const expected = useRef(false)
  const enter = (): void => {
    expected.current = document.activeElement !== field.current
    field.current?.focus({ preventScroll: true })
  }
  const zoom = space.width === 0 ? 1 : Math.min(space.width / shape.width, space.height / shape.height)
  const zoomNow = useRef(zoom)
  zoomNow.current = zoom

  useImperativeHandle(handle, () => ({ focus: () => { enter() } }), [])

  useLayoutEffect(() => {
    const box = stage.current
    /* v8 ignore next -- the area of the page is attached before its effects run. */
    if (box === null) return
    if (!visible) return
    const screen: ServerScreen = {
      draw({ image, width, height }: PageImage) {
        const target = canvas.current
        /* v8 ignore next -- the room stops drawing here before the canvas leaves. */
        if (target === null) return
        if (target.width !== image.width || target.height !== image.height) {
          target.width = image.width
          target.height = image.height
        }
        target.getContext('2d')?.drawImage(image, 0, 0)
        if (page.current.width !== width || page.current.height !== height) setShape(page.current = { width, height })
      },
    }
    let timer: number | undefined
    const show = (): void => {
      const { clientWidth: width, clientHeight: height } = box
      if (document.hidden) room.hide(screen)
      else if (width > 0 && height > 0) room.show(screen, { width, height, scale: window.devicePixelRatio })
    }
    const measure = (): void => {
      const { clientWidth: width, clientHeight: height } = box
      setRoom(known => known.width === width && known.height === height ? known : { width, height })
      window.clearTimeout(timer)
      timer = window.setTimeout(show, SETTLE_MS)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    document.addEventListener('visibilitychange', show)
    setRoom({ width: box.clientWidth, height: box.clientHeight })
    show()
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      document.removeEventListener('visibilitychange', show)
      room.hide(screen)
    }
  }, [room, visible])

  const flush = (): void => {
    const { move, wheel, frame } = waiting.current
    if (frame !== undefined) cancelAnimationFrame(frame)
    waiting.current = {}
    if (move !== undefined) room.send(move)
    if (wheel !== undefined) room.send(wheel)
  }
  const later = (): void => { waiting.current.frame ??= requestAnimationFrame(flush) }
  const flushNow = useRef(flush)
  flushNow.current = flush

  const mouseAt = (event: globalThis.MouseEvent | MouseEvent, rest: Pick<Mouse, 'event'> & Partial<Mouse>): Mouse => {
    /* v8 ignore next -- events of the page come from its canvas. */
    const box = canvas.current?.getBoundingClientRect() ?? { left: 0, top: 0 }
    const held = drag.current === undefined ? 0 : event.buttons
    return {
      type: 'mouse', x: Math.round(Math.max(0, Math.min((event.clientX - box.left) / zoomNow.current, page.current.width - 1))),
      y: Math.round(Math.max(0, Math.min((event.clientY - box.top) / zoomNow.current, page.current.height - 1))),
      button: 'none', buttons: held, clicks: 0, deltaX: 0, deltaY: 0, modifiers: mouseModifiers(event, mac), ...rest,
    }
  }
  const mouseNow = useRef(mouseAt)
  mouseNow.current = mouseAt

  useEffect(() => {
    const box = stage.current
    /* v8 ignore next -- the area of the page is attached before its effects run. */
    if (box === null) return
    const wheel = (event: WheelEvent): void => {
      // The gesture that zooms the window is not for the page.
      event.preventDefault()
      if (event.ctrlKey) return
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : LINE
      const before = waiting.current.wheel
      waiting.current.wheel = mouseNow.current(event, {
        event: 'wheel', deltaX: (before?.deltaX ?? 0) + event.deltaX * unit, deltaY: (before?.deltaY ?? 0) + event.deltaY * unit,
      })
      waiting.current.frame ??= requestAnimationFrame(() => { flushNow.current() })
    }
    let finger: { x: number; y: number } | undefined
    const touch = (event: TouchEvent): void => {
      const one = event.touches[0]
      if (one === undefined) { finger = undefined; return }
      const before = event.type === 'touchmove' ? finger : undefined
      finger = { x: one.clientX, y: one.clientY }
      if (before === undefined) return
      event.preventDefault()
      const at = new globalThis.MouseEvent('mousemove', { clientX: one.clientX, clientY: one.clientY })
      room.send(mouseNow.current(at, { event: 'wheel', deltaX: before.x - one.clientX, deltaY: before.y - one.clientY }))
    }
    box.addEventListener('wheel', wheel, { passive: false })
    for (const type of ['touchstart', 'touchmove', 'touchend'] as const) box.addEventListener(type, touch, { passive: false })
    return () => {
      box.removeEventListener('wheel', wheel)
      for (const type of ['touchstart', 'touchmove', 'touchend'] as const) box.removeEventListener(type, touch)
      if (waiting.current.frame !== undefined) cancelAnimationFrame(waiting.current.frame)
      waiting.current = {}
      drag.current?.abort()
      drag.current = undefined
    }
  }, [room])

  const down = (event: MouseEvent): void => {
    event.preventDefault()
    if (blocked) return
    enter()
    setKeyed(false)
    flush()
    const button = mouseButton(event, mac)
    const holding = drag.current === undefined
    drag.current ??= new AbortController()
    const { signal } = drag.current
    room.send({ ...mouseAt(event, { event: 'down', button, clicks: Math.max(1, event.detail) }), buttons: event.buttons || BUTTONS[button] })
    if (!holding) return
    // The button may be released anywhere in the window.
    window.addEventListener('mousemove', (moved) => { waiting.current.move = mouseNow.current(moved, { event: 'move' }); later() }, { signal })
    window.addEventListener('mouseup', (released) => {
      flushNow.current()
      room.send(mouseNow.current(released, { event: 'up', button: mouseButton(released, mac), clicks: Math.max(1, released.detail) }))
      if (released.buttons === 0) { drag.current?.abort(); drag.current = undefined }
    }, { signal })
  }

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const action = readKey(event.nativeEvent, mac)
    if (action.do === 'native' || action.do === 'nothing') return
    event.preventDefault()
    event.stopPropagation()
    if (action.do === 'leave') leave()
    else if (action.do === 'copy') copy(action.cut)
    else if (action.do === 'text') room.send({ type: 'text', text: action.text })
    else if (action.do === 'press') {
      pressed.current.set(event.code, action.key)
      room.send(keyInput(action.key, 'down', event.repeat))
    } else {
      // macOS never tells that a key held with Command went up.
      for (const key of action.keys) { room.send(keyInput(key, 'down', event.repeat)); room.send(keyInput(key, 'up')) }
    }
  }
  const release = (code?: string): void => {
    for (const [held, key] of pressed.current) {
      if (code !== undefined && code !== held) continue
      pressed.current.delete(held)
      room.send(keyInput(key, 'up'))
    }
  }

  const place: PagePlace = {
    zoom,
    rect(x, y, width, height) {
      const box = canvas.current?.getBoundingClientRect()
      /* v8 ignore next -- a menu measures its place while the page is mounted. */
      return box === undefined ? null : new DOMRect(box.left + x * zoom, box.top + y * zoom, width * zoom, height * zoom)
    },
  }
  // What the page opens stays outside, because a click on it is not a click on the page.
  return <><div ref={stage} className={css.stage} style={{ cursor }} data-server-page="" data-keyed={keyed || undefined}
    onMouseDown={down}
    onMouseMove={(event) => { if (drag.current === undefined && !blocked) { waiting.current.move = mouseAt(event, { event: 'move' }); later() } }}
    onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>
    <canvas ref={canvas} aria-hidden="true" className={css.picture} hidden={!painted}
      style={{ width: shape.width * zoom, height: shape.height * zoom }} />
    <textarea ref={field} className={css.keys} aria-label={label} aria-describedby={hintId} disabled={blocked}
      autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} rows={1}
      onKeyDown={keyDown} onKeyUp={(event) => { release(event.code) }} onBlur={() => { release(); setKeyed(false) }}
      onFocus={() => { setKeyed(!expected.current); expected.current = false }}
      onPaste={(event) => {
        event.preventDefault()
        event.stopPropagation()
        const text = event.clipboardData.getData('text/plain')
        if (text !== '') room.send({ type: 'paste', text })
      }}
      onCompositionUpdate={(event) => { room.send({ type: 'compose', text: event.data }) }}
      onCompositionEnd={(event) => {
        event.currentTarget.value = ''
        room.send({ type: event.data === '' ? 'compose' : 'text', text: event.data })
      }}
      onInput={(event) => {
        // Dictation and the emoji panel write without a key.
        if ('isComposing' in event.nativeEvent && event.nativeEvent.isComposing === true) return
        const text = event.currentTarget.value
        event.currentTarget.value = ''
        if (text !== '') room.send({ type: 'text', text })
      }} />
    <span id={hintId} className={css.hint}>{hint}</span>
  </div>{children(place)}</>
}
