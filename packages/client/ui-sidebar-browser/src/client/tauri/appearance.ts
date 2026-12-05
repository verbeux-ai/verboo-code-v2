/** One editable style property supported by the preview. */
export type AppearanceProperty = 'padding' | 'width' | 'height' | 'font-size' | 'color' | 'background-color'
/** Temporary style values for the selected element. */
export type AppearanceStyles = Readonly<Partial<Record<AppearanceProperty, string>>>
