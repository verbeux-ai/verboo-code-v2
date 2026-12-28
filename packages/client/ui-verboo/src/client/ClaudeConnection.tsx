/**
 * Connection of the Claude provider with the reader's Claude Console account.
 *
 * The reader approves the sign-in in their browser; no code or key passes
 * through this dialog. Closing the dialog ends a sign-in in progress.
 */
import { useEffect, useRef, useState } from 'react'
import type { ClaudeConnectionStatus, ClaudeSignInFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
import { Button, IconLoadingOutlineRegular, Modal, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CloudQuestioned } from './cloud.ts'
import css from './ClaudeConnection.module.css'
import type { Key } from './locales.ts'

/** Actions the dialog drives. */
export interface ClaudeConnectionActions {
  /** Sign in, reporting the page to approve once it was opened; resolves with the reason when it did not connect. */
  readonly signIn: (signal: AbortSignal, onApprove: (url: string) => void) => Promise<ClaudeSignInFailure | null>
  /** Remove the sign-in; false when it is still stored. */
  readonly signOut: () => Promise<boolean>
  /** Read again whether the sign-in program is installed. */
  readonly recheck: () => Promise<void>
  /** Open one page in the browser. */
  readonly openPage: (url: string) => void
  /** Close the dialog. */
  readonly close: () => void
}

const INSTALL_GUIDE_URL = 'https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart'

const failureLabels: Record<Exclude<ClaudeSignInFailure, 'not-installed'>, Key> = {
  'not-completed': 'claudeNotCompleted',
  rejected: 'claudeRejected',
  'no-models': 'claudeNoModels',
}

/**
 * The frame-overlay entry of the Claude connection.
 * @param props - the stored status, the open flag, the servers of the account, the actions, and the locale seat.
 * @returns the dialog while it is open, otherwise null.
 */
export function ClaudeConnectionOverlay(props: PropsLocale<'verboo'> & {
  readonly useClaudeStatus: SnapshotSelectorHook<ClaudeConnectionStatus>
  readonly useClaudeDialogOpen: SnapshotSelectorHook<{ readonly open: boolean }>
  readonly useCloud: SnapshotSelectorHook<CloudQuestioned>
  readonly claudeConnection: ClaudeConnectionActions
}) {
  const status = props.useClaudeStatus(state => state)
  const open = props.useClaudeDialogOpen(state => state.open)
  const cloud = props.useCloud(state => state.servers.length > 0)
  return open ? <ClaudeConnection status={status} cloud={cloud} actions={props.claudeConnection} t={props.t} /> : null
}

interface ViewProps {
  actions: ClaudeConnectionActions
  t: (key: Key) => string
}

/** How to install the program that signs in, for a computer that lacks it. */
function InstallView({ command, actions, t }: ViewProps & { command: string | undefined }) {
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState(false)
  const { copied, onCopy } = useClipboardCopy(command ?? '')
  const recheck = async (): Promise<void> => {
    setBusy(true)
    setMissing(false)
    await actions.recheck()
    // The dialog leaves this view as soon as the program is found.
    setBusy(false)
    setMissing(true)
  }
  return <>
    <p className={css.description}>{t('claudeInstallDescription')}</p>
    {command !== undefined && <div className={css.command}>
      <code>{command}</code>
      <Button variant="ghost" onClick={onCopy}>{t(copied ? 'claudeCommandCopied' : 'claudeCopyCommand')}</Button>
    </div>}
    {missing && <p className={css.failure} role="alert">{t('claudeInstallMissing')}</p>}
    <div className={css.actions}>
      <Button variant="outline" onClick={() => { actions.openPage(INSTALL_GUIDE_URL) }}>{t('claudeInstallGuide')}</Button>
      <Button variant="primary" disabled={busy} onClick={() => { void recheck() }}>
        {busy && <IconLoadingOutlineRegular size={14} />}{t('claudeInstallRecheck')}
      </Button>
    </div>
  </>
}

/** One opening of the dialog. */
function ClaudeConnection({ status, cloud, actions, t }: ViewProps & { status: ClaudeConnectionStatus; cloud: boolean }) {
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState<string | null>(null)
  const [failure, setFailure] = useState<Key | null>(null)
  const attempt = useRef<AbortController | null>(null)
  useEffect(() => () => { attempt.current?.abort() }, [])
  const signIn = async (): Promise<void> => {
    const current = new AbortController()
    attempt.current = current
    setBusy(true)
    setFailure(null)
    const reason = await actions.signIn(current.signal, setPage)
    if (current.signal.aborted) return
    if (reason === null) {
      actions.close()
      return
    }
    setBusy(false)
    setPage(null)
    // The re-read status already shows how to install a missing program.
    if (reason !== 'not-installed') setFailure(failureLabels[reason])
  }
  const signOut = async (): Promise<void> => {
    setBusy(true)
    setFailure(null)
    if (await actions.signOut()) {
      actions.close()
      return
    }
    setBusy(false)
    setFailure('claudeDisconnectFailed')
  }
  const view = () => {
    if (page !== null) return <>
      <p className={css.description} role="status">{t('claudeWaiting')}</p>
      <div className={css.actions}>
        <Button variant="outline" onClick={actions.close}>{t('cancel')}</Button>
        <Button variant="outline" onClick={() => { actions.openPage(page) }}>{t('claudeOpenAgain')}</Button>
      </div>
    </>
    if (!status.installed) return <InstallView command={status.installCommand} actions={actions} t={t} />
    return <>
      <p className={css.description}>{t(status.connected ? 'claudeConnectedDescription' : 'claudeConnectDescription')}</p>
      {cloud && <p className={css.description}>{t('claudeCloud')}</p>}
      {failure !== null && <p className={css.failure} role="alert">{t(failure)}</p>}
      <div className={css.actions}>
        {status.connected && <Button variant="ghost" disabled={busy} onClick={() => { void signOut() }}>{t('disconnect')}</Button>}
        <Button variant={status.connected ? 'outline' : 'primary'} disabled={busy} onClick={() => { void signIn() }}>
          {busy && <IconLoadingOutlineRegular size={14} />}{t(status.connected ? 'claudeSignInAgain' : 'claudeSignIn')}
        </Button>
      </div>
    </>
  }
  return <Modal open onClose={actions.close} title={t(status.connected ? 'claudeName' : 'claudeConnectTitle')} closeLabel={t('close')}>
    <div className={css.body}>{view()}</div>
  </Modal>
}
