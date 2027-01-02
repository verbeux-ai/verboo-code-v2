/** How long ago something happened, in the language of the interface. */
const UNITS = [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000]] as const

/**
 * Say how long ago something happened.
 * @param at - when it happened.
 * @param locale - language of the interface.
 * @param style - `short` abbreviates the unit, where the language does it.
 * @returns the time passed in its largest whole unit.
 */
export function ago(at: string, locale: string, style: 'long' | 'short' = 'long'): string {
  const passed = Date.now() - Date.parse(at)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style })
  for (const [unit, size] of UNITS) if (passed >= size) return format.format(-Math.floor(passed / size), unit)
  return format.format(0, 'minute')
}
