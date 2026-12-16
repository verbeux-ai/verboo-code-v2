import { useCallback, useState } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ProductProps } from './contracts.ts'
import type { DesktopUpdateState } from './update-source.ts'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'

/**
 * Show the native update progress, transfer controls, and restart action.
 * @param props - Current updater state and native commands.
 * @returns Sidebar update controls, or null while idle or cancelled.
 */
export function DesktopUpdate({ state, t, install, setPaused, cancel, retry }: {
  state: DesktopUpdateState
  t: ProductProps['t']
  install: (confirmed: boolean) => Promise<void>
  setPaused: (paused: boolean) => Promise<void>
  cancel: () => Promise<void>
  retry: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [failure, setFailure] = useState<'generic' | 'other-instance' | null>(null)
  const phase = state.phase
  const closeConfirmation = useCallback(() => { setConfirm(false) }, [])
  if (phase === 'idle' || phase === 'cancelled') return null

  const paused = phase === 'paused'
  const transferring = paused || phase === 'downloading'
  const ready = phase === 'ready'
  const failed = phase === 'error'
  const percent = state.percent
  const label = t(paused ? 'updatePaused' : phase === 'downloading' ? 'updateDownloading'
    : phase === 'checking' ? 'updateChecking' : phase === 'verifying' ? 'updateVerifying'
      : phase === 'installing' ? 'updateInstalling' : 'updateError')

  const run = (action: () => Promise<void>) => {
    setBusy(true)
    setFailure(null)
    void action().catch((error: unknown) => {
      const code = typeof error === 'string' ? error : error instanceof Error ? error.message : undefined
      if (code === 'update_confirmation_required') setConfirm(true)
      else setFailure(code === 'update_other_instance_active' ? 'other-instance' : 'generic')
    }).finally(() => { setBusy(false) })
  }
  const restart = (confirmed: boolean) => {
    setConfirm(false)
    run(() => install(confirmed))
  }

  return <div className={css.desktopUpdate} data-verboo-update={phase}
    data-indeterminate={phase !== 'paused' && !ready && !failed && percent === null || undefined}>
    {ready ? (
      <button type="button" className={css.desktopUpdateRestart} aria-label={t('updateRestart')}
        disabled={busy} onClick={() => { restart(false) }}>
        <Glyph name="rotate-cw" size={15} />
        <span className={css.desktopUpdateText}>{t('updateRestart')}</span>
      </button>
    ) : (
      <div className={css.desktopUpdateRow}>
        <div className={css.desktopUpdateStatus} role={transferring ? 'progressbar' : 'status'}
          aria-label={label} aria-valuenow={transferring ? percent ?? undefined : undefined}>
          <span className={css.desktopUpdateMeter} aria-hidden="true">
            {failed ? <Glyph name="circle-x" size={18} /> : (
              <svg viewBox="0 0 36 36" className={css.desktopUpdateProgress}>
                <circle className={css.desktopUpdateTrack} cx="18" cy="18" r="15" />
                <circle className={css.desktopUpdateRing} cx="18" cy="18" r="15"
                  pathLength="100" strokeDasharray="100" strokeDashoffset={100 - (percent ?? 25)} />
              </svg>
            )}
            {transferring && percent !== null && <span className={css.desktopUpdatePercent}>{percent}%</span>}
          </span>
          <span className={css.desktopUpdateText}>{label}</span>
        </div>
        {(transferring || failed) && <div className={css.desktopUpdateControls}>
          {transferring ? <>
            <button type="button" className={css.iconButton} aria-label={t(paused ? 'updateResume' : 'updatePause')}
              disabled={busy} onClick={() => { run(() => setPaused(!paused)) }}>
              <Glyph name={paused ? 'play' : 'pause'} size={16} />
            </button>
            <button type="button" className={css.iconButton} aria-label={t('updateCancel')}
              disabled={busy} onClick={() => { run(cancel) }}>
              <Glyph name="x" size={16} />
            </button>
          </> : (
            <button type="button" className={css.iconButton} aria-label={t('retry')}
              disabled={busy} onClick={() => { run(retry) }}>
              <Glyph name="rotate-cw" size={16} />
            </button>
          )}
        </div>}
      </div>
    )}
    {failure !== null && <p role="alert" className={css.desktopUpdateFailure}>
      {t(failure === 'other-instance' ? 'updateOtherInstance' : 'updateError')}
    </p>}
    <Modal open={confirm} onClose={closeConfirmation} title={t('updateConfirmTitle')}
      description={t('updateConfirmDescription')} closeLabel={t('close')} footer={<>
        <button type="button" className={css.secondary} onClick={() => { setConfirm(false) }}>{t('cancel')}</button>
        <button type="button" className={css.primary} onClick={() => { restart(true) }}>{t('updateRestart')}</button>
      </>} />
  </div>
}
