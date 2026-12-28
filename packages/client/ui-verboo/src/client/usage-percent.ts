/** Remaining-share text shared by the sidebar usage balls. */

/**
 * Whole percentage that fits a ball. It rounds down, so a used balance never reads as full.
 * @param percent - confirmed percentage from 0 through 100.
 * @returns the visible number.
 */
export function shortPercent(percent: number): string {
  return percent > 0 && percent < 1 ? '<1%' : `${Math.floor(percent)}%`
}

/**
 * Precise percentage for assistive technology and detail rows.
 * @param percent - confirmed percentage from 0 through 100.
 * @param locale - BCP-47 tag of the interface language.
 * @returns the localized number, without the percent sign.
 */
export function exactPercent(percent: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2, roundingMode: 'floor' }).format(percent)
}

/** Remaining share, in percent, at which a ball starts to use color. */
const LOW_PERCENT = 20
/** Remaining share, in percent, at which that color turns critical. */
const CRITICAL_PERCENT = 10

/**
 * Color step for one remaining share; a ball stays neutral until little remains.
 * @param remaining - confirmed percentage from 0 through 100, or undefined before a reading.
 * @returns the step, or undefined while the ball stays neutral.
 */
export function usageLevel(remaining: number | undefined): 'low' | 'critical' | undefined {
  if (remaining === undefined || remaining > LOW_PERCENT) return undefined
  return remaining > CRITICAL_PERCENT ? 'low' : 'critical'
}
