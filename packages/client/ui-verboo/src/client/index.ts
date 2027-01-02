/** Product composition uses the Harness's public services and typed slots. */
// The Desktop bridge's global declaration is owned by the link service that routes through it.
import type {} from '@deepseek-ai/dsh-client-external-links/client'
import type { Context } from '@deepseek-ai/cordis'
import { focusedBinding } from './panes/focused-binding.ts'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {
  AccountView,
  AccountClientMetadata,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { FirstUseInjected, OpenAiStatus, ProductInjected, PreferenceSnapshot, ServerPinsInjected } from './contracts.ts'
import { en, pt, zh, ja, es, fr, de, ru } from './locales.ts'
import { Config } from '../config.ts'
import type {} from '@deepseek-ai/dsh-host-verboo-analytics/remote'
import { productIssueReason } from '@deepseek-ai/dsh-host-verboo-analytics/issue-reason'
import { observeDesktopIssues } from './desktop-issues.ts'
import type { ProductAnalyticsStatus, ProductFeature, ProductIntegrationClientFeature, ProductIssue, ProductModelDetails } from '@deepseek-ai/dsh-host-verboo-analytics/types'
import { modelDimensions } from './model-dimensions.ts'
import { captureFeatureConsent, type FeatureConsent } from './feature-consent.ts'
export { Config } from '../config.ts'
import { ExternalNavigation, ExternalNavigationError } from './navigation.ts'
import { AnalyticsPage, type AnalyticsActions } from './Analytics.tsx'
import { ServersPage, type ServersActions } from './Servers.tsx'
import { ServerToolRow } from './ServerToolRow.tsx'
import { VaultRequestRow } from './VaultRequestRow.tsx'
import { showServerRequests } from './server-request.ts'
import { vaultActions } from './vault-commands.ts'
import type { VaultActions } from './vault.ts'
import { DesktopQuitHold } from './QuitHold.tsx'
import { WindowZoom } from './WindowZoom.tsx'
import { ProductModel } from './model.ts'
import { TrialModel } from './trial-model.ts'
import { TrialDock, TrialGauge, TrialModal, TrialPromptNotice, type TrialInjected } from './Trial.tsx'
import { createUpdateSource } from './update-source.ts'
import { createUpdateAnalytics } from './update-analytics.ts'
import { createConnectionAnalytics } from './connection-analytics.ts'
import { createStaminaResource, staminaAddress } from './stamina-resource.ts'
import { createUsageWindowsResource } from './usage-windows-resource.ts'
import { CreditTopups } from './credit-topup.ts'
import { CreditsDock, type CreditsInjected } from './Credits.tsx'
import { createAccountResource } from './account-resource.ts'
import { createCreditsResource } from './credits-resource.ts'
import { createSubscriptionUsageResource } from './subscription-usage-resource.ts'
import { StaminaButtonFill } from './StaminaLiquid.tsx'
import { DesktopComposerNotice, type StaminaUpgradeInjected, type StaminaUpgradePresentation } from './StaminaUpgrade.tsx'
import { advanceStaminaUpgradeHistory, selectStaminaUpgrade } from './stamina-upgrade.ts'
import type {} from '@deepseek-ai/dsh-client-ui-schedule/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { StaminaModelState } from './stamina-selection.ts'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type { ProductAction } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SubscriptionUsage } from './SubscriptionUsage.tsx'
import { OpenAiSignInOverlay as OpenAiSignInDialog } from './OpenAiSignIn.tsx'
import { ClaudeConnectionOverlay, type ClaudeConnectionActions } from './ClaudeConnection.tsx'
import type { ClaudeConnectionStatus, ClaudeSignInFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { ExecutionStatus } from './Execution.tsx'
import { tokens, icons } from './theme.ts'
import { Sidebar, Leading, PanelIcon } from './Sidebar.tsx'
import { Onboarding } from './Onboarding.tsx'
import { Hero, RunningIndicator } from './Hero.tsx'
import { FirstUseTour } from './FirstUseTour.tsx'
import { AssistantMark } from './Brand.tsx'
import { PlanPage } from './Plans.tsx'
import { BackgroundReads } from './background-reads.ts'
import { BillingModel, type BillingApi } from './billing-model.ts'
import { BillingToolRow, billingToolNames } from './BillingToolRow.tsx'
import { ConnectionSuggestion, type ConnectionSuggestionInjected } from './ConnectionSuggestion.tsx'
import { observeConnectionSuggestions } from './connection-suggestions.ts'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { BillingInjected } from './contracts.ts'
import type { BillingSubscriptionId, CloudPlaces, CloudServerId, Result } from '@deepseek-ai/dsh-api-verboo-product/types'
import { PreferencesPage, Feedback } from './Pages.tsx'
import { ConnectionsPanel, pluginImportDraft, type ConnectionsNavigation, type PluginsInjected } from './Plugins.tsx'
import { installPanes } from './panes/install.ts'
import { leaves } from './panes/layout.ts'
import { CloudMode } from './cloud.ts'
import { ServerBrowsers } from './server-browser.ts'
import { installComputerUse } from './computer-use-host.ts'
import { ComputerUseControl } from './ComputerUseControl.tsx'
import { ComputerToolRow, computerToolName } from './ComputerToolRow.tsx'
import { CloudDialog, type CloudDialogInjected } from './CloudDialog.tsx'
import { selectStaminaForModel } from './stamina-selection.ts'

/** Product replacement for optional diagnostic readouts. */
function OmittedDiagnostic() { return null }

export const inject = [
  'slots',
  'configForms',
  'modelDirectories',
  'commandUi',
  'layout',
  'uiWorkspace',
  'workspaces',
  'locale',
  'theme',
  'shortcuts',
  'remote',
  'remote.account',
  'remote.openaiAccountLogin',
  'remote.llmOpenaiAccount',
  'remote.llmAnthropicConsole',
  'remote.session',
  'remote.verboo',
  'remote.verbooMcp',
  'remote.verbooAnalytics',
  'resources',
  'remoteAccess',
  'contextMenus',
  'connection',
  'sessions',
  'conversation',
  'uiConversation',
  'uiSession',
]
/**
 * Install product UI without changing the engine, Session persistence or chat transport.
 * @param ctx - product-scoped Client context.
 */
export function apply(ctx: Context, config: Config = Config({})): void {
  ctx.effect(
    () => ctx.locale.register('verboo', { en, pt, zh, ja, es, fr, de, ru }),
    'Verboo: dictionaries',
  )
  ctx.effect(
    () => ctx.theme.overrideTokens('verboo-code', tokens),
    'Verboo: palette',
  )
  ctx.effect(
    () => ctx.theme.overrideIcons('verboo-code', icons),
    'Verboo: icon family',
  )
  ctx.effect(() => ctx.modelDirectories.enableCompactMenu(), 'Verboo: compact model menu')
  const navigationSearch = createSnapshotStore(false)
  const connectionsNavigation = createSnapshotStore<ConnectionsNavigation>({ tab: 'accounts' })
  const showConnections = (target: ConnectionsNavigation) => {
    connectionsNavigation.set(target)
    ctx.layout.selectPanel('verboo.connections' as MainPanelId)
  }
  const background = new BackgroundReads(config.backgroundReads)
  const cloud = new CloudMode({
    switch: async (path, session, server, how, signal) => {
      const result = await ctx.remote.verboo.switchCloud(path, session, server, how, signal)
      return result.ok ? result.value : { outcome: 'failed' }
    },
    start: async (server) => {
      const result = await ctx.remote.verboo.controlServer(server, 'start', null)
      return result.ok && result.value.ok
    },
    resolve: async (path, file, keep) => {
      const result = await ctx.remote.verboo.resolveCloudConflict(path, file, keep)
      return result.ok ? result.value : null
    },
    restore: async (path) => {
      const result = await ctx.remote.verboo.restoreCloudFiles(path)
      return result.ok && result.value
    },
    allowSecrets: async (path, secrets) => {
      const result = await ctx.remote.verboo.allowCloudSecrets(path, secrets)
      return result.ok && result.value
    },
    abandon: async (path) => { await ctx.remote.verboo.abandonCloud(path) },
    titleOf: path => ctx.workspaces.list.getSnapshot().items.find(item => item.path === path)?.title ?? path,
    join: async ({ path, sessionId }, file, copies) => {
      let open = sessionId
      if (open === null) {
        const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.path === path)
        if (workspace === undefined) return false
        try {
          await ctx.uiWorkspace.openWorkspace(workspace.workspaceId, (id) => { open = id })
        } catch (_error) {
          // The Workspace notice already tells why the conversation was not created.
          return false
        }
      } else {
        // The project may be known through a subagent, whose parent conversation is not open.
        ctx.layout.beginNavigation()
        ctx.uiWorkspace.openSession(open)
      }
      const binding = open === null ? undefined : ctx.sessions.binding(open)
      const scope = open === null ? undefined : ctx.sessions.scope(open)
      if (!binding || !scope) return false
      const written = ctx.conversation.input.requestDraftInitialization(binding, {
        prompt: ctx.locale.bind('verboo')('cloudJoinPrompt', { file, copy: copies.join(', ') }), whenDraftExists: 'append',
      }) === 'applied'
      if (written) ctx.conversation.input.for(scope).focus()
      return written
    },
  }, config.cloudRetryMs, config.cloudAskMs)
  ctx.effect(() => () => { cloud.dispose() }, 'Verboo: cloud mode')
  ctx.effect(() => {
    const browsers = new ServerBrowsers(ctx, cloud, { retryMs: config.cloudRetryMs, absentMs: config.serverBrowserAbsentMs })
    const withdraw = ctx.provide('serverBrowser', browsers)
    return () => {
      withdraw()
      browsers.dispose()
    }
  }, 'Verboo: browser on a server')
  ctx.inject(['uiSession'], showServerRequests)
  ctx.effect(() => ctx.provide('scheduleAddresses', {
    offered: () => cloud.offered,
    request: async (task, action, signal) => {
      const answer = await ctx.remote.verboo.taskAddress(task, action, signal)
      return answer.ok ? answer.value : { state: 'failed' }
    },
  }), 'Verboo: web addresses of automations')
  const panes = installPanes(ctx, config, (axis) => {
    const consent = captureProductConsent()
    observeFeature(axis === 'x' ? 'pane_split_right' : 'pane_split_down', 'started', consent)
  }, () => { navigationSearch.set(true) })
  const seenInCloud = (session: SessionId | null) => { void ctx.remote.verboo.seenInCloud(session) }
  ctx.effect(() => {
    const follow = () => {
      const { layout } = panes.getSnapshot()
      let sessionId = leaves(layout.root).find(pane => pane.id === layout.focused)?.sessionId ?? null
      // A subagent works where the conversation that started it does.
      for (let from = sessionId; from !== null; from = ctx.sessions.subagentAddress(from)?.parentSessionId ?? null) sessionId = from
      const workspace = sessionId === null ? undefined
        : ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(sessionId))
      cloud.focus(sessionId === null || workspace === undefined ? null : { path: workspace.path, sessionId })
      // What is open in front of the user needs no reminder.
      const focused = sessionId
      if (focused !== null && cloud.absence.getSnapshot()?.conversations.some(({ id }) => id === focused)) seenInCloud(focused)
    }
    const stops = [
      panes.subscribe(follow), ctx.sessions.list.subscribe(follow), ctx.workspaces.list.subscribe(follow), cloud.absence.subscribe(follow),
    ]
    follow()
    return () => { for (const stop of stops) stop() }
  }, 'Verboo: project of the focused conversation')
  ctx.remoteAccess.whenAccess('verboo/watchCloud', () => {
    const stream = ctx.remote.$stream<CloudPlaces>({
      name: 'verboo-cloud', open: signal => ctx.remote.verboo.watchCloud({
        languages: navigator.languages, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }, signal), ended: () => new Error('cloud_stream_ended'),
    })
    void (async () => {
      for await (const frame of stream) {
        cloud.place(frame.value)
        frame.accept()
      }
    })().catch((error: unknown) => { console.error('Verboo: the cloud state could not be followed', error) })
    return () => { void stream.dispose() }
  })
  const navigationEntries = createSnapshotStore<
    readonly { id: MainPanelId; label: string }[]
  >([])
  ctx.slots.inject('sidebar.panellist', () => {
    const sync = () =>{
      navigationEntries.set(
        ctx.slots
          .entriesOfSlot('sidebar.panellist')
          .map(({ options }) => {
            const id = options.id as MainPanelId
            return { id, label: resolveSlotLabel(options.label) ?? id }
          }),
      ) }
    sync()
    const off = ctx.slots.subscribe('sidebar.panellist', sync)
    const localeOff = ctx.locale.subscribe(sync)
    return () => {
      off()
      localeOff()
      navigationEntries.set([])
    }
  })
  const widthForm = ctx.configForms.get<Pick<Config, 'conversationWidth'>>('ui-verboo')
  const preferenceValue = (): PreferenceSnapshot => ({
    theme: ctx.theme.getTheme().preference,
    fontSizes: ctx.theme.getTheme().fontSizes,
    conversationWidth: widthForm.getSnapshot().value?.conversationWidth ?? config.conversationWidth,
    canSetConversationWidth: widthForm.getSnapshot().status === 'ready',
    locale: ctx.locale.getLocale().active,
    languages: ctx.locale
      .getLocale()
      .locales.map(l => ({ id: l.id, label: l.label })),
  })
  const preferences = createSnapshotStore(preferenceValue())
  ctx.effect(() => widthForm.subscribe(() => { preferences.set(preferenceValue()) }), 'Verboo: conversation width preference')
  ctx.effect(() => ctx.remote.$on('api-session/turn-completed', () => {
    if (localStorage.getItem('dsh.verboo.notifications.v1') !== 'on') return
    const native = globalThis.__VERBOO_DESKTOP__
    if (!native?.notifyTaskComplete) return
    const t = ctx.locale.bind('verboo')
    void native.notifyTaskComplete(t('settingsNotificationTitle'), t('settingsNotificationBody')).catch(() => {})
  }), 'Verboo: completed task notification')
  ctx.on('theme/change', () =>{  preferences.set(preferenceValue()) })
  ctx.on('locale/change', () =>{  preferences.set(preferenceValue()) })
  const metadata = (): AccountClientMetadata => ({
    version: process.env.DSH_CLIENT_VERSION ?? 'development',
    locale: ctx.locale.getLocale().active,
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  })
  // Account handoffs reserve their destination inside the click and then open
  // the Host-issued URL; the product link service owns both steps.
  const navigation = new ExternalNavigation(() => ctx.get('externalLinks'))
  const open = (url: string) => navigation.open(url)
  ctx.effect(() => () =>{  navigation.release() }, 'Verboo: browser reservations')
  // Fixed categories only: never send a provider label, server name, or URL.
  const captureProductConsent = (): FeatureConsent | undefined => captureFeatureConsent(analyticsStatus.getSnapshot())
  const captureOwnedConsent = () => {
    const owner = model.state.getSnapshot().profile?.id
    const consent = captureProductConsent()
    if (!owner || !consent) return
    const revision = analyticsRevision
    return {
      consent,
      current: () => analyticsStateMatches(revision) && owner === model.state.getSnapshot().profile?.id,
    }
  }
  const observeFeature = (feature: ProductFeature, outcome: 'started' | 'completed' | 'failed' | 'cancelled', consent: FeatureConsent | undefined, model?: ProductModelDetails, operationId?: string): void => {
    if (!consent) return
    void (async () => {
      try {
        // Typert requires every declared argument position, including optional values.
        await ctx.remote.verbooAnalytics.feature(feature, outcome, consent.subjectId, consent.revision, consent.proof, model, operationId)
      } catch (_error) { /* Optional measurement cannot interrupt the product action. */ }
    })()
  }
  const observeIntegration = (feature: ProductIntegrationClientFeature, toolkit: string, consent: FeatureConsent | undefined): void => {
    if (!consent || !globalThis.__VERBOO_DESKTOP__) return
    void (async () => {
      try {
        await ctx.remote.verbooAnalytics.integrationFeature(feature, toolkit, consent.subjectId, consent.revision, consent.proof)
      } catch (_error) { /* Optional measurement cannot interrupt the connection flow. */ }
    })()
  }
  const trackFeatureOperation = async <T>(
    feature: 'mcp' | 'checkout', request: () => Promise<T>, completed: (value: T) => boolean, enabled = true,
  ): Promise<T> => {
    if (!enabled) return request()
    const observation = captureOwnedConsent()
    if (!observation) return request()
    let outcome: 'completed' | 'failed' = 'failed'
    try {
      const value = await request()
      if (completed(value)) outcome = 'completed'
      return value
    } finally {
      if (observation.current()) observeFeature(feature, outcome, observation.consent)
    }
  }
  const trackProductOperation = async <T>(
    action: ProductAction, request: () => Promise<T>, completed: (value: T) => boolean,
  ): Promise<T> => {
    const observe = ctx.uiConversation.beginProductAction(action)
    let outcome: 'completed' | 'failed' = 'failed'
    try {
      const value = await request()
      if (completed(value)) outcome = 'completed'
      return value
    } finally {
      observe(outcome)
    }
  }
  const model = new ProductModel(
    {
      profile: async () => {
        const r = await ctx.remote.account.getProfile(metadata())
        if (!r.ok || r.value?.status !== 'ready') return null
        return r.value.value
      },
      start: async () => {
        const desktop = Boolean(globalThis.__VERBOO_DESKTOP__)
        const consent = desktop ? captureProductConsent() : undefined
        try {
          const r = await ctx.remote.account.startSignIn(metadata(), location.origin, desktop ? 'desktop' : 'web')
          if (!r.ok) throw new Error('sign_in_failed')
          return r.value
        } catch (error) {
          observeFeature('desktop_signin_prepare', 'failed', consent)
          throw error
        }
      },
      cancel: async (id) => {
        const r = await ctx.remote.account.cancelSignIn(id)
        if (!r.ok) throw new Error('cancel_failed')
        return r.value
      },
      signOut: async () => {
        const r = await ctx.remote.account.signOut(metadata())
        if (!r.ok) throw new Error('sign_out_failed')
        return r.value
      },
      plans: async () => {
        const r = await background.run(() => ctx.remote.verboo.getPlans())
        return r.ok ? r.value : { ok: false, code: 'request_failed' }
      },
      connections: async () => {
        const r = await background.run(() => ctx.remote.verboo.getConnections())
        return r.ok ? r.value : { ok: false, code: 'request_failed' }
      },
      servers: async () => {
        const r = await background.run(() => ctx.remote.verboo.getServers())
        return r.ok ? r.value : { ok: false, code: 'request_failed' }
      },
      connect: async (slug, label) => {
        const r = await trackProductOperation('integration_connect', () => trackFeatureOperation('mcp', () => ctx.remote.verboo.connect(slug, label), result => result.ok && result.value.ok), result => result.ok && result.value.ok)
        return r.ok ? r.value : { ok: false, code: 'request_failed' }
      },
      observeConnectionAuthorization: () => {
        if (!globalThis.__VERBOO_DESKTOP__) return undefined
        const observation = captureOwnedConsent()
        if (!observation) return undefined
        return (toolkit) => {
          if (observation.current()) observeIntegration('integration_connected', toolkit, observation.consent)
        }
      },
      disconnect: async (id) => {
        const r = await ctx.remote.verboo.disconnect(id)
        return r.ok ? r.value : { ok: false, code: 'request_failed' }
      },
      mcpServers: async () => {
        const r = await ctx.remote.verbooMcp.list()
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      saveMcpServer: async (input) => {
        const r = await trackProductOperation('mcp_configure', () => trackFeatureOperation('mcp', () => ctx.remote.verbooMcp.save(input), result => result.ok && result.value.ok), result => result.ok && result.value.ok)
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      deleteMcpServer: async (name) => {
        const r = await ctx.remote.verbooMcp.removeServer(name)
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      setMcpEnabled: async (name, enabled) => {
        const r = await ctx.remote.verbooMcp.setEnabled(name, enabled)
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      signInMcpServer: async (name) => {
        const r = await trackProductOperation('mcp_connect', () => ctx.remote.verbooMcp.signIn(name), result => result.ok && result.value.ok)
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      setMcpToken: async (name, token) => {
        const r = await trackProductOperation('mcp_connect', () => ctx.remote.verbooMcp.setToken(name, token), result => result.ok && result.value.ok)
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      signOutMcpServer: async (name) => {
        const r = await ctx.remote.verbooMcp.signOut(name)
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      probeMcpServer: async (input, signal) => {
        const r = await trackProductOperation('mcp_probe', () => ctx.remote.verbooMcp.probe(input, signal), result => result.ok && result.value.ok)
        return r.ok ? r.value : { ok: false, code: 'contract_error' as const, message: r.error.message }
      },
      billing: async (id, purchase) => {
        const r = await trackFeatureOperation('checkout', () => ctx.remote.verboo.billingURL(id, purchase), result => result.ok && result.value.ok, purchase)
        return r.ok ? r.value : { ok: false, code: 'request_failed' }
      },
      open,
      openSignIn: async (url) => {
        const consent = globalThis.__VERBOO_DESKTOP__ ? captureProductConsent() : undefined
        try {
          await open(url)
          observeFeature('desktop_signin_browser_open', 'completed', consent)
        } catch (error) {
          observeFeature('desktop_signin_browser_open', 'failed', consent)
          throw error
        }
      },
      initializeModel: async () => {
        const result = await ctx.remote.session.initializeDefaultModel()
        if (result.ok && globalThis.__VERBOO_DESKTOP__) ctx.modelDirectories.refreshCatalog()
        return result.ok
      },
    },
    config.handoffTimeoutMs,
  )
  ctx.effect(() => () =>{  model.dispose() }, 'Verboo: presenter lifetime')
  let trialStorage: Storage | undefined
  try { trialStorage = globalThis.localStorage } catch { /* Reading remains available when storage is blocked. */ }
  const trial = new TrialModel({
    status: async (signal) => { const r = await background.run(() => ctx.remote.verboo.getTrialStatus(signal), signal); return r.ok ? r.value : { ok: false, code: 'request_failed' } },
    offer: async (id, plan, method) => { const r = await ctx.remote.verboo.trialOffer(id, plan, method); return r.ok ? r.value : { ok: false, code: 'request_failed' } },
    confirm: async (id, method, request) => { const r = await ctx.remote.verboo.confirmTrialOffer(id, method, request); return r.ok ? r.value : { ok: false, code: 'request_failed' } },
    resume: async (id, trialId) => { const r = await ctx.remote.verboo.resumeTrialPayment(id, trialId); return r.ok ? r.value : { ok: false, code: 'request_failed' } },
    payment: async (id) => { const r = await ctx.remote.verboo.trialPaymentStatus(id); return r.ok ? r.value : { ok: false, code: 'request_failed' } },
    open, refreshPlans: () => { void model.loadPlans() },
  }, model.state, trialStorage)
  ctx.effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      trial.adopt()
      if (document.visibilityState !== 'visible' || !navigator.onLine) { trial.pause(); return }
      void trial.refresh()
    }
    const tick = () => {
      refresh()
      timer = setTimeout(tick, config.refreshIntervalMs)
    }
    const stop = model.state.subscribe(refresh)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    window.addEventListener('focus', refresh)
    tick()
    return () => {
      clearTimeout(timer); stop(); trial.dispose()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); window.removeEventListener('focus', refresh)
    }
  }, 'Verboo: trial attention')
  // The sidebar meter outlives every conversation, so it keeps the last Verboo group while the focused
  // pane is empty or its route names no known group.
  const focusedStaminaModel = createSnapshotStore<StaminaModelState>({ current: null })
  let staminaOwner: string | null = null
  const followStaminaModel = (grouped: StaminaModelState['current']) => {
    const owner = model.state.getSnapshot().profile?.id ?? null
    const switched = owner !== null && owner !== staminaOwner
    if (switched) staminaOwner = owner
    const kept = switched ? null : focusedStaminaModel.getSnapshot().current
    const current = grouped ?? kept
    if (current !== focusedStaminaModel.getSnapshot().current) focusedStaminaModel.set({ current })
  }
  ctx.effect(() => {
    let selectedBinding: unknown
    let stopModel: (() => void) | undefined
    let stopTrialEvents: (() => void) | undefined
    const sync = () => {
      // Restored pane IDs may precede their Session scope and retained binding.
      const { session, binding } = focusedBinding(panes.getSnapshot(), ctx.sessions)
      if (binding !== selectedBinding) {
        stopModel?.()
        stopTrialEvents?.()
        stopModel = undefined
        stopTrialEvents = undefined
        selectedBinding = binding
        trial.focusSession(binding === undefined ? null : session)
        if (binding !== undefined && session !== null) {
          let latestAnswerTurn: number | undefined
          stopModel = ctx.modelDirectories.directoryFor(session).store.subscribe(sync)
          stopTrialEvents = binding.eventSource.subscribe(() => {
            const { change } = binding.eventSource.getSnapshot()
            const entries = change.kind === 'append' ? change.entries
              : change.kind === 'settle-assistant' && change.entry !== undefined ? [change.entry] : []
            for (const { event } of entries) {
              if (event.type === 'turn/start') {
                latestAnswerTurn = undefined
                trial.startTrialTurn()
              } else if (event.type === 'assistant/message') {
                const content = event.data.message.content
                latestAnswerTurn = !event.data.interrupted && content.some(part => part.type === 'text' && part.text.trim() !== '') &&
                  !content.some(part => part.type === 'tool-call') ? event.data.turn : undefined
              } else if (event.type === 'turn/end') {
                const reason = event.data.reason
                if (reason.kind === 'error' &&
                  (reason.error.code === 'VERBOO_TRIAL_BALANCE' || reason.error.code === 'VERBOO_TRIAL_EXHAUSTED' ||
                    reason.error.code === 'VERBOO_TRIAL_ACCOUNTING_PENDING')) {
                  trial.refreshAfterRefusal()
                } else if ((reason.kind === 'completed' || reason.kind === 'max-tokens') && latestAnswerTurn === event.data.turn) {
                  if (reason.kind === 'completed') trial.recordTrialAnswer(session)
                  trial.refreshAfterAnswer()
                }
              }
            }
          })
        }
      }
      const selected = binding === undefined || session === null ? null
        : ctx.modelDirectories.directoryFor(session).store.getSnapshot().current
      const group = selectStaminaForModel(model.state.getSnapshot().plans, selected, undefined).group
      trial.selectGroup(group?.id ?? null, group?.slug ?? null)
      followStaminaModel(group === null || group.id === null ? null : selected)
    }
    const stopPanes = panes.subscribe(sync)
    const stopAccount = model.state.subscribe(sync)
    const stopSessions = ctx.sessions.list.subscribe(sync)
    sync()
    return () => { stopPanes(); stopAccount(); stopSessions(); stopModel?.(); stopTrialEvents?.() }
  }, 'Verboo: focused trial group')
  const billingResult = async <T>(response: Promise<{ ok: true; value: Result<T> } | { ok: false }>): Promise<Result<T>> => {
    const result = await response
    if (result.ok) return result.value
    return { ok: false, code: 'request_failed' }
  }
  const desktopPayments = globalThis.__VERBOO_DESKTOP__
  const presentCardSetup = desktopPayments?.openCardSetup
  const openCardSetup: BillingApi['openCardSetup'] = presentCardSetup && (async (operation, setup, labels, signal) => {
    const close = () => { void desktopPayments.closeCardSetup?.(operation).catch(() => {}) }
    signal.addEventListener('abort', close, { once: true })
    try {
      return await presentCardSetup({
        ...setup, operation, labels, locale: ctx.locale.getLocale().active,
        theme: ctx.theme.getTheme().active.colorScheme,
      })
    } finally {
      signal.removeEventListener('abort', close)
    }
  })
  const billing = new BillingModel({
    captureBilling: () => {
      if (!desktopPayments) return
      const observation = captureOwnedConsent()
      if (!observation) return
      const { subjectId, revision, proof } = observation.consent
      return (activity) => {
        const current = captureProductConsent()
        if (!observation.current() || current?.subjectId !== subjectId || current.revision !== revision) return
        void (async () => {
          try {
            await ctx.remote.verbooAnalytics.billing(activity, subjectId, revision, proof)
          } catch (_error) { /* Optional measurement cannot interrupt the billing action. */ }
        })()
      }
    },
    options: (id, interval) => billingResult(ctx.remote.verboo.billingOptions(id, interval)),
    quote: (id, interval, campaign) => billingResult(campaign
      ? ctx.remote.verboo.quoteCampaignPurchase(id, interval, campaign)
      : ctx.remote.verboo.quotePurchase(id, interval)),
    confirm: id => billingResult(ctx.remote.verboo.confirmPurchase(id)),
    current: signal => billingResult(background.run(() => ctx.remote.verboo.currentPurchase(signal), signal)),
    reopen: id => billingResult(ctx.remote.verboo.resumePurchase(id)),
    retry: id => billingResult(ctx.remote.verboo.retryPurchase(id)),
    abandon: id => billingResult(ctx.remote.verboo.abandonPurchase(id)),
    terms: () => billingResult(ctx.remote.verboo.billingTermsURL()),
    dismiss: id => billingResult(ctx.remote.verboo.dismissPurchase(id)),
    quoteChange: (id, plan, interval, removeTier) => billingResult(ctx.remote.verboo.quotePlanChange(id, plan, interval, removeTier)),
    confirmChange: id => billingResult(ctx.remote.verboo.confirmPlanChange(id)),
    currentChange: (id, signal) => billingResult(background.run(() => ctx.remote.verboo.currentBillingChange(id, signal), signal)),
    changeStatus: (id, signal) => billingResult(ctx.remote.verboo.billingChangeStatus(id, signal)),
    update: (id, action) => billingResult(ctx.remote.verboo.updateSubscription(id, action, ctx.locale.getLocale().active)),
    currentLifecycle: (id, signal, check) => billingResult(
      background.run(() => ctx.remote.verboo.currentSubscriptionLifecycle(id, check, signal), signal)),
    invoices: id => billingResult(ctx.remote.verboo.billingInvoices(id)),
    portal: id => billingResult(ctx.remote.verboo.billingPortal(id)),
    startCardUpdate: (id, request, embedded) => billingResult(ctx.remote.verboo.startBillingCardUpdate(id, request, embedded)),
    currentCardUpdate: (id, signal) => billingResult(background.run(() => ctx.remote.verboo.currentBillingCardUpdate(id, signal), signal)),
    ...(openCardSetup && { openCardSetup }),
    open, refreshPlans: async () => { await model.loadPlans() },
  }, model.state)
  ctx.effect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void billing.refresh()
      else billing.pause()
    }
    const returnFromPortal = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void billing.refresh(true)
      else billing.pause()
    }
    const adopt = () => { billing.adopt(); refresh() }
    const stop = model.state.subscribe(adopt)
    const timer = setInterval(refresh, config.refreshIntervalMs)
    document.addEventListener('visibilitychange', returnFromPortal)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    window.addEventListener('focus', returnFromPortal)
    adopt()
    return () => {
      billing.dispose()
      clearInterval(timer)
      stop()
      document.removeEventListener('visibilitychange', returnFromPortal)
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', refresh)
      window.removeEventListener('focus', returnFromPortal)
    }
  }, 'Verboo: billing reconciliation')
  const inBrowser = (work: () => Promise<void>) => {
    if (billing.state.getSnapshot().busy) return
    try {
      navigation.reserve()
      void work().finally(() => { navigation.release() })
    } catch (_error) { model.reportNavigationFailure(true) }
  }
  const desktopUpdate = createUpdateSource()
  const stamina = createStaminaResource(
    signal => background.run(() => ctx.remote.verboo.getStamina(signal), signal),
    model.state,
    config.staminaRefreshIntervalMs,
  )
  ctx.effect(() => ctx.resources.register(stamina.provider), 'Verboo: account stamina')
  const allowance = createUsageWindowsResource(
    signal => background.run(() => ctx.remote.verboo.getUsageWindows(signal), signal), model.state, config.usageWindowsRefreshIntervalMs,
  )
  ctx.effect(() => ctx.resources.register(allowance.provider), 'Verboo: account allowance')
  const credits = createCreditsResource(
    signal => background.run(() => ctx.remote.verboo.getCredits(signal), signal), model.state, config.creditsRefreshIntervalMs,
  )
  ctx.effect(() => ctx.resources.register(credits.provider), 'Verboo: account credits')
  // One at a time and apart from the other reads, which a server that does not answer would keep waiting.
  const serverReads = new BackgroundReads(1)
  const serverUsage = createAccountResource(
    'verboo-server-usage',
    (signal, id) => serverReads.run(() => ctx.remote.verboo.getServerUsage(id as CloudServerId, signal), signal),
    model.state, config.serverUsageRefreshIntervalMs,
  )
  ctx.effect(() => ctx.resources.register(serverUsage.provider), 'Verboo: usage of the servers')
  const pinned = ctx.configForms.get<Pick<Config, 'pinnedServers'>>('ui-verboo')
  const pins: ServerPinsInjected = {
    hooks: { pinnedServers: pinned },
    pinServer: (id, pin) => {
      const path = ['pinnedServers', id]
      return pinned.mutate(pin ? [{ op: 'set', path, value: true }] : [{ op: 'unset', path }]).catch(() => false)
    },
  }
  const creditTopups = new CreditTopups({
    start: amount => trackFeatureOperation('checkout', () => billingResult(ctx.remote.verboo.startCreditTopup(amount)), result => result.ok),
    status: (id, signal) => billingResult(ctx.remote.verboo.getCreditTopup(id, signal)),
    terms: () => billingResult(ctx.remote.verboo.billingTermsURL()),
    open: url => open(url).catch(() => { model.reportNavigationFailure(true) }),
    paid: () => {
      credits.refresh()
      // An account without a plan gets its first available models from these credits.
      void model.initializeModel()
    },
  }, model.state)
  ctx.effect(() => {
    const check = () => { if (document.visibilityState === 'visible') void creditTopups.check() }
    const timer = setInterval(check, config.refreshIntervalMs)
    const stop = model.state.subscribe(() => { creditTopups.adopt() })
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      stop()
      window.removeEventListener('focus', check)
      creditTopups.dismiss()
    }
  }, 'Verboo: credit top-up')
  ctx.effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    // A refused or interrupted turn changes the balance too, so every stop reads it. The gateway settles
    // a paid request shortly after its response ends, which the second read picks up.
    const stop = ctx.remote.$on('api-session/status', (sessionId, running) => {
      if (running || ctx.modelDirectories.directoryFor(sessionId).store.getSnapshot().current?.provider !== 'verboo-credits') return
      credits.refresh()
      clearTimeout(timer)
      timer = setTimeout(() => { credits.refresh() }, config.refreshIntervalMs)
    })
    return () => { clearTimeout(timer); stop() }
  }, 'Verboo: credits when a paid turn stops')
  const creditsFace = (): CreditsInjected => ({
    hooks: { creditTopup: creditTopups.state },
    refreshCredits: () => { credits.refresh() },
    startCreditTopup: (amount) => { inBrowser(() => creditTopups.start(amount)) },
    reopenCreditTopup: () => { inBrowser(() => creditTopups.reopen()) },
    openCreditTerms: () => { inBrowser(() => creditTopups.openTerms()) },
    dismissCreditTopup: () => { creditTopups.dismiss() },
    acknowledgeCreditTopup: () => { creditTopups.acknowledge() },
  })
  const subscriptionUsage = createSubscriptionUsageResource(
    signal => ctx.remote.llmOpenaiAccount.usage(signal),
    model.state,
    config.subscriptionUsageRefreshIntervalMs,
  )
  ctx.effect(() => ctx.resources.register(subscriptionUsage.provider), 'Verboo: subscription usage')
  // The Host serves the callback on its own loopback origin, so the reader never
  // copies a code between windows: the browser returns there and the exchange
  // finishes without leaving the dialog.
  const openAiCallbackUrl = (): string => `${location.origin}/auth/callback`
  const openAiSignIn = async (): Promise<{ url: string; handle: string } | undefined> => {
    try {
      const started = await ctx.remote.openaiAccountLogin.beginLogin(openAiCallbackUrl())
      if (!started.ok) return undefined
      await ctx.get('externalLinks')?.open(started.value.url)
      return started.value
    } catch (_error) { return undefined } // The dialog reports an unsuccessful start inline.
  }
  const completeOpenAiSignIn = async (handle: string): Promise<boolean> => {
    try {
      const finished = await ctx.remote.openaiAccountLogin.awaitLogin(handle)
      if (!finished.ok) return false
      externalStatus.set(finished.value)
      subscriptionUsage.refresh()
      ctx.modelDirectories.refreshCatalog()
      // The provider lists the models of this account. The read runs in the
      // background and never holds the dialog open.
      void (async () => {
        try {
          const discovered = await ctx.remote.llmOpenaiAccount.discoverModels()
          if (discovered.ok && discovered.value) {
            ctx.modelDirectories.refreshCatalog()
            await ctx.remote.session.initializeDefaultModel()
          }
        } catch (_error) { /* A failed read leaves the previous model list available. */ }
      })()
      return true
    } catch (_error) { return false } // The dialog reports an unsuccessful exchange inline.
  }
  const openAiStatus = async (): Promise<OpenAiStatus> => {
    try {
      const status = await ctx.remote.openaiAccountLogin.status()
      return status.ok ? status.value : { signedIn: false }
    } catch (_error) { return { signedIn: false } } // An unreadable status reports no session.
  }
  const signOutOpenAi = async (): Promise<void> => {
    try {
      const result = await ctx.remote.openaiAccountLogin.signOut()
      if (result.ok) {
        externalStatus.set({ signedIn: false })
        subscriptionUsage.refresh()
        ctx.modelDirectories.refreshCatalog()
      }
    } catch (_error) { /* The dialog re-reads the stored session after a refused sign-out. */ }
  }
  const externalStatus = createSnapshotStore<OpenAiStatus>({ signedIn: false })
  const claudeStatus = createSnapshotStore<ClaudeConnectionStatus>({ connected: false, installed: true })
  const claudeDialogOpen = createSnapshotStore({ open: false })
  const reloadClaudeStatus = async (): Promise<void> => {
    try {
      const status = await ctx.remote.llmAnthropicConsole.status()
      if (status.ok) claudeStatus.set(status.value)
    } catch (_error) { /* An unreadable status keeps the last one; opening the dialog reads it again. */ }
  }
  const openPage = (url: string): void => { void open(url).catch(() => { model.reportActionFailure() }) }
  // Connecting changes which models are offered and nothing else: each token is
  // billed to the reader, so only they move a conversation or the default to Claude.
  const claudeConnection: ClaudeConnectionActions = {
    signIn: async (signal, onApprove) => {
      let failure: ClaudeSignInFailure | null = 'not-completed'
      try {
        for await (const step of ctx.remote.llmAnthropicConsole.signIn(signal)) {
          if (step.phase === 'approve') {
            openPage(step.url)
            onApprove(step.url)
          } else failure = step.phase === 'connected' ? null : step.reason
        }
      } catch (_error) { /* A closed dialog or a lost Host ends the stream; the status below tells what is stored. */ }
      await reloadClaudeStatus()
      ctx.modelDirectories.refreshCatalog()
      return failure
    },
    signOut: async () => {
      try {
        const removed = await ctx.remote.llmAnthropicConsole.signOut()
        if (!removed.ok) return false
      } catch (_error) { return false } // The dialog reports that the sign-in is still stored.
      await reloadClaudeStatus()
      ctx.modelDirectories.refreshCatalog()
      return true
    },
    recheck: reloadClaudeStatus,
    openPage,
    close: () => { claudeDialogOpen.set({ open: false }) },
  }
  const analyticsStatus = createSnapshotStore<ProductAnalyticsStatus | null>(null)
  if (globalThis.__VERBOO_DESKTOP__) {
    const reportIssue = (issue: ProductIssue): void => {
      const consent = captureProductConsent()
      if (consent === undefined) return
      void (async () => {
        try {
          await ctx.remote.verbooAnalytics.desktopIssue(issue, consent.subjectId, consent.revision, consent.proof)
        } catch (_error: unknown) { /* Optional measurement must leave notice rendering available. */ }
      })()
    }
    ctx.on('chat/turn-notice-visible', (sessionId, notice) => {
      reportIssue({ kind: 'turn', sessionId, turn: notice.turn,
        reason: notice.kind === 'output-limit' ? 'output_limit' : productIssueReason(notice.code, notice.message) })
    })
    ctx.effect(() => observeDesktopIssues(
      reportIssue,
      listener => ctx.slots.onEntryError((_key, _registration, error) => { listener(error) }),
    ), 'Verboo: visible Desktop alerts and renderer errors')
  }
  let analyticsOwner: string | undefined
  let analyticsRevision = 0
  ctx.effect(() => {
    const observe = createUpdateAnalytics(captureProductConsent, observeFeature)
    return desktopUpdate.state.subscribe(() => { observe(desktopUpdate.state.getSnapshot()) })
  }, 'Verboo: desktop update analytics')
  ctx.effect(() => desktopUpdate.start(), 'Verboo: desktop update status')
  ctx.effect(() => {
    if (globalThis.__VERBOO_UPDATE__ === undefined) return () => {}
    const connection = (ctx.get('connection') as ConnectionHandle).state
    let active = true
    const observe = createConnectionAnalytics(captureProductConsent,
      (consent) => { queueMicrotask(() => {
        if (active && connection.getSnapshot() === 'connected') observeFeature('desktop_connection_recovered', 'completed', consent)
      }) })
    observe(connection.getSnapshot())
    const unsubscribe = connection.subscribe(() => { observe(connection.getSnapshot()) })
    return () => { active = false; unsubscribe() }
  }, 'Verboo: connection recovery analytics')
  let analyticsReading = false
  let analyticsDisposed = false
  const featureObserver = (feature: 'model_switch' | 'plan' | 'goal') => {
    const observation = captureOwnedConsent()
    if (!observation) return undefined
    return (outcome: 'completed' | 'failed') => {
      if (observation.current()) observeFeature(feature, outcome, observation.consent)
    }
  }
  ctx.effect(() => ctx.modelDirectories.observeModelSwitch(() => featureObserver('model_switch')), 'Verboo: model switch analytics')
  ctx.effect(() => ctx.modelDirectories.observeModelChoices((selected) => {
    const observation = captureOwnedConsent()
    const dimensions = modelDimensions(selected)
    if (!observation) return undefined
    return () => {
      if (observation.current()) observeFeature('model_choice', 'completed', observation.consent, dimensions)
    }
  }), 'Verboo: model choice analytics')
  ctx.effect(() => ctx.commandUi.observeFeatureCommands(featureObserver), 'Verboo: command feature analytics')
  ctx.effect(() => ctx.uiConversation.observeProductActions((action) => {
    if (!globalThis.__VERBOO_DESKTOP__) return undefined
    const observation = captureOwnedConsent()
    if (!observation) return undefined
    observeFeature(action, 'started', observation.consent)
    return (outcome) => {
      if (observation.current()) observeFeature(action, outcome, observation.consent)
    }
  }), 'Verboo: product action analytics')
  ctx.effect(() => ctx.uiConversation.observeControlClicks((control) => {
    observeFeature(control, 'started', captureProductConsent())
  }), 'Verboo: conversation control analytics')
  ctx.effect(() => ctx.uiConversation.observeMessageSubmissions((feature, selected, sessionId) => {
    const observation = captureOwnedConsent()
    if (!observation) return undefined
    const dimensions = modelDimensions(ctx.modelDirectories.directoryFor(sessionId).productMessageModel() ?? selected)
    return () => {
      if (observation.current()) observeFeature(feature, 'started', observation.consent, dimensions)
    }
  }), 'Verboo: message submission analytics')
  const analyticsStateMatches = (revision: number): boolean => revision === analyticsRevision && !analyticsDisposed
  const refreshAnalytics = async (): Promise<void> => {
    const snapshot = model.state.getSnapshot()
    const owner = snapshot.profile?.id ?? (globalThis.__VERBOO_DESKTOP__ && snapshot.view?.status === 'signed-out'
      ? 'desktop-anonymous' : undefined)
    if (owner !== analyticsOwner) {
      analyticsOwner = owner
      analyticsRevision++
      analyticsStatus.set(null)
    }
    if (owner === undefined || analyticsReading || analyticsDisposed) return
    const revision = analyticsRevision
    analyticsReading = true
    let status: ProductAnalyticsStatus | null = null
    try {
      const result = await background.run(() => ctx.remote.verbooAnalytics.status())
      if (result.ok) status = result.value
    } catch (_error) { /* A failed read leaves analytics unavailable. */ }
    finally {
      if (analyticsStateMatches(revision)) analyticsStatus.set(status)
      analyticsReading = false
    }
  }
  ctx.effect(() => {
    const unsubscribe = model.state.subscribe(() => { void refreshAnalytics() })
    const timer = setInterval(() => { void refreshAnalytics() }, 15000)
    void refreshAnalytics()
    return () => { analyticsDisposed = true; analyticsRevision++; clearInterval(timer); unsubscribe() }
  }, 'Verboo: analytics status')
  const desktop = globalThis.__VERBOO_DESKTOP__
  if (desktop) {
    ctx.effect(() => {
      type Stage = Extract<ProductFeature, 'desktop_signin_prepare' | 'desktop_signin_authorization' | 'desktop_signin_callback'>
      let current: { id: string; phase: string; stage: Stage; consent: FeatureConsent | undefined } | undefined
      return model.state.subscribe(() => {
        const attempt = model.state.getSnapshot().view?.attempt
        if (!attempt) { current = undefined; return }
        if (current?.id !== attempt.id) {
          current = { id: attempt.id, phase: '', stage: 'desktop_signin_prepare', consent: captureProductConsent() }
        }
        if (current.phase === attempt.phase) return
        current.phase = attempt.phase
        const stage: Stage | undefined = attempt.phase === 'waiting-browser' ? 'desktop_signin_authorization'
          : attempt.phase === 'exchanging' || attempt.phase === 'committing' ? 'desktop_signin_callback' : undefined
        if (stage && stage !== current.stage) {
          current.stage = stage
          observeFeature(stage, 'started', current.consent)
        }
        if (attempt.phase === 'failed' || attempt.phase === 'expired') {
          observeFeature(current.stage, 'failed', current.consent)
        }
        if (attempt.phase === 'cancelled' && current.stage !== 'desktop_signin_prepare') {
          observeFeature(current.stage, 'cancelled', current.consent)
        }
      })
    }, 'Verboo: sign-in diagnostics')
    ctx.effect(() => {
      const features = new Map<unknown, ProductFeature>([
        ['runtime', 'desktop_startup_recovered_runtime'],
        ['timeout', 'desktop_startup_recovered_timeout'],
        ['early_exit', 'desktop_startup_recovered_early_exit'],
        ['profile', 'desktop_startup_recovered_profile'],
        ['other', 'desktop_startup_recovered_other'],
      ])
      let pending = false
      let consumed = false
      let active = true
      const check = async () => {
        const consent = captureProductConsent()
        if (!consent || pending || consumed || !desktop.takeStartupDiagnostic) return
        const revision = analyticsRevision
        pending = true
        try {
          const feature = features.get(await desktop.takeStartupDiagnostic())
          consumed = true
          if (active && feature && analyticsStateMatches(revision)) observeFeature(feature, 'completed', consent)
        } catch (_error) { /* A later status refresh may retry a busy native store. */ }
        finally { pending = false }
      }
      const unsubscribe = analyticsStatus.subscribe(() => { void check() })
      void check()
      return () => { active = false; unsubscribe() }
    }, 'Verboo: recovered startup diagnostics')
  }
  ctx.effect(() => {
    const busyForm = ctx.configForms.get<{ busyEnter: 'queue' | 'steer' }>('ui-conversation')
    const appearanceForm = ctx.configForms.get<Pick<Config, 'minimalist'>>('ui-verboo')
    const toolsForm = ctx.configForms.get<{ enabled: boolean }>('ui-settings')
    const presetForm = ctx.configForms.get<{ selectedDefault: string }>('agent-preset-registry')
    const last = new Map<string, string>()
    const languages: Readonly<Record<string, ProductFeature>> = {
      en: 'preference_language_en', pt: 'preference_language_pt', zh: 'preference_language_zh', ja: 'preference_language_ja',
      es: 'preference_language_es', fr: 'preference_language_fr', de: 'preference_language_de', ru: 'preference_language_ru',
    }
    const themes: Readonly<Record<string, ProductFeature>> = {
      light: 'preference_theme_light', dark: 'preference_theme_dark', system: 'preference_theme_system',
    }
    const presets = new Map<string, ProductFeature>([
      ['cordis', 'preference_preset_cordis'], ['ptc', 'preference_preset_ptc'],
      ['minimal', 'preference_preset_minimal'], ['standard', 'preference_preset_standard'],
    ])
    const report = () => {
      const owner = model.state.getSnapshot().profile?.id
      const consent = captureProductConsent()
      if (!owner || !consent) return
      const emit = (dimension: string, feature: ProductFeature | undefined) => {
        if (feature === undefined) return
        const key = `${owner}:${consent.revision}:${feature}`
        if (last.get(dimension) === key) return
        last.set(dimension, key)
        observeFeature(feature, 'completed', consent)
      }
      const busy = busyForm.getSnapshot()
      if (busy.status === 'ready') {
        if (busy.value?.busyEnter === 'queue') emit('busy', 'preference_busy_queue')
        else if (busy.value?.busyEnter === 'steer') emit('busy', 'preference_busy_steer')
      }
      const appearance = appearanceForm.getSnapshot()
      if (appearance.status === 'ready' && typeof appearance.value?.minimalist === 'boolean') {
        emit('minimalist', appearance.value.minimalist ? 'preference_minimalist_on' : 'preference_minimalist_off')
      }
      const tools = toolsForm.getSnapshot()
      if (tools.status === 'ready' && typeof tools.value?.enabled === 'boolean') {
        emit('coding_tools', tools.value.enabled ? 'preference_coding_tools_on' : 'preference_coding_tools_off')
      }
      const preset = presetForm.getSnapshot()
      if (preset.status === 'ready' && typeof preset.value?.selectedDefault === 'string') {
        emit('preset', presets.get(preset.value.selectedDefault) ?? 'preference_preset_other')
      }
      const preference = preferences.getSnapshot()
      emit('theme', themes[preference.theme])
      const language = preference.locale.toLowerCase().replace(/-.*/u, '')
      emit('language', languages[language] ?? 'preference_language_other')
    }
    const unsubscribeBusy = busyForm.subscribe(report)
    const unsubscribeAppearance = appearanceForm.subscribe(report)
    const unsubscribeTools = toolsForm.subscribe(report)
    const unsubscribePreset = presetForm.subscribe(report)
    const unsubscribePreferences = preferences.subscribe(report)
    const unsubscribeStatus = analyticsStatus.subscribe(report)
    const unsubscribeModel = model.state.subscribe(report)
    report()
    return () => {
      unsubscribeBusy(); unsubscribeAppearance(); unsubscribeTools(); unsubscribePreset()
      unsubscribePreferences(); unsubscribeStatus(); unsubscribeModel()
    }
  }, 'Verboo: preference analytics')
  const pickDirectory = () => {
    const picker = globalThis as typeof globalThis & {
      __DSH_DIRECTORY_PICKER__?: { pick(): Promise<string | null> }
    }
    return picker.__DSH_DIRECTORY_PICKER__?.pick() ?? ctx.uiWorkspace.pickDirectory()
  }
  const addProject = async (): Promise<void> => {
    const consent = captureProductConsent()
    observeFeature('project_add', 'started', consent)
    let created = false
    try {
      const path = await pickDirectory()
      if (path === null) {
        observeFeature('project_add', 'cancelled', consent)
        return
      }
      const workspace = await ctx.workspaces.create({ path })
      created = true
      observeFeature('project_add', 'completed', consent)
      await ctx.uiWorkspace.openWorkspace(workspace.workspaceId)
    } catch (error) {
      if (!created) observeFeature('project_add', 'failed', consent)
      throw error
    }
  }
  const firstUse = createSnapshotStore({ visible: false, measurable: false })
  const firstUseSetting = ctx.configForms.get<Pick<Config, 'firstUseTourSeen'>>('ui-verboo')
  let firstUseDismissed = false
  let firstUseReplay = false
  let firstUseReported = false
  let firstUseStarted = false
  const reportedSteps = new Set<string>()
  const signedInForTour = () => {
    const account = model.state.getSnapshot()
    return account.view?.status === 'credential-stored' && account.profile !== null
  }
  const captureFirstUseConsent = () => firstUseReplay ? undefined : captureProductConsent()
  const updateFirstUse = () => {
    const list = ctx.sessions.list.getSnapshot()
    const settings = firstUseSetting.getSnapshot()
    const signedIn = signedInForTour()
    if (!signedIn) firstUseReplay = false
    const eligible = !firstUseDismissed && settings.status === 'ready' && !settings.value?.firstUseTourSeen
      && list.phase === 'ready' && list.ids.every(id => list.byId[id]?.blank)
    const visible = signedIn && (firstUseReplay || eligible)
    const measurable = captureFirstUseConsent() !== undefined
    const previous = firstUse.getSnapshot()
    if (previous.visible !== visible || previous.measurable !== measurable) firstUse.set({ visible, measurable })
  }
  const viewTour = () => {
    if (!signedInForTour() || firstUse.getSnapshot().visible) return
    firstUseReplay = true
    updateFirstUse()
  }
  if (globalThis.__VERBOO_DESKTOP__) {
    ctx.effect(() => {
      const unsubscribe = [
        model.state.subscribe(updateFirstUse), ctx.sessions.list.subscribe(updateFirstUse),
        analyticsStatus.subscribe(updateFirstUse), firstUseSetting.subscribe(updateFirstUse),
      ]
      window.addEventListener('verboo-view-tour', viewTour)
      updateFirstUse()
      return () => {
        window.removeEventListener('verboo-view-tour', viewTour)
        for (const stop of unsubscribe) stop()
      }
    }, 'Verboo: first desktop tour')
  }
  const observeFirstUse = () => {
    const consent = captureFirstUseConsent()
    if (firstUseReported || !firstUse.getSnapshot().visible || !consent) return
    firstUseReported = true
    observeFeature('desktop_first_use_guide', 'started', consent)
  }
  const firstUseFace: FirstUseInjected = {
    hooks: { firstUse },
    observeFirstUse,
    startFirstUse: () => {
      if (firstUseReplay || firstUseStarted || !firstUse.getSnapshot().visible) return
      firstUseStarted = true
      observeFirstUse()
      observeFeature('desktop_first_use_task', 'started', captureFirstUseConsent())
    },
    observeFirstUseStep: (step, outcome) => {
      const consent = captureFirstUseConsent()
      const key = step + ':' + outcome
      if (!consent || !firstUseStarted || reportedSteps.has(key)) return
      reportedSteps.add(key)
      observeFeature(step, outcome, consent)
    },
    backFirstUse: () => {
      if (firstUseStarted) observeFeature('desktop_first_use_step_back', 'started', captureFirstUseConsent())
    },
    finishFirstUse: (completed) => {
      if (!firstUse.getSnapshot().visible) return
      if (firstUseReplay) {
        firstUseReplay = false
        firstUseDismissed = true
        updateFirstUse()
        return
      }
      observeFirstUse()
      observeFeature(firstUseStarted ? 'desktop_first_use_task' : 'desktop_first_use_guide',
        completed ? 'completed' : 'cancelled', captureFirstUseConsent())
      firstUseDismissed = true
      updateFirstUse()
      void firstUseSetting.set('firstUseTourSeen', true).catch(() => {})
    },
  }
  const externalDialogOpen = createSnapshotStore({ open: false })
  const reloadExternalStatus = async (): Promise<void> => {
    externalStatus.set(await openAiStatus())
  }
  const face = (): ProductInjected => ({
    hooks: { product: model.state, preferences, navigation: navigationEntries, externalStatus, claudeStatus },
    refreshStamina: () => { stamina.refresh() },
    refreshServerUsage: () => { serverUsage.refresh() },
    beginOpenAiSignIn: openAiSignIn,
    completeOpenAiSignIn,
    openAiStatus,
    signOutOpenAi,
    refreshSubscriptionUsage: () => { subscriptionUsage.refresh() },
    openOpenAiDialog: () => {
      externalDialogOpen.set({ open: true })
      void reloadExternalStatus()
    },
    closeOpenAiDialog: () => { externalDialogOpen.set({ open: false }) },
    openClaudeDialog: () => {
      claudeDialogOpen.set({ open: true })
      void reloadClaudeStatus()
    },
    start: () => {
      try {
        navigation.reserve()
        void model.start().then(() => {
          if (model.state.getSnapshot().actionFailed) navigation.release()
        })
      } catch (error) {
        if (error instanceof ExternalNavigationError)
          model.reportNavigationFailure(true)
        else model.reportActionFailure()
      }
    },
    reopen: () => {
      void model.reopen()
    },
    cancel: () => {
      void model.cancel()
    },
    retryAccount: () => {
      void (async () => {
        if (model.state.getSnapshot().view === null) {
          const r = await ctx.remote.account.getState()
          if (!r.ok) {
            model.failAccount()
            return
          }
          model.adopt(r.value)
        } else await model.refreshProfile()
      })().catch(() =>{  model.failAccount() })
    },
    getProfileSettings: async () => {
      const r = await ctx.remote.verboo.getProfileSettings()
      return r.ok ? r.value : { ok: false, code: 'request_failed' }
    },
    updateProfileSettings: async (input) => {
      const r = await ctx.remote.verboo.updateProfileSettings(input)
      if (r.ok && r.value.ok) void model.refreshProfile()
      return r.ok ? r.value : { ok: false, code: 'request_failed' }
    },
    updateAccountPassword: async (input) => {
      const r = await ctx.remote.verboo.updateAccountPassword(input)
      return r.ok ? r.value : { ok: false, code: 'failed' }
    },
    signOutAll: async (owner) => {
      const r = await ctx.remote.verboo.signOutAll(owner)
      if (!r.ok || !r.value.ok) return false
      return model.state.getSnapshot().profile?.id === owner ? model.signOut() : true
    },
    signOut: () => model.signOut(),
    startSession: () =>{  ctx.uiWorkspace.startSession() },
    openSession: (id) =>{  ctx.uiWorkspace.openSession(id) },
    openWorkspace: (id) => {
      void ctx.uiWorkspace.openWorkspace(id)
    },
    addProject: () => addProject(),
    renameProject: async (id, title) => {
      await ctx.workspaces.rename(id, title)
    },
    removeProject: async (id) => {
      await ctx.workspaces.delete(id)
    },
    sessionMenu: (id, title, point) =>{
      ctx.contextMenus.open(
        { kind: 'session', value: { sessionId: id, displayTitle: title } },
        point,
      ) },
    selectPanel: (id) => {
      model.dismiss()
      ctx.layout.selectPanel(id)
    },
    toggleSidebar: () =>{  ctx.layout.toggleSidebar() },
    loadPlans: () => {
      void model.loadPlans()
    },
    loadConnections: () => {
      void model.loadConnections()
    },
    connect: async (slug, label) => {
      try {
        if (model.state.getSnapshot().busy !== null) return false
        navigation.reserve()
        return await model.connect(slug, label)
      } catch (error) {
        if (error instanceof ExternalNavigationError)
          model.reportNavigationFailure(true)
        else model.reportActionFailure()
        return false
      } finally {
        navigation.release()
      }
    },
    disconnect: id => model.disconnect(id),
    reopenConnection: (id) => {
      void model.reopenConnection(id)
    },
    loadMcpServers: () => {
      void model.loadMcpServers()
    },
    serverMcp: async (signal) => {
      const read = await ctx.remote.verboo.serverMcp(signal)
      return read.ok ? read.value : []
    },
    saveMcpServer: input => model.saveMcpServer(input),
    deleteMcpServer: name => model.deleteMcpServer(name),
    setMcpEnabled: (name, enabled) => model.setMcpEnabled(name, enabled),
    probeMcpServer: input => model.probeMcpServer(input),
    signInMcpServer: name => model.signInMcpServer(name),
    setMcpToken: (name, token) => model.setMcpToken(name, token),
    signOutMcpServer: name => model.signOutMcpServer(name),
    clearMcpProbe: () =>{  model.clearMcpProbe() },
    billing: (id, purchase) => {
      try {
        if (model.state.getSnapshot().busy !== null) return
        navigation.reserve()
        void model.billing(id, purchase).finally(() =>{  navigation.release() })
      } catch (error) {
        if (error instanceof ExternalNavigationError)
          model.reportNavigationFailure(true)
        else model.reportActionFailure()
      }
    },
    dismiss: () =>{  model.dismiss() },
    setTheme: (theme) =>{  ctx.theme.setTheme(theme) },
    setFontSize: (role, size) => { ctx.theme.setFontSize(role, size) },
    setConversationWidth: width => widthForm.set('conversationWidth', width),
    openShortcuts: () => { ctx.emit('shortcuts/open-reference') },
    setLocale: (locale) =>{  ctx.locale.setLocale(locale) },
    retryModel: () => {
      void model.initializeModel()
    },
    ...(globalThis.__VERBOO_DESKTOP__ === undefined ? {} : { viewTour }),
    help: () => {
      void open('https://code.verboo.ai/pt/docs').catch(() =>{
        model.reportActionFailure() },
      )
    },
  })
  const billingFace = (): ProductInjected & BillingInjected => {
    const product = face()
    return { ...product, hooks: { ...product.hooks, billingPanel: billing.state },
      selectBillingInterval: (interval) => { billing.selectInterval(interval) },
      choosePurchase: (plan) => { void billing.choose(plan) },
      manageSubscription: (subscription) => { billing.manage(subscription); void billing.refresh() },
      confirmPurchase: () => { inBrowser(() => billing.confirm()) },
      retryPurchase: (id) => { inBrowser(() => billing.retryPurchase(id)) },
      abandonPurchase: (id) => { void billing.abandonPurchase(id) },
      openBillingTerms: () => { inBrowser(() => billing.openTerms()) },
      reopenPurchase: (id) => { inBrowser(() => billing.reopen(id)) },
      closePurchase: () => { void billing.closePurchase() },
      refreshBilling: () => { void billing.refresh(true) },
      previewPlanChange: (id, plan, removeTier) => { void billing.preview(id, plan, removeTier) },
      confirmPlanChange: () => {
        if (desktopPayments) inBrowser(() => billing.confirmChange(true))
        else void billing.confirmChange()
      },
      reviewSubscriptionAction: (action) => { billing.reviewLifecycle(action) },
      updateSubscription: (id) => { void billing.update(id) },
      loadBillingInvoices: (id) => { void billing.loadInvoices(id) },
      updateBillingCard: (id, labels) => {
        if (labels && desktopPayments?.openCardSetup) void billing.updateCard(id, labels)
        else inBrowser(() => billing.updateCard(id))
      },
      openBillingPortal: (id) => { inBrowser(() => billing.portal(id)) },
      openBillingLink: (url) => { inBrowser(() => billing.open(url)) },
    }
  }
  const noStaminaModel = createSnapshotStore<StaminaModelState>({ current: null })
  let trialCtaObservation: { id: string; owner: NonNullable<ReturnType<typeof captureOwnedConsent>> } | undefined
  const trialFace = (): ProductInjected & TrialInjected => {
    const product = face()
    return { ...product, hooks: { ...product.hooks, trial: trial.state },
      selectTrialGroup: (group, slug) => { trial.selectGroup(group, slug) },
      showTrial: (plans) => { trial.show(plans) }, closeTrial: () => { trial.close() },
      trackTrialModalShown: (hasPlansCta) => {
        if (!globalThis.__VERBOO_DESKTOP__) return
        const reason = trial.markModalShown()
        if (reason !== undefined) observeFeature(`desktop_trial_modal_${reason}`, 'completed', captureProductConsent())
        if (!hasPlansCta) return
        const id = trial.markModalCtaShown()
        if (id === undefined) return
        const owner = captureOwnedConsent()
        trialCtaObservation = owner === undefined ? undefined : { id, owner }
        observeFeature('desktop_trial_modal_cta_impression', 'completed', owner?.consent, undefined, id)
      },
      trackTrialModalPlansClicked: () => {
        if (!globalThis.__VERBOO_DESKTOP__) return
        const id = trial.markModalCtaClicked()
        const observation = trialCtaObservation
        if (id === undefined || observation?.id !== id || !observation.owner.current()) return
        observeFeature('desktop_trial_modal_cta_clicked', 'completed', observation.owner.consent, undefined, id)
      },
      quoteTrial: (id) => { void trial.quote(id) },
      confirmTrial: (method) => {
        try {
          navigation.reserve()
          void trial.confirm(method).finally(() => { navigation.release() })
        } catch { model.reportNavigationFailure(true) }
      },
      refreshTrial: () => { void trial.refresh() },
      reopenTrial: () => {
        try {
          navigation.reserve()
          void trial.reopen().finally(() => { navigation.release() })
        } catch { model.reportNavigationFailure(true) }
      },
    }
  }
  const beginTrialComposerCta = () => {
    const balance = trial.state.getSnapshot().freeTokenBalance
    const owner = captureOwnedConsent()
    if (balance === undefined || owner === undefined) return
    const id = randomUUID()
    observeFeature('desktop_trial_composer_cta_impression', 'completed', owner.consent, undefined, id)
    let clicked = false
    return () => {
      const current = trial.state.getSnapshot().freeTokenBalance
      if (clicked || !owner.current() || current?.groupId !== balance.groupId || current.subscriptionId !== balance.subscriptionId) return
      clicked = true
      observeFeature('desktop_trial_composer_cta_clicked', 'completed', owner.consent, undefined, id)
    }
  }
  const trialDockFace = (sessionId?: SessionId) => {
    const product = trialFace()
    const staminaModel = sessionId === undefined ? noStaminaModel : ctx.modelDirectories.directoryFor(sessionId).store
    return {
      ...product, hooks: { ...product.hooks, staminaModel }, beginTrialComposerCta,
      ...(sessionId === undefined ? {} : { trialSessionId: sessionId }),
    }
  }
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      { name: 'shell.overlay', id: 'verboo.trial', order: 105, locale: 'verboo', inject: trialFace },
      TrialModal,
    ),
  )
  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register(
      { name: 'conversation.composer.dock', id: 'verboo.trial-notice', order: -20, locale: 'verboo', inject: trialDockFace },
      TrialDock,
    ),
  )
  ctx.slots.inject('conversation.input.left', () =>
    ctx.slots.register(
      { name: 'conversation.input.left', id: 'verboo.trial-gauge', locale: 'verboo', inject: trialDockFace },
      TrialGauge,
    ),
  )
  const nativeComputer = globalThis.__VERBOO_DESKTOP__?.computerUse
  if (nativeComputer) {
    const computer = installComputerUse(ctx, panes, nativeComputer)
    ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
      name: 'conversation.input.left', id: 'verboo.computer-use', order: 10, locale: 'verboo',
      inject: () => ({ hooks: { computerUse: computer.state }, computer }),
    }, ComputerUseControl))
  }
  const staminaFace = (sessionId?: SessionId) => {
    const product = face()
    const staminaModel = sessionId === undefined ? noStaminaModel : ctx.modelDirectories.directoryFor(sessionId).store
    return { ...product, hooks: { ...product.hooks, staminaModel } }
  }
  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register({
      name: 'conversation.composer.dock', id: 'verboo.credits-notice', order: -10, locale: 'verboo',
      inject: (sessionId?: SessionId) => {
        const product = staminaFace(sessionId)
        const paid = creditsFace()
        return { ...product, ...paid, hooks: { ...product.hooks, ...paid.hooks } }
      },
    }, CreditsDock),
  )
  const upgradeSettings = ctx.configForms.get<Pick<Config, 'staminaUpgradeHistory'>>('ui-verboo')
  const upgradePresentation = createSnapshotStore<StaminaUpgradePresentation | null>(null)
  const upgradeWrites = new Set<string>()
  let upgradeObservation: { id: string; owner: NonNullable<ReturnType<typeof captureOwnedConsent>> } | undefined
  const dismissStaminaUpgrade = (id: string) => {
    if (upgradePresentation.getSnapshot()?.id !== id) return
    upgradePresentation.set(null)
    upgradeObservation = undefined
  }
  const focusedUpgradeAccount = (sessionId: SessionId, address: string) => {
    const account = model.state.getSnapshot()
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null || staminaAddress(account) !== address ||
      focusedBinding(panes.getSnapshot(), ctx.sessions).session !== sessionId) return
    return account.profile?.id ?? undefined
  }
  if (desktop) ctx.effect(() => {
    const clearOnNavigation = () => {
      const shown = upgradePresentation.getSnapshot()
      if (shown !== null && (ctx.layout.panelInfo.getSnapshot().activePanelId !== null ||
        focusedBinding(panes.getSnapshot(), ctx.sessions).session !== shown.sessionId)) dismissStaminaUpgrade(shown.id)
    }
    const unsubscribeLayout = ctx.layout.panelInfo.subscribe(clearOnNavigation)
    const unsubscribePanes = panes.subscribe(clearOnNavigation)
    return () => { unsubscribeLayout(); unsubscribePanes() }
  }, 'Verboo: retire Stamina upgrade on navigation')
  const saveStaminaUpgradeReading = async (
    sessionId: SessionId, address: string, key: string, groupId: string, remainingPercent: number,
  ) => {
    const accountId = focusedUpgradeAccount(sessionId, address)
    if (accountId === undefined || upgradeWrites.has(accountId) || document.visibilityState !== 'visible') return
    const snapshot = upgradeSettings.getSnapshot()
    if (!snapshot.writable || snapshot.status !== 'ready' || snapshot.revision === undefined || snapshot.value === undefined) return
    const history = snapshot.value.staminaUpgradeHistory
    const previous = Object.hasOwn(history, accountId) ? history[accountId] : undefined
    const next = advanceStaminaUpgradeHistory(previous, groupId, remainingPercent, Date.now())
    if (next === undefined) return
    upgradeWrites.add(accountId)
    try {
      const saved = await upgradeSettings.mutate([
        { op: 'set', path: ['staminaUpgradeHistory', accountId], value: { ...next.history } },
      ], snapshot.revision)
      if (saved && next.show && focusedUpgradeAccount(sessionId, address) === accountId) {
        upgradePresentation.set({ id: randomUUID(), sessionId, key })
      }
    } catch { /* An optional suggestion waits for durable frequency control. */ }
    finally { upgradeWrites.delete(accountId) }
  }
  const observeStaminaUpgrade = (id: string) => {
    if (upgradePresentation.getSnapshot()?.id !== id || upgradeObservation?.id === id) return
    const owner = captureOwnedConsent()
    if (owner === undefined) return
    upgradeObservation = { id, owner }
    observeFeature('desktop_stamina_upgrade_impression', 'completed', owner.consent, undefined, id)
  }
  const staminaUpgradeFace = (sessionId: SessionId): ReturnType<typeof staminaFace> & StaminaUpgradeInjected => {
    const product = staminaFace(sessionId)
    return {
      ...product,
      hooks: { ...product.hooks, staminaPanes: panes, upgradeSettings, upgradePresentation },
      staminaSession: sessionId,
      saveStaminaUpgradeReading: (address, key, groupId, percentage) => {
        void saveStaminaUpgradeReading(sessionId, address, key, groupId, percentage)
      },
      observeStaminaUpgrade,
      dismissStaminaUpgrade,
      openStaminaUpgrade: (address, key, id, requested) => {
        const account = model.state.getSnapshot()
        const presentation = upgradePresentation.getSnapshot()
        if (presentation?.id !== id || presentation.key !== key || focusedUpgradeAccount(sessionId, address) === undefined ||
          account.plans === null || account.plansFailed || billing.state.getSnapshot().busy) return
        const selected = ctx.modelDirectories.directoryFor(sessionId).store.getSnapshot().current
        const { group } = selectStaminaForModel(account.plans, selected, undefined)
        if (group?.id !== requested.subscription.planId) return
        const offer = selectStaminaUpgrade(account.plans, requested.subscription.planId)
        if (offer?.subscription.id !== requested.subscription.id || offer.plan.id !== requested.plan.id) return
        observeStaminaUpgrade(id)
        const observation = upgradeObservation
        if (observation?.id === id && observation.owner.current()) {
          observeFeature('desktop_stamina_upgrade_clicked', 'completed', observation.owner.consent, undefined, id)
        }
        dismissStaminaUpgrade(id)
        billing.manage(offer.subscription)
        ctx.layout.selectPanel('verboo.plan' as MainPanelId)
        void billing.preview(offer.subscription.id as BillingSubscriptionId, offer.plan)
      },
    }
  }
  const trialPromptFace = (sessionId: SessionId) => ({
    ...trialDockFace(sessionId),
    setTrialPromptBlock: (owner: symbol, reason?: string) => {
      ctx.conversation.blocks.set(sessionId, reason === undefined ? undefined : { reason, sendOnly: true }, owner)
    },
  })
  ctx.slots.inject('conversation.input.notice', () => desktop
    ? ctx.slots.register({
      name: 'conversation.input.notice', locale: 'verboo',
      inject: (sessionId: SessionId) => {
        const prompt = trialPromptFace(sessionId)
        const upgrade = staminaUpgradeFace(sessionId)
        return { ...prompt, ...upgrade, hooks: { ...prompt.hooks, ...upgrade.hooks } }
      },
    }, DesktopComposerNotice)
    : ctx.slots.register({ name: 'conversation.input.notice', locale: 'verboo', inject: trialPromptFace }, TrialPromptNotice))
  // The pill reads the external subscription's own record; a Verboo route
  // leaves it absent, so the dock never shows a borrowed number.
  const subscriptionUsageFace = (sessionId?: SessionId) => {
    const product = staminaFace(sessionId)
    return {
      ...product,
      hooks: { ...product.hooks, subscriptionUsageAddress: model.state },
    }
  }
  ctx.remoteAccess.whenAccess('account/watch', function* () {
    const stream = ctx.remote.$stream<AccountView>({
      name: 'verboo-account',
      open: signal => ctx.remote.account.watch(signal),
      ended: () => new Error('account_stream_ended'),
    })
    const reader = { ended: false }
    yield () => {
      reader.ended = true
      model.reset()
      return stream.dispose()
    }
    void (async () => {
      for await (const frame of stream) {
        if (reader.ended) return
        const was = model.state.getSnapshot().view
        model.adopt(frame.value)
        frame.accept()
        // A stored external session predates this window; its usage reading needs the connection facts.
        if (frame.value.status === 'credential-stored' && was?.status !== 'credential-stored') {
          void reloadExternalStatus()
          void reloadClaudeStatus()
        }
        if (
          frame.value.attempt &&
          ['cancelled', 'expired', 'failed', 'succeeded'].includes(
            frame.value.attempt.phase,
          )
        )
          navigation.release()
        if (
          frame.value.status === 'credential-stored' &&
          frame.value.attempt?.phase === 'succeeded' &&
          was?.attempt?.phase !== 'succeeded'
        )
          void model.initializeModel()
      }
    })().catch(() => {
      if (!reader.ended) model.failAccount()
    })
  })
  const projectDisclosure = ctx.configForms.get<Pick<Config, 'collapsedProjectFolders'>>('ui-verboo')
  const cloudTip = createSnapshotStore(false)
  const cloudTipSetting = ctx.configForms.get<Pick<Config, 'cloudTipDismissed'>>('ui-verboo')
  let cloudTipClosed = false
  const updateCloudTip = () => {
    const settings = cloudTipSetting.getSnapshot()
    cloudTip.set(!cloudTipClosed && settings.status === 'ready' && !settings.value?.cloudTipDismissed && cloud.unused.getSnapshot())
  }
  ctx.effect(() => {
    const list = () => { cloud.list(ctx.workspaces.list.getSnapshot().items.map(item => item.path)) }
    const stops = [
      ctx.workspaces.list.subscribe(list), cloud.unused.subscribe(updateCloudTip), cloudTipSetting.subscribe(updateCloudTip),
    ]
    list()
    updateCloudTip()
    return () => { for (const stop of stops) stop() }
  }, 'Verboo: tip about working in the cloud')
  ctx.slots.inject('sidebar', () =>
    ctx.slots.register(
      { name: 'sidebar', locale: 'verboo',
        // The product footer seat: rows such as the desktop update indicator
        // sit above the plan shortcut.
        children: {
          'sidebar.footer.row': { kind: 'single', scope: 'root' },
        },
        inject: () => {
          const product = face()
          const paid = creditsFace()
          return {
            ...product,
            ...paid,
            ...pins,
            keyedHooks: { projectCloud: cloud.of }, toggleCloud: cloud.toggle, openCloud: cloud.details,
            dismissCloudTip: () => {
              // The tip stays closed in this window even when the choice cannot be saved.
              cloudTipClosed = true
              updateCloudTip()
              void cloudTipSetting.set('cloudTipDismissed', true).catch(() => {})
            },
            seenInCloud,
            openSupport: () => { void open('https://verboo.ai/help').catch(() => { model.reportActionFailure() }) },
            usageSpeed: (signal: AbortSignal) => ctx.remote.verboo.watchUsageSpeed(signal),
            setProjectExpanded: (workspaceId: WorkspaceId, expanded: boolean) => {
              const path = ['collapsedProjectFolders', workspaceId]
              return projectDisclosure.mutate(expanded ? [{ op: 'unset', path }] : [{ op: 'set', path, value: true }])
            },
            setNavigationSearch: (open: boolean) => { navigationSearch.set(open) },
            installDesktopUpdate: (confirmed: boolean) => desktopUpdate.install(confirmed),
            pauseDesktopUpdate: (paused: boolean) => desktopUpdate.setPaused(paused),
            cancelDesktopUpdate: () => desktopUpdate.cancel(),
            retryDesktopUpdate: () => desktopUpdate.retry(),
            hooks: {
              ...product.hooks, ...paid.hooks, ...pins.hooks,
              desktopUpdate: desktopUpdate.state, navigationSearch, projectDisclosure, cloudTip, cloudAbsence: cloud.absence,
              staminaModel: focusedStaminaModel, executionConnection: (ctx.get('connection') as ConnectionHandle).state },
          }
        } },
      Sidebar,
    ),
  )
  ctx.effect(
    () =>
      ctx.slots.registerFactory(
        {
          name: 'sidebar.panel.icon',
          scope: 'root',
          children: { 'sidebar.panellist': { kind: 'list', scope: 'root' } },
        },
        PanelIcon,
      ),
    'Verboo: panel icon extension',
  )
  ctx.slots.inject('shell.leading', () =>
    ctx.slots.register(
      { name: 'shell.leading', locale: 'verboo', inject: face },
      Leading,
    ),
  )
  const cloudFace: CloudDialogInjected = {
    hooks: { cloud: cloud.state, preferences }, dismissCloud: cloud.dismiss, decideCloud: cloud.decide, abandonCloud: cloud.abandon,
    resolveCloudConflict: cloud.resolve, restoreCloudFiles: cloud.restore, allowCloudSecrets: cloud.allowSecrets,
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    { name: 'shell.overlay', id: 'verboo.cloud', locale: 'verboo', inject: () => cloudFace }, CloudDialog))
  ctx.effect(() => {
    const own = () => {
      const { view, servers } = model.state.getSnapshot()
      const left = view?.status === 'signed-out'
      if (left) cloud.leave()
      cloud.own(left || servers?.enabled === false ? [] : servers?.servers ?? null)
    }
    own()
    return model.state.subscribe(own)
  }, 'Verboo: servers for the cloud mode')
  ctx.slots.inject('shell.overlay', function* () {
    yield ctx.slots.register(
      {
        name: 'shell.overlay', id: 'verboo.openai-signin', order: 130, locale: 'verboo',
        inject: () => {
          const product = face()
          return {
            ...product,
            hooks: { ...product.hooks, externalDialogOpen, cloud: cloud.state },
            openAiSignIn: {
              begin: product.beginOpenAiSignIn.bind(product),
              complete: product.completeOpenAiSignIn.bind(product),
              signOut: product.signOutOpenAi.bind(product),
              close: product.closeOpenAiDialog.bind(product),
            },
          }
        },
      },
      OpenAiSignInDialog,
    )
    yield ctx.slots.register(
      {
        name: 'shell.overlay', id: 'verboo.claude-connection', order: 131, locale: 'verboo',
        inject: () => ({ hooks: { claudeStatus, claudeDialogOpen, cloud: cloud.state }, claudeConnection }),
      },
      ClaudeConnectionOverlay,
    )
    yield ctx.slots.register({ name: 'shell.overlay', id: 'verboo.quit-hold', order: 120, locale: 'verboo' }, DesktopQuitHold)
    yield ctx.slots.register({ name: 'shell.overlay', id: 'verboo.window-zoom', order: 121, locale: 'verboo' }, WindowZoom)
    yield ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'verboo.onboarding',
        order: 100,
        locale: 'verboo',
        inject: face,
      },
      Onboarding,
    )
    yield ctx.slots.register(
      { name: 'shell.overlay', id: 'verboo.first-use', order: 101, locale: 'verboo', inject: () => firstUseFace },
      FirstUseTour,
    )
    yield ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'verboo.feedback',
        order: 110,
        locale: 'verboo',
        inject: face,
      },
      Feedback,
    )
  })
  ctx.slots.inject('conversation.hero.intro', () =>
    ctx.slots.register(
      { name: 'conversation.hero.intro', locale: 'verboo' },
      Hero,
    ),
  )
  if (globalThis.__VERBOO_DESKTOP__) {
    ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots.register({ name: 'conversation.chat.node', key: 'model-retry', priority: -100 }, OmittedDiagnostic),
    )
  }
  ctx.slots.inject('conversation.chat.running.indicator', () =>
    ctx.slots.register(
      { name: 'conversation.chat.running.indicator' },
      RunningIndicator,
    ),
  )
  ctx.slots.inject('conversation.chat.assistant.mark', () =>
    ctx.slots.register({ name: 'conversation.chat.assistant.mark' }, AssistantMark),
  )
  ctx.slots.inject('tool.call.toolview', function* () {
    const rows = {
      ...Object.fromEntries(billingToolNames.map(name => [name, BillingToolRow])),
      vps: ServerToolRow,
      vault_ask_user: VaultRequestRow,
      [computerToolName]: ComputerToolRow,
    }
    for (const [key, row] of Object.entries(rows)) yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: 'verboo' }, row)
  })
  const connectionSuggestions = new Map<SessionBinding, ReturnType<typeof observeConnectionSuggestions>>()
  const noConnectionSuggestion = createSnapshotStore<undefined>(undefined)
  if (desktop) ctx.effect(() => {
    // Subscribe before the first turn ends and its transcript footer mounts.
    const followPanes = () => {
      for (const { binding } of panes.getSnapshot().references.values()) {
        if (connectionSuggestions.has(binding)) continue
        const observation = observeConnectionSuggestions(binding.eventSource, model.state, () => {
          const owner = captureOwnedConsent()
          if (owner === undefined) return
          return (toolkit) => {
            if (owner.current()) observeIntegration('connection_suggestion_shown', toolkit, owner.consent)
          }
        })
        connectionSuggestions.set(binding, observation)
        binding.ctx.effect(() => () => {
          observation.dispose()
          connectionSuggestions.delete(binding)
        }, 'Verboo: live connection suggestions')
      }
    }
    const stop = panes.subscribe(followPanes)
    followPanes()
    return () => {
      stop()
      for (const observation of connectionSuggestions.values()) observation.dispose()
      connectionSuggestions.clear()
    }
  }, 'Verboo: follow connection suggestions in Desktop panes')
  if (desktop) ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail',
    id: 'verboo.connection-suggestion',
    locale: 'verboo',
    inject: (sessionId: SessionId): ConnectionSuggestionInjected => {
      const binding = ctx.sessions.binding(sessionId)
      const observation = binding === undefined ? undefined : connectionSuggestions.get(binding)
      return {
        hooks: { connectionSuggestion: observation?.suggestion ?? noConnectionSuggestion, connectionCatalog: model.state },
        loadConnectionCatalog: () => {
          if (model.state.getSnapshot().connections === null) void model.loadConnections()
        },
        showConnectionSuggestion: (suggestion) => { observation?.shown(suggestion) },
        openSuggestedConnection: (suggestedToolkit) => { showConnections({ tab: 'accounts', suggestedToolkit }) },
      }
    },
  }, ConnectionSuggestion))
  ctx.slots.inject('conversation.input.context', () =>
    ctx.slots.register({ name: 'conversation.input.context' }, OmittedDiagnostic),
  )
  ctx.slots.inject('conversation.composer.dock', function* () {
    for (const id of ['activity', 'usage']) {
      yield ctx.slots.register({ name: 'conversation.composer.dock', id, priority: -100 }, OmittedDiagnostic)
    }
  })
  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register(
      { name: 'conversation.composer.dock', id: 'verboo.execution', order: -10, locale: 'verboo', inject: () => ({ hooks: { executionConnection: (ctx.get('connection') as ConnectionHandle).state } }) },
      ExecutionStatus,
    ),
  )
  ctx.slots.inject('conversation.input.primary.background', () =>
    ctx.slots.register(
      { name: 'conversation.input.primary.background', locale: 'verboo', inject: staminaFace },
      StaminaButtonFill,
    ),
  )
  // The external subscription's reading stays absent until it has something to
  // say, so the dock keeps its resting height on a healthy window.
  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register(
      {
        name: 'conversation.composer.dock', id: 'verboo.subscription-usage', order: 10, locale: 'verboo',
        inject: subscriptionUsageFace,
      },
      SubscriptionUsage,
    ),
  )
  const pluginsFace: PluginsInjected = {
    hooks: { connectionsNavigation, pluginWorkspaces: ctx.workspaces.list },
    showConnections,
    pickPluginFolder: pickDirectory,
    readPluginCatalog: async () => {
      const r = await ctx.remote.verboo.pluginCatalog()
      if (!r.ok) throw r.error
      return r.value
    },
    listPlugins: async () => {
      const r = await ctx.remote.verboo.listPlugins()
      return r.ok ? r.value : { ok: false, code: 'storage-error' }
    },
    inspectPlugin: async (source, signal) => {
      const r = await ctx.remote.verboo.inspectPlugin(source, signal)
      return r.ok ? r.value : { ok: false, code: 'source-unavailable' }
    },
    installPlugin: async (token, scope) => {
      const r = await ctx.remote.verboo.installPlugin(token, scope)
      return r.ok ? r.value : { ok: false, code: 'storage-error' }
    },
    removePlugin: async (id) => {
      const r = await ctx.remote.verboo.removePlugin(id)
      return r.ok ? r.value : { ok: false, code: 'storage-error' }
    },
  }
  const t = ctx.locale.bind('verboo')
  ctx.effect(() => ctx.commandUi.register({
    name: 'plugin',
    label: () => t('plugins'),
    description: () => t('pluginsCommandDescription'),
    available: () => true,
    ui: {
      kind: 'action',
      acceptsArguments: args => pluginImportDraft(args) !== undefined,
      run: ({ sessionId }, args) => {
        const projectId = ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(sessionId))?.workspaceId
        const importDraft = args === undefined ? undefined : pluginImportDraft(args)
        showConnections({
          tab: 'plugins',
          ...(projectId === undefined ? {} : { projectId }),
          ...(importDraft === undefined ? {} : { importDraft }),
        })
      },
    },
  }), 'Verboo: /plugin')
  ctx.slots.inject('main', function* () {
    const analyticsFace = (): ProductInjected & AnalyticsActions & Pick<TrialInjected, 'hooks'> => {
      const base = face()
      return {
        ...base,
        hooks: { ...base.hooks, trial: trial.state },
        subscriptions: async (signal) => {
          const result = await ctx.remote.verboo.getUsageSubscriptions(signal)
          return result.ok ? result.value : { ok: false, code: 'request_failed' }
        },
        summary: async (period, group, signal) => {
          const result = await ctx.remote.verboo.getUsageSummary(period, group, signal)
          return result.ok ? result.value : { ok: false, code: 'request_failed' }
        },
        activity: async (signal) => {
          const result = await ctx.remote.verboo.getUsageActivity(signal)
          return result.ok ? result.value : { ok: false, code: 'request_failed' }
        },
        speed: signal => ctx.remote.verboo.watchUsageSpeed(signal),
      }
    }
    yield ctx.slots.register(
      { name: 'main', key: 'verboo.analytics', locale: 'verboo', inject: analyticsFace },
      AnalyticsPage,
    )
    const serversFace = (): ProductInjected & ServersActions & VaultActions & ServerPinsInjected => ({
      ...face(),
      ...pins,
      ...vaultActions(ctx, cloud),
      hooks: { ...face().hooks, ...pins.hooks },
      loadServers: () => { void model.loadServers() },
      controlServer: async (server, action) => {
        const sent = await ctx.remote.verboo.controlServer(server.id, action, action === 'reinstall' ? server.name : null)
        await model.loadServers()
        return sent.ok && sent.value.ok
      },
      renameServer: async (server, name) => {
        const stored = await ctx.remote.verboo.renameServer(server.id, name)
        await model.loadServers()
        return stored.ok && stored.value.ok
      },
      setServerNotices: async (server, on) => {
        const stored = await ctx.remote.verboo.setServerNotices(server.id, on)
        await model.loadServers()
        return stored.ok && stored.value.ok
      },
      openServersSite: () => {
        navigation.reserve()
        void (async () => {
          const url = await ctx.remote.verboo.serversURL()
          if (!url.ok) throw new Error('servers_url_unavailable')
          await open(url.value)
        })().catch(() => { model.reportActionFailure() }).finally(() => { navigation.release() })
      },
    })
    yield ctx.slots.register(
      { name: 'main', key: 'verboo.servers', locale: 'verboo', inject: serversFace },
      ServersPage,
    )
    yield ctx.slots.register(
      {
        name: 'main',
        key: 'verboo.connections',
        locale: 'verboo',
        inject: () => {
          const base = face()
          return { ...base, ...pluginsFace, hooks: { ...base.hooks, ...pluginsFace.hooks } }
        },
      },
      ConnectionsPanel,
    )
    yield ctx.slots.register(
      { name: 'main', key: 'verboo.plan', locale: 'verboo',
        inject: () => {
          const base = billingFace()
          const paid = creditsFace()
          return { ...base, ...paid, hooks: { ...base.hooks, ...paid.hooks, trial: trial.state },
            refreshUsageWindows: () => { allowance.refresh() } }
        } },
      PlanPage,
    )
    yield ctx.slots.register(
      {
        name: 'main',
        key: 'verboo.preferences',
        locale: 'verboo',
        inject: face,
      },
      PreferencesPage,
    )
  })
  ctx.effect(
    () =>
      ctx.shortcuts.register({
        id: 'verboo.preferences' as ShortcutCommandId,
        label: () => ctx.locale.bind('verboo')('preferences'),
        aliases: ['preferences', 'settings'],
        defaults: {
          'desktop:macos': { code: 'Comma', modifiers: ['primary'] },
          'desktop:windows': { code: 'Comma', modifiers: ['primary'] },
          'desktop:linux': { code: 'Comma', modifiers: ['primary'] },
          'web:macos': { code: 'Comma', modifiers: ['primary', 'alt'] },
        },
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: ({ modal }) =>
          modal !== null
            ? { status: 'blocked', reason: 'modal' }
            : {
              status: 'handled',
              run: () =>{
                ctx.layout.selectPanel('verboo.preferences' as MainPanelId) },
            },
      }),
    'Verboo: preferences shortcut',
  )
  // One read in flight per resource; background/hidden/offline windows do not poll.
  ctx.effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      const state = model.state.getSnapshot()
      if (
        document.visibilityState === 'visible' &&
        navigator.onLine &&
        state.profile &&
        model.shouldPoll(Date.now())
      ) {
        if (
          state.handoff === 'connection' ||
          state.connections?.accounts.some(a => a.status === 'pending')
        )
          void model.loadConnections()
        if (state.handoff === 'billing') void model.loadPlans()
        if (
          state.mcpServers?.some(
            server =>
              server.status.state === 'connecting' ||
              server.status.state === 'reconnecting',
          ) === true
        )
          void model.loadMcpServers()
      }
      timer = setTimeout(tick, config.refreshIntervalMs)
    }
    const resume = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        const state = model.state.getSnapshot()
        if (state.profile) {
          void model.loadPlans()
          void model.loadConnections()
          void model.loadServers(true)
        }
      }
    }
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    tick()
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, 'Verboo: visible-window refresh')
}
