import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { PickedElement } from '../tauri/picker.ts'

/** Maximum requests kept in a single preview change batch. */
export const changeRequestLimit = 60

/** One editable instruction and the associated browser selection. */
export interface ChangeRequest {
  readonly id: string
  readonly instruction: string
  readonly element: Omit<PickedElement, 'x'>
}

/** Ordered preview requests and their submission state. */
export interface ChangeBatch {
  readonly id: string
  readonly submitted?: boolean
  readonly items: readonly ChangeRequest[]
}

/**
 * Compose the visible conversation message from the selected elements and user requests.
 * @param batch - Ordered requests submitted from the preview.
 * @param t - Labels in the current conversation's UI language.
 * @returns A natural-language prompt with a requested outcome for each item.
 */
export function changeBatchPrompt(batch: ChangeBatch, t: TranslateNS<'sidebarBrowser'>): string {
  const items = batch.items.map(({ instruction, element }, index) => {
    const label = element.text || element.target
    if (element.region !== undefined) {
      const [x1, y1, x2, y2] = element.region
      const percentage = (value: number): string => String(Math.round(value * 100))
      const [left, top, right, bottom] = [percentage(x1), percentage(y1), percentage(x2), percentage(y2)]
      const target = t('change.batch-region', { url: element.url, left, top, right, bottom })
      const context = element.text ? t('change.batch-region-text', { text: element.text }) : ''
      return [`${index + 1}. ${instruction}`, target, ...(context ? [context] : [])].join('\n')
    }
    const target = t('change.batch-target', { label, url: element.url })
    const id = element.selector?.match(/^#([\w-]+)$/u)?.[1]
    const locator = id === undefined ? '' : t('change.batch-id', { id })
    return [`${index + 1}. ${instruction}`, target, ...(locator ? [locator] : [])].join('\n')
  })
  return [t('change.batch-intro'), ...items, t('change.batch-report')].join('\n\n')
}
