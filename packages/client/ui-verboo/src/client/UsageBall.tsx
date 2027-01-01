/** Shared sidebar usage ball: rings around a mark, its hover number and the panel opened inside the rounded page. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MenuSurface, useAnchoredPosition, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives'
import { Glyph } from './Glyph.tsx'
import { railPopupRect } from './rail-popup.ts'
import { usageLevel } from './usage-percent.ts'
import css from './UsageBall.module.css'

/** What one provider, or one server, supplies to its ball. */
export interface UsageBallProps {
  /** Stable provider key. */
  kind: 'codex' | 'credits' | 'server' | 'stamina'
  /** Whether the sidebar is expanded around the ball. */
  wide: boolean
  /** Accessible name with the complete reading. */
  label: string
  /** Panel heading and accessible name. */
  title: string
  /** Provider mark at the center of the ring and beside the panel heading; its container sizes it. */
  mark: ReactNode
  /** Number shown inside the ball on hover or keyboard focus. */
  number: string
  /** Remaining share drawn as the ring; undefined without a reading. */
  remaining?: number | undefined
  /** Used shares drawn instead, one ring for each from the outside in; undefined ones stay empty. */
  used?: readonly (number | undefined)[]
  /** Whether the shown value outlived a failed read. */
  stale: boolean
  refreshLabel: string
  onRefresh: () => void
  /** Panel rows, mounted only while the panel is open. */
  children: ReactNode
}

const OUTER_RADIUS = 14.875
/** The width of a ring plus the space before the next one inside it. */
const RING_STEP = 3.5
const radius = (ring: number) => OUTER_RADIUS - ring * RING_STEP

/**
 * Show one provider's usage and open its details on click.
 * @param props - the provider's reading, mark and panel rows.
 * @returns the ball and, while open, its panel.
 */
export function UsageBall(props: UsageBallProps) {
  const { remaining, used } = props
  const rings = used?.map(share => ({ share, level: share === undefined ? undefined : usageLevel(100 - share) }))
    ?? [{ share: remaining, level: usageLevel(remaining) }]
  const [open, setOpen] = useState(false)
  const id = useId()
  const root = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const position = useAnchoredPosition({
    open, anchorRef: root, panelRef: panel, side: props.wide ? 'top' : 'right', gap: 4, margin: 12,
    getAnchorRect: useCallback(() => railPopupRect(trigger), []),
  })
  useDismissOnOutsidePointer(root, open, setOpen, panel)
  const placed = position !== null
  // The panel is portaled to the end of the page, so focus moves into it and Escape returns to the ball.
  useEffect(() => { if (placed) panel.current?.focus({ preventScroll: true }) }, [placed])
  useEffect(() => {
    if (!open) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('keydown', dismiss)
    return () => { document.removeEventListener('keydown', dismiss) }
  }, [open])
  return <span ref={root} className={css.root}>
    <button ref={trigger} type="button" className={css.ball} data-usage-meter={props.kind} data-stale={props.stale || undefined}
      data-rings={rings.length}
      data-level={usageLevel(remaining)} aria-label={props.label}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => { setOpen(value => !value) }}>
      <svg className={css.ring} viewBox="0 0 32 32" aria-hidden="true">
        {rings.map((_, index) => <circle key={index} className={css.track} data-ring={index} cx="16" cy="16" r={radius(index)} />)}
      </svg>
      <svg className={`${css.ring} ${css.arcs}`} viewBox="0 0 32 32" aria-hidden="true">
        {rings.map(({ share, level }, index) => share !== undefined && share > 0
          ? <circle key={index} className={css.arc} data-ring={index} cx="16" cy="16" r={radius(index)} pathLength="100"
            strokeDasharray={`${share} 100`} data-usage-arc={share} data-level={level} />
          : null)}
      </svg>
      <span className={css.mark} data-usage-mark aria-hidden="true">{props.mark}</span>
      <span className={css.value} data-usage-value aria-hidden="true">{props.number}</span>
    </button>
    {open && createPortal(
      <MenuSurface ref={panel} id={id} role="dialog" aria-label={props.title} tabIndex={-1} className={css.panel} data-usage-meter={props.kind}
        style={position ?? { visibility: 'hidden', left: 0, top: 0 }}>
        <div className={css.head}>
          <span className={css.headMark} aria-hidden="true">{props.mark}</span>
          <strong>{props.title}</strong>
          <button type="button" className={css.refresh} aria-label={props.refreshLabel} onClick={props.onRefresh}>
            <Glyph name="rotate-cw" size={14} />
          </button>
        </div>
        {props.children}
      </MenuSurface>, document.body)}
  </span>
}

/** One remaining share inside a usage panel. */
export interface UsageShareProps {
  id: string
  name: string
  /** Localized remaining share. */
  detail: string
  remaining: number
  /** Share of the window still ahead, drawn as a tick over the bar. */
  timeLeft?: number | undefined
  children?: ReactNode
}

/**
 * Show a remaining share as a labeled bar.
 * @param props - the share, its copy and an optional line below the bar.
 * @returns one panel section.
 */
export function UsageShare({ id, name, detail, remaining, timeLeft, children }: UsageShareProps) {
  return <section className={css.window} data-usage-window={id} data-level={usageLevel(remaining)}>
    <div className={css.line}><span>{name}</span><span className={css.left}>{detail}</span></div>
    <span className={css.bar} aria-hidden="true">
      <span className={css.fill} style={{ width: `${remaining}%` }} />
      {timeLeft !== undefined && <span className={css.barPace} style={{ insetInlineStart: `${timeLeft * 100}%` }} />}
    </span>
    {children}
  </section>
}

/**
 * Show one labeled value inside a usage panel.
 * @param props - localized label and value; `muted` marks a secondary line.
 * @returns one panel row.
 */
export function UsageLine({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return <div className={css.line} data-muted={muted || undefined}><span>{label}</span><span>{value}</span></div>
}

/**
 * Show a short state message inside a usage panel.
 * @param props - localized message.
 * @returns one status line.
 */
export function UsageNotice({ children }: { children: string }) {
  return <p className={css.notice} role="status">{children}</p>
}
