import { ChangeRequestForm } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { PickedElement } from '../tauri/picker.ts'

interface Props {
  readonly element: PickedElement
  readonly t: TranslateNS<'sidebarBrowser'>
  readonly onCancel: () => void
  readonly onAdd: (instruction: string) => boolean
}

/** Collect a natural-language request for the selected part of the page. */
export function BrowserChangeRequest({ element, t, onCancel, onAdd }: Props) {
  return <ChangeRequestForm title={t('change.request')} selection={element.region === undefined ? element.text || element.title || t('type.label') : t('change.region')}
    placeholder={t('change.describe')} add={t('change.add')} cancel={t('change.cancel')} unavailable={t('change.add-failed')}
    submitOnEnter onCancel={onCancel} onAdd={onAdd} />
}
