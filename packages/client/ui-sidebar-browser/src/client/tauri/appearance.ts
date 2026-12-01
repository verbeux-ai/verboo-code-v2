/** The small set of properties that the in-page editor can preview. */
export const appearanceProperties = ['padding', 'width', 'height', 'font-size', 'color', 'background-color'] as const
/** One editable style property supported by the preview. */
export type AppearanceProperty = typeof appearanceProperties[number]
/** Temporary style values for the selected element. */
export type AppearanceStyles = Readonly<Partial<Record<AppearanceProperty, string>>>
