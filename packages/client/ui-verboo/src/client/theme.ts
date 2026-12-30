/** Neutral editor surfaces with a restrained Verboo accent and one icon family. */
import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { IconSymbolId } from '@deepseek-ai/dsh-client-ui-primitives'
import { glyphs, replacements } from './icons.generated.ts'
const pair = (light: string, dark = light) => ({ light, dark })
/** The purple of the Verboo mark. Every purple of the interface is this color or a translucent layer of it. */
const brand = '#AD34FE'
const wash = `color-mix(in srgb, ${brand} 10%, transparent)`
const systemFont = "'Verboo Nunito', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
/** Product colors preserve readable neutral surfaces in both user-selected themes. */
export const tokens: ThemeTokenOverrides = {
  // One size and one inset for every composer control. The card's radius adds them up, so Add and Send share
  // their centers with its bottom corners.
  '--dsh-composer-control-size': pair('32px'),
  '--dsh-composer-primary-size': pair('var(--dsh-composer-control-size)'),
  '--dsh-composer-toolbar-action-inset': pair('8px'),
  '--dsh-composer-toolbar-leading-inset': pair('var(--dsh-composer-toolbar-action-inset)'),
  '--dsh-composer-radius': pair('calc(var(--dsh-composer-toolbar-action-inset) + var(--dsh-composer-control-size) / 2)'),
  // The glyph sits 8px inside its control, which puts the draft text, Add and the other glyphs on one rhythm.
  '--dsh-composer-glyph-size': pair('16px'),
  '--dsh-composer-control-padding': pair('8px'),
  '--dsh-composer-control-gap': pair('4px'),
  '--dsh-composer-control-inner-gap': pair('6px'),
  '--dsh-composer-control-radius': pair('999px'),
  '--dsh-composer-control-background': pair('transparent'),
  '--dsh-composer-text-inset': pair('16px'),
  '--dsh-composer-model-font-weight': pair('500'),
  '--dsh-composer-model-effort-font-size': pair('13px'),
  '--dsh-composer-permission-max-width': pair('280px'),
  '--dsh-composer-caret-color': pair('var(--verboo-accent)'),
  '--verboo-accent': pair(brand),
  '--verboo-accent-solid': pair(brand),
  '--verboo-on-accent': pair('#FFFFFF'),
  '--verboo-accent-hover': pair('hsl(275.9406 99.0196% 55%)'),
  '--verboo-accent-wash': pair(wash),
  '--verboo-stamina-empty': pair('#3B254A', '#251C2E'),
  // Usage colors. Neighbors in the sidebar stay apart with color blindness too; amber and red are left to a low reading.
  '--verboo-usage-blue': pair('#1F6FEB', '#4A86FF'),
  '--verboo-usage-cyan': pair('#0A9FBF', '#14B0CC'),
  '--verboo-usage-green': pair('#15803D', '#22A35F'),
  '--verboo-usage-indigo': pair('#8B9BFA', '#7C8CF8'),
  '--verboo-avatar': pair('#E4E4EA', '#4A4A54'),
  '--verboo-avatar-ink': pair('#27272A', '#FAFAFA'),
  '--verboo-bg': pair('#FFFFFF', '#0A0A0A'),
  '--verboo-surface': pair('#F8F8FA', '#171717'),
  '--verboo-subtle': pair('#FAFAFB', '#0A0A0A'),
  '--verboo-hover': pair('#F4F4F5', '#262626'),
  '--verboo-active': pair(wash),
  '--dsw-alias-label-primary-foreground': pair('#FFFFFF'),
  '--verboo-border': pair('#E4E4E7', '#282828'),
  '--verboo-ink': pair('#18181B', '#FAFAFA'),
  '--dsh-frame-chrome-background': pair('var(--verboo-surface)'),
  '--dsh-frame-sidebar-divider': pair('color-mix(in srgb, var(--verboo-ink) 8%, transparent)'),
  '--verboo-muted': pair('#71717A', '#A1A1A1'),
  '--verboo-trial-gauge-full': pair(brand),
  '--verboo-trial-gauge-empty': pair('hsl(240 3.8% 46.1%)', 'hsl(223.8136 0% 63.0163%)'),
  '--verboo-faint': pair('#929292', '#828282'),
  '--verboo-success': pair('#347453', '#81BB96'),
  '--verboo-error': pair('#B03846', '#E99B9B'),
  '--verboo-shadow': pair('0 12px 42px #00000014', '0 12px 42px #00000050'),
  '--dsw-alias-bg-base': pair('#FFFFFF', '#0A0A0A'),
  '--dsw-alias-bg-layer-1': pair('#FFFFFF', '#171717'),
  '--dsw-alias-bg-layer-2': pair('#F7F7F8', '#262626'),
  '--dsw-alias-bg-overlay': pair('#FFFFFF', '#171717'),
  '--dsw-specific-sidebar-fill': pair('#FAFAFB', '#0A0A0A'),
  '--dsw-alias-label-primary': pair('#18181B', '#FAFAFA'),
  '--dsw-alias-label-secondary': pair('#71717A', '#A1A1A1'),
  '--dsw-alias-label-tertiary': pair('#81818B', '#A1A1A1'),
  '--dsw-alias-label-caption': pair('#71717A', '#A1A1A1'),
  '--dsw-alias-border-l1': pair('#E4E4E7', '#282828'),
  '--dsw-alias-border-l2': pair('#DEDEE3', '#343434'),
  '--dsw-alias-border-l3': pair('#D8D8DE', '#404040'),
  '--dsw-alias-border-l4': pair('#E4E4E7', '#282828'),
  '--dsw-alias-brand-primary': pair(brand),
  '--dsw-alias-brand-text': pair(brand),
  '--dsw-alias-state-business-primary': pair(brand),
  '--dsw-alias-brand-primary-invert': pair('#FFFFFF'),
  '--dsw-alias-button-primary-fill': pair(brand),
  '--dsw-alias-button-primary-hover': pair('hsl(275.9406 99.0196% 55%)'),
  '--dsw-alias-button-primary-dimmed': pair('#F0F0F0', '#363636'),
  '--dsw-alias-button-info-fill': pair(brand),
  '--dsw-alias-button-info-hover': pair('hsl(275.9406 99.0196% 55%)'),
  '--dsw-alias-interactive-bg-hover': pair('#EFEFEF', '#303030'),
  '--dsw-alias-interactive-bg-active': pair(wash),
  '--dsw-alias-label-deep-diving': pair('#707070', '#AAAAAA'),
  '--dsw-alias-label-deep-diving-shimmer': pair('#A0A0A0', '#D2D2D2'),
  '--dsw-alias-label-primary-bluish': pair('#424242', '#D8D8D8'),
  '--dsw-specific-sidebar-nav-item-active-accent': pair(wash),
  '--dsw-specific-sidebar-nav-item-active': pair(wash),
  '--dsw-specific-input-major': pair('#FAFAFB', '#141414'),
  '--dsw-specific-bubble': pair('#F8F8FA', '#262626'),
  '--dsw-specific-bubble-foreground': pair('#18181B', '#FAFAFA'),
  '--dsh-composer-dock-min-height': pair('0px'),
  '--dsw-radius-panel': pair('22px'),
  '--dsw-mask-blur': pair('blur(2px)'),
  '--dsh-modal-enter-x': pair('0px'),
  '--dsh-modal-enter-y': pair('6px'),
  '--dsh-composer-card-max-width': pair('760px'),
  '--dsw-font-family-brand': pair(systemFont),
  '--dsh-font-family-text-default': pair(systemFont),
}
// Legacy color family names remain compatible; neutral values prevent broad tinted surfaces.
const neutral: Record<string, string> = {
  '50':'#FAFAFA', '75':'#F7F7F7', '100':'#F3F3F3', '150':'#EDEDED', '200':'#E5E5E5',
  '250':'#DCDCDC', '300':'#CECECE', '350':'#BDBDBD', '400':'#ABABAB', '450':'#969696',
  '500':'#818181', '550':'#707070', '600':'#606060', '650':'#525252', '700':'#454545',
  '750':'#393939', '800':'#303030', '850':'#282828', '900':'#202020', '950':'#171717',
}
for (const [step, value] of Object.entries(neutral))
  for (const family of ['blue', 'deepseek']) tokens[`--dsw-static-${family}-${step}`] = pair(value)
/** Complete replacement of the upstream sprite; product glyphs are monochrome. */
export const icons: Partial<Record<IconSymbolId, string>> = {}
for (const [name, replacement] of Object.entries(replacements))
  for (const weight of ['regular', 'medium']) {
    const id = `dsw-icon-${name}-${weight}` as IconSymbolId
    icons[id] = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${glyphs[replacement]}</svg>`
  }
