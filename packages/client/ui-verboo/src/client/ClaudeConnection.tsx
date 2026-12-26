/**
 * Connection of the Claude provider with the reader's own Anthropic API key.
 *
 * The key leaves this dialog once, toward the Host that verifies and stores it,
 * and is never read back. Closing the dialog cancels a check in progress.
 */
import { useEffect, useId, useRef, useState } from 'react'
import type { ClaudeConnectFailure, ClaudeConnectionStatus, ClaudeConnectResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import { Button, IconLoadingOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { Key } from './locales.ts'
import css from './OpenAiSignIn.module.css'

/** Actions the dialog drives. */
export interface ClaudeConnectionActions {
  /** Verify one key and store it. */
  readonly connect: (apiKey: string, signal: AbortSignal) => Promise<ClaudeConnectResult>
  /** Remove the stored key; false when it is still stored. */
  readonly disconnect: () => Promise<boolean>
  /** Open the Claude Console page that creates keys. */
  readonly openConsole: () => void
  /** Close the dialog. */
  readonly close: () => void
}

const failureLabels: Record<ClaudeConnectFailure, Key> = {
  malformed: 'claudeMalformed',
  'subscription-token': 'claudeSubscriptionToken',
  rejected: 'claudeRejected',
  unverified: 'claudeUnverified',
  'no-models': 'claudeNoModels',
  'store-unavailable': 'claudeStoreUnavailable',
}

/**
 * The frame-overlay entry of the Claude connection.
 * @param props - the stored status, the open flag, the actions, and the locale seat.
 * @returns the dialog while it is open, otherwise null.
 */
export function ClaudeConnectionOverlay(props: PropsLocale<'verboo'> & {
  readonly useClaudeStatus: SnapshotSelectorHook<ClaudeConnectionStatus>
  readonly useClaudeDialogOpen: SnapshotSelectorHook<{ readonly open: boolean }>
  readonly claudeConnection: ClaudeConnectionActions
}) {
  const connected = props.useClaudeStatus(state => state.connected)
  const open = props.useClaudeDialogOpen(state => state.open)
  return open ? <ClaudeConnection connected={connected} actions={props.claudeConnection} t={props.t} /> : null
}

interface ViewProps {
  actions: ClaudeConnectionActions
  t: (key: Key) => string
}

function ConnectedView({ actions, t }: ViewProps) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const disconnect = async (): Promise<void> => {
    setBusy(true)
    setFailed(false)
    if (await actions.disconnect()) actions.close()
    else {
      setBusy(false)
      setFailed(true)
    }
  }
  return <Modal open onClose={actions.close} title={t('claudeName')} closeLabel={t('close')}>
    <div className={css.body}>
      <p className={css.description}>{t('claudeConnectedDescription')}</p>
      {failed && <p className={css.failure} role="alert">{t('claudeDisconnectFailed')}</p>}
      <div className={css.actions}>
        <Button variant="outline" onClick={actions.close}>{t('close')}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => { void disconnect() }}>{t('disconnect')}</Button>
      </div>
    </div>
  </Modal>
}

/** One opening of the dialog; it outlives the switch to the connected view, so only closing cancels a check. */
function ClaudeConnection({ connected, actions, t }: ViewProps & { connected: boolean }) {
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ClaudeConnectFailure | null>(null)
  const check = useRef<AbortController | null>(null)
  const failureId = useId()
  useEffect(() => () => { check.current?.abort() }, [])
  const connect = async (): Promise<void> => {
    const attempt = new AbortController()
    check.current = attempt
    setBusy(true)
    setFailure(null)
    const result = await actions.connect(apiKey, attempt.signal)
    if (attempt.signal.aborted) return
    if (result.connected) actions.close()
    else {
      setBusy(false)
      setFailure(result.reason)
    }
  }
  if (connected) return <ConnectedView actions={actions} t={t} />
  return <Modal open onClose={actions.close} title={t('claudeConnectTitle')} closeLabel={t('close')}>
    <form className={css.body} onSubmit={(event) => {
      event.preventDefault()
      void connect()
    }}>
      <p className={css.description}>{t('claudeConnectDescription')}</p>
      <label className={css.field}>
        {t('claudeKeyLabel')}
        <input type="password" required autoComplete="off" spellCheck={false} data-modal-autofocus
          value={apiKey} readOnly={busy} aria-invalid={failure !== null}
          aria-describedby={failure === null ? undefined : failureId}
          onChange={(event) => { setApiKey(event.currentTarget.value) }} />
      </label>
      {failure !== null && <p id={failureId} className={css.failure} role="alert">{t(failureLabels[failure])}</p>}
      <p className={css.meta}>{t('claudePlanNote')}</p>
      <div className={css.actions}>
        <Button type="button" variant="outline" onClick={actions.openConsole}>{t('claudeOpenConsole')}</Button>
        <Button type="submit" variant="primary" disabled={busy || apiKey.trim() === ''}>
          {busy && <IconLoadingOutlineRegular size={14} />}{t('connect')}
        </Button>
      </div>
    </form>
  </Modal>
}
