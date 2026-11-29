/** The small set of properties that the in-page editor can preview. */
export const appearanceProperties = ['padding', 'width', 'height', 'font-size', 'color', 'background-color'] as const
export type AppearanceProperty = typeof appearanceProperties[number]
export type AppearanceStyles = Readonly<Partial<Record<AppearanceProperty, string>>>
