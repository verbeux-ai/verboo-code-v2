import { useId } from 'react'
import type { SidebarProps } from './contracts.ts'
import { Glyph } from './Glyph.tsx'
import product from './Product.module.css'
import css from './Cloud.module.css'

/**
 * Tell how to take a project to the cloud, which nothing shows until the pointer reaches a folder.
 * @param props - whether the tip applies, and the command that closes it for good.
 * @returns nothing while a listed project uses the cloud, no server can take one, or after the user closed it.
 */
export function CloudTip({ useCloudTip, dismissCloudTip, t }: Pick<SidebarProps, 'useCloudTip' | 'dismissCloudTip' | 't'>) {
  const titleId = useId()
  if (!useCloudTip(shown => shown)) return null
  return <aside className={css.tip} aria-labelledby={titleId} data-verboo-cloud-tip>
    <Glyph name="cloud" size={16} />
    <div className={css.tipText}>
      <strong id={titleId}>{t('cloudTurnOn')}</strong>
      <p>{t('cloudTip')}</p>
      <p>{t('cloudThereHint')}</p>
    </div>
    <button type="button" className={product.iconButton} aria-label={t('close')} onClick={dismissCloudTip}>
      <Glyph name="x" size={14} />
    </button>
  </aside>
}
