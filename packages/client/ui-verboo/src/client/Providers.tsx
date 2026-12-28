/**
 * The Providers section of the Connections panel: one row for each model
 * provider the reader connects with an account of their own. Providers never
 * share a row, and each row opens the dialog that owns its credential.
 */
import type { ReactNode } from 'react'
import type { ProductProps } from './contracts.ts'
import { OpenAiMark } from './CodexUsage.tsx'
import { StatusPill } from './Connections.tsx'
import { Glyph } from './Glyph.tsx'
import { ConnectionsLayout } from './PageParts.tsx'
import css from './Product.module.css'

/** Product observations and commands this section reads. */
export type ProvidersProps = Pick<ProductProps,
  't' | 'useExternalStatus' | 'useClaudeStatus' | 'openOpenAiDialog' | 'openClaudeDialog'>

/**
 * @param props - stored connection facts, the dialogs that change them, and the section tabs.
 * @returns the provider list.
 */
export function ProvidersPage({ sections, ...props }: ProvidersProps & { sections: ReactNode }) {
  const { t } = props
  const chatGpt = props.useExternalStatus(state => state)
  const claude = props.useClaudeStatus(state => state)
  const row = (id: string, mark: ReactNode, name: string, description: string, connected: boolean, manage: () => void) => (
    <div className={css.connectedRow} role="group" aria-label={name} data-verboo-provider={id}>
      {mark}
      <div className={css.connectionIdentity}>
        <span>{name}</span>
        <span className={css.connectionService}>{description}</span>
        <StatusPill tone={connected ? 'success' : 'muted'} text={t(connected ? 'connected' : 'disconnected')} />
      </div>
      <button type="button" className={css.textButton} onClick={manage}>{t(connected ? 'providerManage' : 'connect')}</button>
    </div>
  )
  return (
    <ConnectionsLayout title={t('connections')} section="providers" tabs={sections}>
      <div className={css.connectedList}>
        {row('chatgpt', <OpenAiMark size={18} />, chatGpt.signedIn && chatGpt.planType !== undefined
          ? t('openAiPlanNamed').replace('{plan}', chatGpt.planType)
          : t('openAiPlan'), t('openAiSubscriptionDescription'), chatGpt.signedIn, props.openOpenAiDialog)}
        {row('claude', <Glyph name="sparkles" size={18} />, t('claudeName'), t('claudeDescription'),
          claude.connected, props.openClaudeDialog)}
      </div>
      <p className={css.catalogHint}>{t('providersHint')}</p>
    </ConnectionsLayout>
  )
}
