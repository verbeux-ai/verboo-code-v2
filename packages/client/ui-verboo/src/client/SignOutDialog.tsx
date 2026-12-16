import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ProductProps } from './contracts.ts'
import css from './Product.module.css'

/**
 * Confirm revocation of the login on this device.
 * @param props - Dialog state and account actions.
 * @returns The shared sign-out confirmation.
 */
export function SignOutDialog({ open, busy, failed, onClose, signOut, t }: {
  open: boolean
  busy: boolean
  failed: boolean
  onClose: () => void
  signOut: () => Promise<boolean>
  t: ProductProps['t']
}) {
  return <Modal open={open} onClose={onClose} title={t('signOutTitle')}
    description={t('signOutDescription')} closeLabel={t('close')} className={css.confirmDialog as string}
    footer={<>
      <button type="button" className={css.secondary} onClick={onClose}>{t('cancel')}</button>
      <button type="button" className={css.primary} disabled={busy} onClick={() => {
        void signOut().then((success) => { if (success) onClose() })
      }}>{t('confirmSignOut')}</button>
    </>}>
    {failed && <p className={css.error} role="alert">{t('actionFailed')}</p>}
  </Modal>
}
