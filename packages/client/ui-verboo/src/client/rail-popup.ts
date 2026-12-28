/** Placement shared by the popups that open from the icon rail. */
import type { RefObject } from 'react'

/** With the shared 4px popup gap, this leaves 12px inside the panel, the same inset popups keep from the window's bottom. */
const PANEL_INSET = 8

/**
 * Anchor a popup inside the rounded panel beside the icon rail, not over the panel's edge.
 * @param trigger - rail control that opened the popup.
 * @returns the anchor for a right-side popup, the control's own rect outside a rail, or null while unmounted.
 */
export function railPopupRect(trigger: RefObject<HTMLElement | null>): DOMRect | null {
  const rail = trigger.current?.closest('[data-verboo-rail]')?.getBoundingClientRect()
  const rect = trigger.current?.getBoundingClientRect() ?? null
  return rect === null || rail === undefined ? rect : new DOMRect(rect.x, rect.y, rail.right + PANEL_INSET - rect.x, rect.height)
}
