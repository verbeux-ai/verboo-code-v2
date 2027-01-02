// @vitest-environment jsdom
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { RemoteStreamItem, RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { expect, onTestFinished, vi } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import { bundleRoster, createClientTest, type TestClient } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountCredentialRevision, AccountDetails, AccountUserId, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { frames, ok, openStream, type RemoteMock } from '@deepseek-ai/dsh-remote-mock'
import type {
  BillingQuoteId, BillingSubscriptionId, ConnectionId, Plan, PlanChangeId, PlanChangeQuote, PlanId,
  PurchaseAttemptId, PurchaseProgress, Result, SpeedFrame, Subscription, TrialAttemptId, TrialId, TrialOffer, TrialOfferId, UsageSummary,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createAssistantMessage, createToolResultMessage, LlmAttemptId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ConnectionSuggestionInjected } from '../src/client/ConnectionSuggestion.tsx'
import type { StaminaUpgradeInjected } from '../src/client/StaminaUpgrade.tsx'
import { SessionSeq, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session/types'
import { MutableSessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CustomMcpServerView, McpServerInput, McpServerProbe } from '@deepseek-ai/dsh-api-verboo-mcp/types'
import type { CloudPlaces, CloudServer, CreditTopupId, ServerUsage } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { CloudDialogInjected } from '../src/client/CloudDialog.tsx'
import type { ServersActions } from '../src/client/Servers.tsx'
import type { ProductAnalyticsStatus, ProductAnalyticsSubject } from '@deepseek-ai/dsh-host-verboo-analytics/types'
import type { BillingInjected, FirstUseInjected, ProductInjected, ServerPinsInjected, SidebarProps } from '../src/client/contracts.ts'
import type { ClaudeSignInStep } from '@deepseek-ai/dsh-api-remotes/client'
import type { ClaudeConnectionActions } from '../src/client/ClaudeConnection.tsx'
import type { PluginsInjected } from '../src/client/Plugins.tsx'
import type { TrialInjected, TrialPromptInjected } from '../src/client/Trial.tsx'
import type { AnalyticsActions } from '../src/client/Analytics.tsx'
import type { PlanUsageActions } from '../src/client/PlanUsage.tsx'
import type { PanesInjected } from '../src/client/panes/Panes.tsx'
import type { DesktopUpdateBridge, DesktopUpdateState } from '../src/client/update-source.ts'
import { ExternalNavigationError } from '../src/client/navigation.ts'
import { staminaAddress } from '../src/client/stamina-resource.ts'
import { subscriptionUsageAddress } from '../src/client/subscription-usage-resource.ts'
import type { CreditsInjected } from '../src/client/Credits.tsx'
import { creditsAddress } from '../src/client/credits-resource.ts'
import { serverUsageAddress } from '../src/client/server-usage.ts'
import { usageWindowsAddress } from '../src/client/usage-windows-resource.ts'
import { Config } from '../src/config.ts'
import { followScript, pushEvent, sessionWorld } from '../../../api/session-controller/tests/remote/session.client.ts'
import { filesOf, placeOf, server, shop, site } from './cloud-fixture.client.ts'

const account: AccountView = {
  status: 'signed-out',
  attempt: null,
  links: { usageUrl: 'https://code.verboo.ai/pt/dashboard', topUpUrl: 'https://code.verboo.ai/pt/plans' },
}
const assembly = {
  roster: bundleRoster(
    PROFILE_TEMPLATES.verboo!.bundles,
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../../apps/cli/package.json'),
    { get: (name: string) => name === 'profileContext' ? { name: 'verboo' } : undefined },
  ),
}
const withCloud = (base: ReturnType<typeof createClientTest>) => base.extend<{ cloudPlaces: undefined }>({
  cloudPlaces: [async ({ mock }, use) => {
    mock.stream('verboo/watchCloud', openStream([{ available: false, projects: [], servers: [] }]))
    await use(undefined)
  }, { auto: true }],
})
const test = withCloud(createClientTest(assembly, { mount: true }))
const testBindings = withCloud(createClientTest(assembly))

const accountId = 'verified-fixture-account' as AccountUserId
const profile = { id: accountId, name: 'Fixture owner', contact: null }
const missing = { ok: false, error: { code: 'gateway/internal', message: 'Fixture transport is unavailable' } } as const
const plan: Plan = { id: 'monthly-fixture' as PlanId, name: 'Monthly fixture', description: '', priceCents: 1000,
  currency: 'USD', interval: 'month' }
const subscription: Subscription = { id: 'fixture-subscription', planId: plan.id, name: plan.name, status: 'active',
  renewsAt: null, cancelAtEnd: false, canUpgrade: true, billing: null,
  permissions: { cancel: true, reactivate: true, invoices: true, paymentMethod: true, cardUpdate: true } }
const subject = 'b'.repeat(64) as ProductAnalyticsSubject
const proof = `v1.42.${'c'.repeat(64)}`
const consent: ProductAnalyticsStatus = { consent: { subjectId: subject, decision: 'granted', enabled: true, policyVersion: 1, revision: 3,
  decidedAt: '2000-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', referenceProof: proof }, pending: 0, lost: 0, failure: 'none' }

function authenticated(mock: RemoteMock, credentialRevision?: AccountCredentialRevision) {
  mock.stream('account/watch', openStream([{ ...account, status: 'credential-stored', credentialRevision }]))
    .unary('account/getProfile', ok({ status: 'ready', value: profile }))
    .unary('account/signOut', ok(account))
    .unary('session/initializeDefaultModel', ok(undefined))
    .unary('openaiAccountLogin/status', ok({ signedIn: false }))
    .unary('llmAnthropicConsole/status', ok({ connected: false, installed: true }))
    .unary('verbooAnalytics/status', ok({ consent: null, pending: 0, lost: 0, failure: 'none' }))
    .unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [subscription], catalog: [plan] } }))
    .unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [] } }))
    .unary('verboo/getServers', ok({ ok: true, data: { enabled: true, canBuy: false, waiting: 0, servers: [] } }))
    .unary('verbooMcp/list', ok({ ok: true, data: [] }))
    .unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: new Date().toISOString(), trials: [] } }))
    .unary('verboo/currentPurchase', ok({ ok: true, data: null }))
    .unary('verboo/currentBillingChange', ok({ ok: true, data: null }))
    .unary('verboo/currentSubscriptionLifecycle', ok({ ok: true, data: null }))
    .unary('verboo/currentBillingCardUpdate', ok({ ok: true, data: null }))
}

/** Operations shared by the mounted onboarding seat and other product surfaces. */
function onboarding(client: TestClient): ProductInjected {
  const seat = client.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'verboo.onboarding')
  expect(seat).toBeDefined()
  const injected: object = seat!.inject!()
  return injected as ProductInjected
}

function page(client: TestClient, key: string): object {
  const seat = client.ctx.slots.entries('main').find(entry => entry.options.key === key)
  if (seat?.inject === undefined) throw new Error(`Missing product page ${key}`)
  return seat.inject()
}

async function verified(client: TestClient): Promise<ProductInjected> {
  const product = onboarding(client)
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().profile).toEqual(profile) })
  return product
}

test('starts and cancels the first-account sign-in through the shipped client', async ({ mock, start }) => {
  const id = 'desktop-login' as SignInAttemptId
  const authorizeUrl = 'https://code.verboo.ai/oauth/authorize?state=desktop-login'
  mock.stream('account/watch', openStream([account]))
    .unary('account/startSignIn', ok({
      ...account,
      attempt: { id, phase: 'waiting-browser', authorizeUrl },
    }))
    .unary('account/cancelSignIn', ok({ ...account, attempt: { id, phase: 'cancelled' } }))

  const client = await start()
  const product = onboarding(client)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  const begin = vi.spyOn(links, 'begin').mockImplementation(() => {})
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().initialized).toBe(true) })
  product.start()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().view?.attempt?.id).toBe(id) })
  expect(begin).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => { expect(open).toHaveBeenCalledWith(authorizeUrl, { notice: false }) })

  product.cancel()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().view?.attempt?.phase).toBe('cancelled') })
  expect(mock.remote.account.cancelSignIn).toHaveBeenCalledWith(id)
}, 60_000)

test('initializes the model after a Desktop sign-in and clears account data on sign-out', async ({ mock, start }) => {
  const id = 'first-desktop-account' as SignInAttemptId
  const profile: AccountDetails['profile'] = {
    status: 'ready',
    value: { id: 'desktop-account' as AccountUserId, name: 'Desktop user', contact: null },
  }
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  mock.stream('account/watch', openStream([]))
    .unary('account/getProfile', ok(profile))
    .unary('account/signOut', ok(account))
    .unary('session/initializeDefaultModel', ok(undefined))
    .unary('openaiAccountLogin/status', ok({ signedIn: false }))
    .unary('llmAnthropicConsole/status', ok({ connected: false, installed: true }))
    .unary('verbooAnalytics/status', ok({ consent: null, pending: 0, lost: 0, failure: 'none' }))
    .unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [], catalog: [] } }))
    .unary('verboo/getServers', ok({ ok: true, data: { enabled: false, canBuy: false, waiting: 0, servers: [] } }))
    .unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [] } }))
    .unary('verbooMcp/list', ok({ ok: true, data: [] }))
    .unary('verboo/currentPurchase', ok({ ok: true, data: null }))
    .unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: '2026-11-05T12:00:00Z', trials: [] } }))
  const client = await start()
  const product = onboarding(client)
  await mock.streams.opened('account/watch', 1)
  await vi.waitFor(() => { expect(document.querySelector('[data-verboo-onboarding] [role="status"]')).toBeTruthy() })
  expect(document.querySelector('[data-verboo-onboarding] button')).toBeNull()
  mock.streams.push('account/watch', account)
  await vi.waitFor(() => { expect(document.querySelector('[data-verboo-onboarding] button')).toBeTruthy() })
  mock.streams.push('account/watch', { ...account, attempt: { id, phase: 'exchanging' } })
  const signedIn: AccountView = { ...account, status: 'credential-stored', attempt: { id, phase: 'succeeded' } }
  mock.streams.push('account/watch', signedIn)
  mock.streams.push('account/watch', signedIn)
  await vi.waitFor(() => {
    expect(product.hooks.product.getSnapshot()).toMatchObject({
      profile: profile.value,
      plans: { subscriptions: [], catalog: [] },
      initializingModel: false,
    })
  })
  expect(mock.remote.session.initializeDefaultModel).toHaveBeenCalledTimes(1)
  expect(mock.remote.account.getProfile).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => { expect(document.querySelector('[data-verboo-onboarding]')).toBeNull() })

  await expect(product.signOut()).resolves.toBe(true)
  expect(product.hooks.product.getSnapshot()).toMatchObject({
    view: account,
    profile: null,
    plans: null,
    connections: null,
  })
}, 60_000)

test('routes profile settings and confirmed sign-out to the owning Host account', async ({ mock, start }) => {
  authenticated(mock)
  const editable = { id: accountId, name: 'Fixture owner', email: 'fixture@example.invalid', hasPassword: true, publicProfile: false }
  mock.unary('verboo/getProfileSettings', ok({ ok: true, data: editable }))
    .unary('verboo/updateProfileSettings', ok({ ok: true, data: { ...editable, name: 'Updated fixture name' } }))
    .unary('verboo/updateAccountPassword', ok({ ok: false, code: 'incorrect_password' }))
    .unary('verboo/signOutAll', ok({ ok: true, data: null }))
  const client = await start()
  const product = await verified(client)
  await expect(product.getProfileSettings()).resolves.toEqual({ ok: true, data: editable })
  mock.unary('verboo/getProfileSettings', missing)
  await expect(product.getProfileSettings()).resolves.toEqual({ ok: false, code: 'request_failed' })
  const update = { owner: accountId, name: 'Updated fixture name' }
  await expect(product.updateProfileSettings(update)).resolves.toMatchObject({ ok: true, data: { name: update.name } })
  expect(mock.remote.verboo.updateProfileSettings).toHaveBeenCalledWith(update)
  await vi.waitFor(() => { expect(mock.remote.account.getProfile.mock.calls.length).toBeGreaterThan(1) })
  mock.unary('verboo/updateProfileSettings', missing)
  await expect(product.updateProfileSettings(update)).resolves.toEqual({ ok: false, code: 'request_failed' })
  const change = { owner: accountId, currentPassword: 'fixture-old', newPassword: 'fixture-new' }
  await expect(product.updateAccountPassword(change)).resolves.toEqual({ ok: false, code: 'incorrect_password' })
  mock.unary('verboo/updateAccountPassword', missing)
  await expect(product.updateAccountPassword(change)).resolves.toEqual({ ok: false, code: 'failed' })
  mock.unary('verboo/signOutAll', ok({ ok: false, code: 'account_changed' }))
  await expect(product.signOutAll(accountId)).resolves.toBe(false)
  mock.unary('verboo/signOutAll', missing)
  await expect(product.signOutAll(accountId)).resolves.toBe(false)
  mock.unary('verboo/signOutAll', ok({ ok: true, data: null }))
  await expect(product.signOutAll('previous-fixture-identity')).resolves.toBe(true)
  mock.unary('verboo/getPlans', missing).unary('verboo/getConnections', missing)
  product.loadPlans()
  product.loadConnections()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot()).toMatchObject({ plansFailed: true, connectionsFailed: true }) })
  expect(mock.remote.account.signOut).not.toHaveBeenCalled()
  await expect(product.signOutAll(accountId)).resolves.toBe(true)
  expect(product.hooks.product.getSnapshot().profile).toBeNull()
  expect(mock.remote.account.signOut).toHaveBeenCalledTimes(1)
}, 60_000)

test('uses registered controls to open a reviewed plugin source and manage a workspace', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  const workspace: WorkspaceView = { workspaceId: 'fixture-workspace' as WorkspaceId, title: 'Sample workspace', path: '/fixture/local',
    sessionIds: [], createdAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z' }
  const plugin = { token: 'fixture-review', title: 'Sample skill', source: 'fixture/source', skills: [] }
  const installed = { ...plugin, id: 'installed-sample', scope: { kind: 'profile' as const } }
  mock.unary('verboo/pluginCatalog', ok([])).unary('verboo/listPlugins', ok({ ok: true, value: [] }))
    .unary('verboo/inspectPlugin', ok({ ok: true, value: plugin })).unary('verboo/installPlugin', ok({ ok: true, value: installed }))
    .unary('verboo/removePlugin', ok({ ok: true, value: true }))
  const client = await start()
  const product = await verified(client)
  const connections = page(client, 'verboo.connections') as PluginsInjected
  const sidebar = client.ctx.slots.entries('sidebar').find(seat => seat.locale === 'verboo')?.inject?.() as {
    hooks: { navigationSearch: { getSnapshot(): boolean } }
    setNavigationSearch(open: boolean): void
  }
  const header = client.ctx.slots.entries('shell.header').find(seat => seat.locale === 'verboo')?.inject?.() as {
    openNavigationSearch(): void
  }
  header.openNavigationSearch()
  expect(sidebar.hooks.navigationSearch.getSnapshot()).toBe(true)
  sidebar.setNavigationSearch(false)
  expect(sidebar.hooks.navigationSearch.getSnapshot()).toBe(false)
  const select = vi.spyOn(client.ctx.layout, 'selectPanel').mockImplementation(() => {})
  const directory = vi.spyOn(client.ctx.uiWorkspace, 'pickDirectory').mockResolvedValue(workspace.path)
  const openWorkspace = vi.spyOn(client.ctx.uiWorkspace, 'openWorkspace').mockResolvedValue(undefined)
  const create = vi.spyOn(client.ctx.workspaces, 'create').mockResolvedValue(workspace)
  const rename = vi.spyOn(client.ctx.workspaces, 'rename').mockResolvedValue(workspace)
  const remove = vi.spyOn(client.ctx.workspaces, 'delete').mockResolvedValue(undefined)
  const startSession = vi.spyOn(client.ctx.uiWorkspace, 'startSession').mockImplementation(() => {})
  const openSession = vi.spyOn(client.ctx.uiWorkspace, 'openSession').mockImplementation(() => {})
  const contextMenu = vi.spyOn(client.ctx.contextMenus, 'open').mockImplementation(() => {})
  const toggle = vi.spyOn(client.ctx.layout, 'toggleSidebar').mockImplementation(() => {})
  const id = 'fixture-session' as SessionId
  product.startSession()
  product.openSession(id)
  product.openWorkspace(workspace.workspaceId)
  await product.renameProject(workspace.workspaceId, 'Fixture project')
  await product.removeProject(workspace.workspaceId)
  product.sessionMenu(id, 'Fixture session', { x: 8, y: 12 })
  product.selectPanel('verboo.plan' as MainPanelId)
  product.toggleSidebar()
  expect(startSession).toHaveBeenCalledOnce()
  expect(openSession).toHaveBeenCalledWith(id)
  expect(openWorkspace).toHaveBeenCalledWith(workspace.workspaceId)
  expect(rename).toHaveBeenCalledWith(workspace.workspaceId, 'Fixture project')
  expect(remove).toHaveBeenCalledWith(workspace.workspaceId)
  expect(contextMenu).toHaveBeenCalledWith({ kind: 'session', value: { sessionId: id, displayTitle: 'Fixture session' } }, { x: 8, y: 12 })
  expect(toggle).toHaveBeenCalledOnce()
  directory.mockResolvedValueOnce(null)
  await product.addProject()
  expect(create).not.toHaveBeenCalled()
  const picker = vi.fn<() => Promise<string | null>>().mockResolvedValue(workspace.path)
  vi.stubGlobal('__DSH_DIRECTORY_PICKER__', { pick: picker })
  await product.addProject()
  expect(picker).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledExactlyOnceWith({ path: workspace.path })
  await expect(connections.pickPluginFolder()).resolves.toBe(workspace.path)
  create.mockRejectedValueOnce(new Error('Fixture project could not be created'))
  await expect(product.addProject()).rejects.toThrow('could not be created')
  openWorkspace.mockRejectedValueOnce(new Error('Fixture project could not be opened'))
  await expect(product.addProject()).rejects.toThrow('could not be opened')
  connections.showConnections({ tab: 'plugins', projectId: workspace.workspaceId, importDraft: { kind: 'npm', value: '@fixture/help' } })
  expect(connections.hooks.connectionsNavigation.getSnapshot()).toMatchObject({ tab: 'plugins', projectId: workspace.workspaceId })
  expect(select).toHaveBeenLastCalledWith('verboo.connections')
  const source = { kind: 'folder', path: workspace.path } as const
  const signal = new AbortController().signal
  await expect(connections.readPluginCatalog()).resolves.toEqual([])
  await expect(connections.listPlugins()).resolves.toEqual({ ok: true, value: [] })
  await expect(connections.inspectPlugin(source, signal)).resolves.toEqual({ ok: true, value: plugin })
  await expect(connections.installPlugin(plugin.token, installed.scope)).resolves.toEqual({ ok: true, value: installed })
  await expect(connections.removePlugin(installed.id)).resolves.toEqual({ ok: true, value: true })
  mock.unary('verboo/pluginCatalog', missing).unary('verboo/listPlugins', missing).unary('verboo/inspectPlugin', missing)
    .unary('verboo/installPlugin', missing).unary('verboo/removePlugin', missing)
  await expect(connections.readPluginCatalog()).rejects.toMatchObject({ code: missing.error.code })
  await expect(connections.listPlugins()).resolves.toEqual({ ok: false, code: 'storage-error' })
  await expect(connections.inspectPlugin(source, signal)).resolves.toEqual({ ok: false, code: 'source-unavailable' })
  await expect(connections.installPlugin(plugin.token, installed.scope)).resolves.toEqual({ ok: false, code: 'storage-error' })
  await expect(connections.removePlugin(installed.id)).resolves.toEqual({ ok: false, code: 'storage-error' })
}, 60_000)

test('connects the Plans seat to reviewed checkout, renewal and provider operations', async ({ mock, start }) => {
  authenticated(mock)
  const id = subscription.id as BillingSubscriptionId
  const purchase: PurchaseProgress = { id: 'fixture-attempt' as PurchaseAttemptId, planId: plan.id, interval: 'month', status: 'pending', url: null }
  const quoteId = 'fixture-reviewed' as BillingQuoteId
  const changeId = 'fixture-change' as PlanChangeId
  const url = 'https://payments.example.invalid/review'
  const date = new Date(Date.now() + 60_000).toISOString()
  const change: PlanChangeQuote = { id: quoteId, subscriptionId: id, targetPlanId: plan.id, interval: 'month', currency: 'USD',
    amountDueNowCents: 200, creditNowCents: 0, nextRenewalAmountCents: 1000, nextRenewalAt: date, effectiveAt: date, expiresAt: date,
    undoesCancellation: false, removesConcurrencyTier: true }
  mock.unary('verboo/billingOptions', ok({ ok: true, data: { action: 'checkout', subscriptions: [] } }))
    .unary('verboo/quotePurchase', ok({ ok: true, data: { id: quoteId, planId: plan.id, interval: 'month', initialAmountMinor: 1000,
      renewalAmountMinor: 1000, currency: 'USD', expiresAt: date } }))
    .unary('verboo/confirmPurchase', ok({ ok: true, data: purchase }))
    .unary('verboo/resumePurchase', ok({ ok: true, data: url }))
    .unary('verboo/retryPurchase', ok({ ok: true, data: { ...purchase, status: 'requires_action', url } }))
    .unary('verboo/abandonPurchase', ok({ ok: true, data: { ...purchase, status: 'abandoned' } }))
    .unary('verboo/dismissPurchase', ok({ ok: true, data: true }))
    .unary('verboo/billingTermsURL', ok({ ok: true, data: 'https://code.verboo.ai/pt/terms/accept' }))
    .unary('verboo/quotePlanChange', ok({ ok: true, data: change }))
    .unary('verboo/confirmPlanChange', ok({ ok: true, data: { id: changeId, status: 'scheduled', effectiveAt: date, url: null } }))
    .unary('verboo/billingChangeStatus', ok({ ok: true, data: { id: changeId, status: 'completed', effectiveAt: date, url: null } }))
    .unary('verboo/updateSubscription', ok({ ok: true, data: { action: 'cancel', status: 'confirmed', cancellation: null } }))
    .unary('verboo/billingInvoices', ok({ ok: true, data: [] }))
    .unary('verboo/startBillingCardUpdate', ok({ ok: true, data: { id: 'fixture-card', status: 'pending', url } }))
    .unary('verboo/billingPortal', ok({ ok: true, data: url }))
  const client = await start()
  await verified(client)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  const reserve = vi.spyOn(links, 'begin').mockImplementation(() => {})
  vi.spyOn(links, 'end').mockImplementation(() => {})
  const billing = page(client, 'verboo.plan') as BillingInjected & ProductInjected
  const state = () => billing.hooks.billingPanel.getSnapshot()
  const settled = async (check: () => void) => vi.waitFor(() => { expect(state().busy).toBe(false); check() })
  billing.choosePurchase(plan)
  await settled(() => { expect(state().offer?.id).toBe(quoteId) })
  const confirm = Promise.withResolvers<ReturnType<typeof ok<Result<PurchaseProgress>>>>()
  mock.remote.verboo.confirmPurchase.mockReturnValueOnce(confirm.promise)
  billing.confirmPurchase()
  try {
    await vi.waitFor(() => { expect(state().busy).toBe(true) })
    billing.reopenPurchase(purchase.id)
    expect(mock.remote.verboo.resumePurchase).not.toHaveBeenCalled()
  } finally {
    confirm.resolve(ok({ ok: true, data: purchase }))
  }
  await settled(() => { expect(state().purchase).toEqual(purchase) })
  expect(mock.remote.verboo.confirmPurchase).toHaveBeenCalledWith(quoteId)
  billing.reopenPurchase(purchase.id)
  await settled(() => { expect(open).toHaveBeenCalledWith(url, { notice: false }) })
  expect(mock.remote.verboo.resumePurchase).toHaveBeenCalledWith(purchase.id)
  billing.retryPurchase(purchase.id)
  await settled(() => { expect(state().purchase?.status).toBe('requires_action') })
  expect(mock.remote.verboo.retryPurchase).toHaveBeenCalledWith(purchase.id)
  billing.abandonPurchase(purchase.id)
  await settled(() => { expect(state().purchase?.status).toBe('abandoned') })
  billing.closePurchase()
  await settled(() => { expect(state().purchase).toBeNull() })
  expect(mock.remote.verboo.dismissPurchase).toHaveBeenCalledWith(purchase.id)
  billing.openBillingTerms()
  await settled(() => { expect(state().notice).toBe('billingTermsRequired') })
  billing.manageSubscription(subscription)
  await vi.waitFor(() => {
    billing.refreshBilling()
    expect(mock.remote.verboo.currentBillingChange).toHaveBeenCalledWith(id)
  })
  billing.previewPlanChange(id, plan, true)
  await settled(() => { expect(state().changeOffer).toEqual(change) })
  expect(mock.remote.verboo.quotePlanChange).toHaveBeenCalledWith(id, plan.id, 'month', true)
  billing.confirmPlanChange()
  await settled(() => { expect(state().change?.id).toBe(changeId) })
  billing.refreshBilling()
  await settled(() => { expect(state().change?.status).toBe('completed') })
  billing.reviewSubscriptionAction('cancel')
  billing.updateSubscription(id)
  await settled(() => { expect(state().lifecycleProgress?.status).toBe('confirmed') })
  billing.loadBillingInvoices(id)
  await settled(() => { expect(state().invoices).toEqual([]) })
  billing.updateBillingCard(id)
  await settled(() => { expect(state().cardUpdate?.id).toBe('fixture-card') })
  billing.openBillingPortal(id)
  await settled(() => { expect(state().portalOpened).toBe(true) })
  billing.openBillingLink(url)
  await settled(() => { expect(open.mock.calls.length).toBeGreaterThanOrEqual(6) })
  mock.unary('verboo/billingOptions', missing)
  billing.choosePurchase(plan)
  await settled(() => { expect(state().notice).toBe('billingUnavailable') })
  reserve.mockImplementationOnce(() => { throw new ExternalNavigationError('Fixture payment handoff blocked') })
  billing.openBillingLink(url)
  expect(billing.hooks.product.getSnapshot()).toMatchObject({ navigationFailed: true, browserBlocked: true })
}, 60_000)

test('quotes the Desktop campaign and stops billing observations when consent is withdrawn', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  mock.unary('verbooAnalytics/feature', ok(undefined))
    .unary('verbooAnalytics/billing', ok(undefined))
    .unary('verboo/billingOptions', ok({ ok: true, data: { action: 'checkout', subscriptions: [] } }))
  const campaign = { id: 'holiday-2026' as const, initialAmountMinor: 11100, renewalAmountMinor: 14700 }
  const quarterly: Plan = { ...plan, name: 'Pro', interval: 'quarter', priceCents: 14700, campaign }
  const quote = {
    ok: true as const, data: { id: 'holiday-review' as BillingQuoteId, planId: quarterly.id, interval: 'quarter' as const,
      initialAmountMinor: 11100, renewalAmountMinor: 14700, currency: 'USD', expiresAt: '2099-01-01T00:00:00Z' },
  }
  mock.unary('verboo/quoteCampaignPurchase', ok(quote))
  const client = await start()
  const product = await verified(client)
  const billing = page(client, 'verboo.plan') as BillingInjected
  const observations = mock.remote.verbooAnalytics.billing
  billing.selectBillingInterval('quarter')
  expect(observations).not.toHaveBeenCalled()

  mock.unary('verbooAnalytics/status', ok(consent))
  product.loadPlans()
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'preference_theme_system', 'completed', subject, 3, proof, undefined, undefined,
  ) })
  observations.mockRejectedValueOnce(new Error('Telemetry transport unavailable'))
  billing.selectBillingInterval('quarter')
  expect(observations).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    feature: 'billing_interval_selected', toInterval: 'quarter',
  }), subject, 3, proof)

  const pendingQuote = Promise.withResolvers<ReturnType<typeof ok<typeof quote>>>()
  mock.remote.verboo.quoteCampaignPurchase.mockReturnValueOnce(pendingQuote.promise)
  try {
    billing.choosePurchase(quarterly)
    await vi.waitFor(() => { expect(mock.remote.verboo.quoteCampaignPurchase).toHaveBeenCalledExactlyOnceWith(quarterly.id, 'quarter', campaign) })
    expect(observations).toHaveBeenLastCalledWith(expect.objectContaining({
      feature: 'billing_plan_selected', toPlan: 'pro', toInterval: 'quarter',
    }), subject, 3, proof)

    mock.unary('verbooAnalytics/status', ok({ ...consent, consent: null }))
    const status = mock.remote.verbooAnalytics.status
    status.mockClear()
    product.loadPlans()
    await vi.waitFor(() => { expect(status).toHaveBeenCalled() })
  } finally {
    pendingQuote.resolve(ok(quote))
  }
  await vi.waitFor(() => { expect(billing.hooks.billingPanel.getSnapshot().offer).toEqual(quote.data) })
  expect(observations).toHaveBeenCalledTimes(2)
}, 60_000)

test('records a desktop trial dialog reason and links one plans click to its visible button', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  mock.unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [], catalog: [plan] } }))
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
  const client = await start()
  const product = await verified(client)
  await vi.waitFor(() => {
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('preference_theme_system', 'completed', subject, 3, proof, undefined, undefined)
  })
  const entry = client.ctx.slots.entries('shell.overlay').find(seat => seat.options.id === 'verboo.trial')
  if (entry?.inject === undefined) throw new Error('Trial overlay is missing')
  const injected: object = entry.inject()
  const trial = injected as TrialInjected

  trial.showTrial()
  trial.trackTrialModalPlansClicked()
  trial.trackTrialModalShown(false)
  trial.trackTrialModalShown(true)
  trial.trackTrialModalShown(true)
  trial.trackTrialModalPlansClicked()
  trial.trackTrialModalPlansClicked()
  const calls = mock.remote.verbooAnalytics.feature.mock.calls
    .filter(([feature]) => feature.startsWith('desktop_trial_modal_'))
  expect(calls).toEqual([
    ['desktop_trial_modal_manual', 'completed', subject, 3, proof, undefined, undefined],
    ['desktop_trial_modal_cta_impression', 'completed', subject, 3, proof, undefined, expect.stringMatching(/^[a-f0-9-]{36}$/)],
    ['desktop_trial_modal_cta_clicked', 'completed', subject, 3, proof, undefined, calls[1]?.[6]],
  ])
  trial.closeTrial()
  vi.stubGlobal('__VERBOO_DESKTOP__', undefined)
  trial.showTrial()
  trial.trackTrialModalShown(true)
  trial.trackTrialModalPlansClicked()
  expect(mock.remote.verbooAnalytics.feature.mock.calls.filter(([feature]) => feature.startsWith('desktop_trial_modal_'))).toHaveLength(3)

  trial.closeTrial()
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  trial.showTrial()
  trial.trackTrialModalShown(true)
  await product.signOut()
  trial.trackTrialModalPlansClicked()
  trial.closeTrial()
  trial.showTrial()
  trial.trackTrialModalShown(true)
  trial.trackTrialModalPlansClicked()
  expect(mock.remote.verbooAnalytics.feature.mock.calls.filter(([feature]) => feature === 'desktop_trial_modal_cta_clicked')).toHaveLength(1)
}, 60_000)

test('keeps connection and MCP form actions bound to their exact product targets', async ({ mock, start }) => {
  authenticated(mock)
  const address = 'https://fixture.example.invalid/mcp'
  const id = 'connection-fixture' as ConnectionId
  const url = 'https://connect.example.invalid/authorize-fixture'
  const expiresAt = new Date(Date.now() + 60_000).toISOString()
  const input: McpServerInput = { name: 'docs', transport: 'streamable-http', url: address, headers: {}, command: '',
    args: [], env: {}, auth: 'oauth', enabled: true }
  const server: CustomMcpServerView = { name: input.name, transport: input.transport, url: address, command: '', args: [],
    auth: 'oauth', enabled: true, oauthSignedIn: false, credentialRefs: [], headerNames: [], envNames: [], createdAt: expiresAt, updatedAt: expiresAt,
    status: { state: 'connected', toolCount: 1, lastError: '', missing: [] } }
  const probe: McpServerProbe = { ok: true, stage: null, message: null, serverName: 'docs', serverVersion: '1', toolNames: [], truncated: false,
    durationMs: 10 }
  mock.unary('verboo/connect', ok({ ok: true, data: { id, url, expiresAt } }))
    .unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
    .unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [
      { id, toolkit: 'fixture-toolkit', label: 'Fixture integration', status: 'pending' },
    ] } }))
    .unary('verboo/disconnect', ok({ ok: true, data: null }))
    .unary('verboo/billingURL', ok({ ok: true, data: 'https://code.verboo.ai/pt/plans' }))
    .unary('verbooMcp/save', ok({ ok: true, data: server }))
    .unary('verbooMcp/removeServer', ok({ ok: true, data: null }))
    .unary('verbooMcp/setEnabled', ok({ ok: true, data: { ...server, enabled: false } }))
    .unary('verbooMcp/signIn', ok({ ok: true, data: url }))
    .unary('verbooMcp/setToken', ok({ ok: true, data: { ...server, oauthSignedIn: true } }))
    .unary('verbooMcp/signOut', ok({ ok: true, data: server }))
    .unary('verbooMcp/probe', ok({ ok: true, data: probe }))
  const client = await start()
  const product = await verified(client)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  const reserve = vi.spyOn(links, 'begin').mockImplementation(() => {})
  vi.spyOn(links, 'end').mockImplementation(() => {})
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'preference_theme_system', 'completed', subject, 3, proof, undefined, undefined,
  ) })
  product.loadPlans()
  product.loadConnections()
  await expect(product.connect('fixture-toolkit', 'Fixture integration')).resolves.toBe(true)
  expect(mock.remote.verboo.connect).toHaveBeenCalledWith('fixture-toolkit', 'Fixture integration')
  expect(open).toHaveBeenCalledWith(url, { notice: false })
  product.reopenConnection(id)
  await vi.waitFor(() => { expect(open).toHaveBeenCalledTimes(2) })
  await expect(product.disconnect(id)).resolves.toBe(true)
  expect(mock.remote.verboo.disconnect).toHaveBeenCalledWith(id)
  product.billing(null, false)
  await vi.waitFor(() => { expect(open).toHaveBeenCalledWith('https://code.verboo.ai/pt/plans', { notice: false }) })
  product.billing(plan.id, true)
  await vi.waitFor(() => {
    expect(mock.remote.verboo.billingURL).toHaveBeenCalledWith(plan.id, true)
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('checkout', 'completed', subject, 3, proof, undefined, undefined)
  })
  product.loadMcpServers()
  await expect(product.saveMcpServer(input)).resolves.toBe(true)
  await expect(product.setMcpEnabled(server.name, false)).resolves.toBe(true)
  await expect(product.signInMcpServer(server.name)).resolves.toBe(true)
  await expect(product.setMcpToken(server.name, 'fixture-only')).resolves.toBe(true)
  await expect(product.signOutMcpServer(server.name)).resolves.toBe(true)
  await expect(product.probeMcpServer(input)).resolves.toBe(true)
  expect(product.hooks.product.getSnapshot().mcpProbe).toEqual(probe)
  product.clearMcpProbe()
  expect(product.hooks.product.getSnapshot().mcpProbe).toBeNull()
  await expect(product.deleteMcpServer(server.name)).resolves.toBe(true)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('mcp', 'completed', subject, 3, proof, undefined, undefined)
  expect(mock.remote.verbooMcp.removeServer).toHaveBeenCalledWith(server.name)
  mock.unary('verboo/connect', missing).unary('verboo/disconnect', missing).unary('verbooMcp/list', missing)
    .unary('verbooMcp/save', missing).unary('verbooMcp/removeServer', missing).unary('verbooMcp/setEnabled', missing)
    .unary('verbooMcp/signIn', missing).unary('verbooMcp/setToken', missing).unary('verbooMcp/signOut', missing).unary('verbooMcp/probe', missing)
  product.loadMcpServers()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().mcpFailed).toBe(true) })
  await expect(product.connect('fixture-toolkit', 'Fixture integration')).resolves.toBe(false)
  await expect(product.disconnect(id)).resolves.toBe(false)
  await expect(product.saveMcpServer(input)).resolves.toBe(false)
  await expect(product.setMcpEnabled(server.name, true)).resolves.toBe(false)
  await expect(product.signInMcpServer(server.name)).resolves.toBe(false)
  await expect(product.setMcpToken(server.name, 'fixture-only')).resolves.toBe(false)
  await expect(product.signOutMcpServer(server.name)).resolves.toBe(false)
  await expect(product.probeMcpServer(input)).resolves.toBe(false)
  await expect(product.deleteMcpServer(server.name)).resolves.toBe(false)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('mcp', 'failed', subject, 3, proof, undefined, undefined)
  mock.remote.verbooMcp.probe.mockRejectedValueOnce(new Error('Fixture probe transport closed'))
  await expect(product.probeMcpServer(input)).resolves.toBe(false)
  mock.unary('verboo/billingURL', missing)
  product.billing(plan.id, true)
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('checkout', 'failed', subject, 3, proof, undefined, undefined) })
  reserve.mockImplementationOnce(() => { throw new ExternalNavigationError('Fixture navigation blocked') })
  await expect(product.connect('fixture-toolkit', 'Fixture integration')).resolves.toBe(false)
  expect(product.hooks.product.getSnapshot().browserBlocked).toBe(true)
  reserve.mockImplementationOnce(() => { throw new Error('Fixture navigation owner unavailable') })
  await expect(product.connect('fixture-toolkit', 'Fixture integration')).resolves.toBe(false)
  expect(product.hooks.product.getSnapshot().actionFailed).toBe('global')
  reserve.mockImplementationOnce(() => { throw new ExternalNavigationError('Fixture navigation blocked') })
  product.billing(plan.id, true)
  expect(product.hooks.product.getSnapshot().browserBlocked).toBe(true)
  reserve.mockImplementationOnce(() => { throw new Error('Fixture navigation owner unavailable') })
  product.billing(plan.id, true)
  expect(product.hooks.product.getSnapshot().actionFailed).toBe('global')
  const unavailable = { ok: false, error: new RemoteError('gateway/internal', 'Fixture integration transport stopped', {}) } as const
  const pending = Promise.withResolvers<typeof unavailable>()
  mock.remote.verboo.connect.mockReturnValueOnce(pending.promise)
  const handoff = product.connect('fixture-toolkit', 'Fixture integration')
  const billingCalls = mock.remote.verboo.billingURL.mock.calls.length
  try {
    await expect(product.connect('fixture-toolkit', 'Fixture integration')).resolves.toBe(false)
    product.billing(plan.id, true)
    expect(mock.remote.verboo.billingURL.mock.calls).toHaveLength(billingCalls)
    await expect(product.signOut()).resolves.toBe(true)
  } finally {
    pending.resolve(unavailable)
  }
  await expect(handoff).resolves.toBe(false)
}, 60_000)

testBindings('binds desktop suggestions and upgrades to the focused session, stored history and current consent', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  onTestFinished(() => { visibility.mockRestore(); vi.unstubAllGlobals() })
  authenticated(mock, 'fixture-revision' as AccountCredentialRevision)
  const id = 'fixture-offers' as SessionId
  const selected = { provider: 'deepseek-account', model: 'pro/flash' }
  const paid = { ...subscription, slug: 'pro', billing: { amountMinor: 1000, currency: 'USD', interval: 'month' as const } }
  const higher = { ...plan, id: 'higher' as PlanId, slug: 'max', priceCents: 2000 }
  const settings = { ns: 'ui-verboo', value: Config({}), schema: JSON.parse(JSON.stringify(Config.toJSON())) as JsonValue,
    applies: 'live' as const, autoGenerate: false, secrets: [], revision: 1 }
  mock.load(sessionWorld)
    .unary('commands/list', ok([])).unary('skills/list', ok([]))
    .unary('session/list', ok({ items: [{ sessionId: id, updatedAt: 1, running: false, blank: true, agentAvailable: true }] }))
    .stream('session/follow', followScript(ok({ cursor: -1, records: [], hasMore: false,
      projections: { asOfSeq: -1, values: { modelSelection: { next: selected } } } })))
    .unary('session/modelCatalog', ok({ default: selected, failures: [], routableProviders: [selected.provider],
      groups: [{ id: selected.provider, name: 'Verboo', models: [{ id: selected.model, name: 'Flash' }] }] }))
    .unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [paid], catalog: [higher] } }))
    .unary('verboo/getStamina', missing).unary('llmOpenaiAccount/usage', missing)
    .unary('verboo/quotePlanChange', missing).unary('verbooAnalytics/desktopIssue', ok(undefined))
    .stream('job/list', openStream([])).unary('schedule/catalog', ok([]))
    .unary('settings/mutate', ok(settings))
    .unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
    .unary('verbooAnalytics/integrationFeature', ok(undefined))
    .unary('verbooAnalytics/billing', ok(undefined))
    .unary('verboo/connect', ok({ ok: true, data: { id: 'fixture-connection' as ConnectionId,
      url: 'https://fixture.example.invalid/connect', expiresAt: new Date(Date.now() + 60000).toISOString() } }))
    .unary('settings/describe', ok({ writable: true, hasDocument: true, namespaces: [settings] }))
  const client = await start()
  const product = await verified(client)
  product.openSession(id)
  await vi.waitFor(() => {
    expect(client.ctx.sessions.binding(id)?.session.getSnapshot().openState).toBe('open')
    expect(product.hooks.product.getSnapshot().plans?.subscriptions).toEqual([paid])
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('preference_theme_system', 'completed', subject, 3, proof, undefined, undefined)
  })
  const directory = client.ctx.modelDirectories.directoryFor(id)
  await directory.load()
  const notice = client.ctx.slots.entries('conversation.input.notice').find(entry => entry.locale === 'verboo')
  const tail = client.ctx.slots.entries('conversation.chat.turnTail').find(entry => entry.options.id === 'verboo.connection-suggestion')
  if (!notice?.inject || !tail?.inject) throw new Error('Missing Desktop offer bindings')
  const upgrades = notice.inject as (sessionId: SessionId) => object
  const suggestions = tail.inject as (sessionId: SessionId) => object
  const upgrade = upgrades(id) as StaminaUpgradeInjected
  const connection = suggestions(id) as ConnectionSuggestionInjected
  const absent = suggestions('absent' as SessionId) as ConnectionSuggestionInjected
  const suggestion = { name: 'GitHub', toolkit: 'github', turn: 1 }
  const accountStore = product.hooks.product
  const accountSnapshot = accountStore.getSnapshot()
  const accountRead = vi.spyOn(accountStore, 'getSnapshot').mockReturnValue({ ...accountSnapshot, connections: null })
  absent.loadConnectionCatalog()
  accountRead.mockRestore()
  await client.flush()
  absent.showConnectionSuggestion(suggestion)
  expect(absent.hooks.connectionSuggestion.getSnapshot()).toBeUndefined()
  connection.loadConnectionCatalog()
  const source = client.ctx.sessions.binding(id)!.eventSource as MutableSessionEventSource
  const send = (turn: number) => {
    const callId = ToolCallId('search-' + String(turn))
    const message = createToolResultMessage({ callId, isError: false, content: [{ type: 'text',
      text: JSON.stringify({ connectionSuggestion: suggestion }) }] })
    source.append({ type: 'event', event: { type: 'turn/start', seq: SessionSeq(turn * 3), time: 1, data: { turn } } })
    source.append({ type: 'event', event: { type: 'tool/call', seq: SessionSeq(turn * 3 + 1), time: 1,
      data: { turn, step: 1, callId, name: 'connections_search', arguments: '{}' } } })
    source.append({ type: 'event', event: { type: 'tool/result', seq: SessionSeq(turn * 3 + 2), time: 1,
      data: { turn, step: 1, message }, surfaceOp: 'append' } })
    return connection.hooks.connectionSuggestion.getSnapshot()!
  }
  const first = send(1)
  expect(first).toEqual(suggestion)
  connection.showConnectionSuggestion(first)
  expect(mock.remote.verbooAnalytics.integrationFeature).toHaveBeenCalledExactlyOnceWith('connection_suggestion_shown', 'github', subject, 3, proof)
  connection.openSuggestedConnection(first.toolkit)
  const pageState = page(client, 'verboo.connections') as PluginsInjected
  expect(pageState.hooks.connectionsNavigation.getSnapshot()).toEqual({ tab: 'accounts', suggestedToolkit: 'github' })
  const address = staminaAddress(product.hooks.product.getSnapshot())
  const key = JSON.stringify([address, paid.id, higher.id])
  const save = (remaining = 0) => { upgrade.saveStaminaUpgradeReading(address, key, paid.planId, remaining) }
  const presentation = () => upgrade.hooks.upgradePresentation.getSnapshot()
  const settingsForm = client.ctx.configForms.get<Config>('ui-verboo')
  const mutate = vi.spyOn(settingsForm, 'mutate').mockResolvedValue(true)
  save()
  expect(mutate).not.toHaveBeenCalled()
  client.ctx.layout.selectPanel(null)
  visibility.mockReturnValue('hidden')
  save()
  expect(mutate).not.toHaveBeenCalled()
  visibility.mockReturnValue('visible')
  const reading = settingsForm.getSnapshot()
  const snapshot = vi.spyOn(settingsForm, 'getSnapshot')
  snapshot.mockReturnValue({ ...reading, value: Config({ staminaUpgradeHistory: {
    [accountId]: { groupId: paid.planId, shownAt: Date.now(), recovered: false },
  } }) })
  save()
  for (const change of [{ writable: false }, { status: 'loading' as const }, { revision: undefined }, { value: undefined }]) {
    snapshot.mockReturnValue({ ...reading, ...change })
    save()
  }
  snapshot.mockRestore()
  save(10)
  expect(mutate).not.toHaveBeenCalled()
  mutate.mockRejectedValueOnce(new Error('Settings unavailable')).mockResolvedValueOnce(false)
  save()
  await client.flush()
  save()
  await client.flush()
  expect(presentation()).toBeNull()
  const pending = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(pending.promise)
  save()
  save()
  expect(mutate).toHaveBeenCalledTimes(3)
  client.ctx.layout.selectPanel('verboo.connections' as MainPanelId)
  pending.resolve(true)
  await client.flush()
  expect(presentation()).toBeNull()
  client.ctx.layout.selectPanel(null)
  save()
  expect(mutate).toHaveBeenCalledTimes(4)
  await client.flush()
  await vi.waitFor(() => { expect(presentation()).toMatchObject({ key, sessionId: id }) })
  const display = presentation()!
  const offer = { subscription: paid, plan: higher }
  upgrade.dismissStaminaUpgrade('another')
  upgrade.observeStaminaUpgrade('another')
  upgrade.openStaminaUpgrade(address, key, 'another', offer)
  upgrade.openStaminaUpgrade(address, 'other', display.id, offer)
  upgrade.openStaminaUpgrade('other', key, display.id, offer)
  upgrade.openStaminaUpgrade(address, key, display.id, { ...offer, subscription: { ...paid, planId: higher.id } })
  upgrade.openStaminaUpgrade(address, key, display.id, { ...offer, subscription: { ...paid, id: 'different' } })
  upgrade.openStaminaUpgrade(address, key, display.id, { ...offer, plan: { ...higher, id: plan.id } })
  expect(presentation()).toEqual(display)
  upgrade.observeStaminaUpgrade(display.id)
  upgrade.observeStaminaUpgrade(display.id)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('desktop_stamina_upgrade_impression', 'completed', subject, 3, proof, undefined, display.id)
  upgrade.openStaminaUpgrade(address, key, display.id, offer)
  expect(presentation()).toBeNull()
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('verboo.plan')
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('desktop_stamina_upgrade_clicked', 'completed', subject, 3, proof, undefined, display.id)
  client.ctx.layout.selectPanel(null)
  const links = client.ctx.get('externalLinks')!
  vi.spyOn(links, 'open').mockResolvedValue('window')
  vi.spyOn(links, 'begin').mockImplementation(() => {})
  vi.spyOn(links, 'end').mockImplementation(() => {})
  const connect = async (toolkit: string, accountChanged = false) => {
    const account = { id: 'fixture-connection' as ConnectionId, toolkit, label: 'Fixture' }
    mock.unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [] } }))
    await expect(product.connect(toolkit, account.label)).resolves.toBe(true)
    mock.unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [{ ...account, status: 'connected' }] } }))
    const read = accountStore.getSnapshot.bind(accountStore)
    const changed = accountChanged ? vi.spyOn(accountStore, 'getSnapshot').mockImplementation(() => {
      const current = read()
      return current.connections?.accounts[0]?.toolkit === toolkit ? { ...current, profile: null } : current
    }) : undefined
    product.loadConnections()
    await client.flush()
    changed?.mockRestore()
    expect(accountStore.getSnapshot().connections?.accounts[0]?.status).toBe('connected')
  }
  await connect('slack')
  expect(mock.remote.verbooAnalytics.integrationFeature).toHaveBeenCalledWith('integration_connected', 'slack', subject, 3, proof)
  save()
  await vi.waitFor(() => { expect(presentation()).not.toBeNull() })
  client.ctx.layout.selectPanel('verboo.connections' as MainPanelId)
  expect(presentation()).toBeNull()
  client.ctx.layout.selectPanel(null)
  mock.unary('verbooAnalytics/status', ok({ ...consent, consent: null }))
  mock.remote.verbooAnalytics.status.mockClear()
  product.loadPlans()
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.status).toHaveBeenCalled() })
  await client.flush()
  await connect('gmail')
  save()
  await vi.waitFor(() => { expect(presentation()).not.toBeNull() })
  upgrade.observeStaminaUpgrade(presentation()!.id)
  expect(send(2)).toMatchObject({ turn: 2 })
  upgrade.openStaminaUpgrade(address, key, presentation()!.id, offer)
  expect(presentation()).toBeNull()
  client.ctx.layout.selectPanel(null)
  mock.unary('verbooAnalytics/status', ok(consent))
  product.loadPlans()
  await client.flush()
  await connect('notion', true)
  mock.remote.verbooAnalytics.status.mockClear()
  product.loadPlans()
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.status).toHaveBeenCalled() })
  await client.flush()
  const stale = send(3)
  const user = vi.spyOn(accountStore, 'getSnapshot').mockReturnValue({ ...accountStore.getSnapshot(), profile: null })
  upgrade.saveStaminaUpgradeReading('', key, paid.planId, 0)
  connection.showConnectionSuggestion(stale)
  user.mockRestore()
  const detached = send(4)
  vi.stubGlobal('__VERBOO_DESKTOP__', undefined)
  connection.showConnectionSuggestion(detached)
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  await client.flush()
  save()
  await vi.waitFor(() => { expect(presentation()).not.toBeNull() })
  const panes = page(client, 'conversation') as PanesInjected
  panes.closePane(panes.hooks.panes.getSnapshot().layout.focused)
  expect(presentation()).toBeNull()
  await expect(product.signOut()).resolves.toBe(true)
  expect(mock.remote.verbooAnalytics.integrationFeature).toHaveBeenCalledTimes(2)
}, 60_000)

test('refreshes the model selector when the ChatGPT account changes', async ({ mock, start }) => {
  authenticated(mock)
  const id = 'fixture-chatgpt-models' as SessionId
  const selected = { provider: 'deepseek-account', model: 'fixture/verboo' }
  const verboo = { id: selected.provider, name: 'Verboo', models: [{ id: selected.model, name: 'Fixture Verboo' }] }
  const supported = { id: 'fixture-gpt', name: 'Fixture GPT' }
  const unavailable = { id: 'fixture-gpt-unavailable', name: 'Fixture GPT unavailable' }
  const chatgpt = { id: 'openai-account', name: 'ChatGPT', models: [supported, unavailable] }
  const catalog = (groups: typeof verboo[]) => ok({
    default: selected, groups, failures: [], routableProviders: groups.map(group => group.id),
  })
  const read = ok(true)
  const discovery = Promise.withResolvers<typeof read>()
  mock.load(sessionWorld)
    .unary('commands/list', ok([])).unary('skills/list', ok([]))
    .unary('session/list', ok({ items: [{ sessionId: id, updatedAt: 1, running: false, blank: true, agentAvailable: true }] }))
    .stream('session/follow', followScript(ok({ cursor: -1, records: [], hasMore: false,
      projections: { asOfSeq: -1, values: { modelSelection: { next: selected } } } })))
    .unary('session/modelCatalog', catalog([verboo]))
    .unary('openaiAccountLogin/awaitLogin', ok({ signedIn: true }))
    .unary('openaiAccountLogin/signOut', ok(undefined))
    .unary('llmOpenaiAccount/discoverModels', () => discovery.promise)

  const client = await start()
  const product = await verified(client)
  product.openSession(id)
  await vi.waitFor(() => {
    expect(client.ctx.sessions.binding(id)?.session.getSnapshot().openState).toBe('open')
  })
  const directory = client.ctx.modelDirectories.directoryFor(id)
  expect(await directory.load()).toMatchObject({ groups: [verboo], current: selected, status: 'ready' })

  try {
    mock.unary('session/modelCatalog', catalog([verboo, chatgpt]))
    await expect(product.completeOpenAiSignIn('fixture-authenticated')).resolves.toBe(true)
    await vi.waitFor(() => {
      expect(directory.store.getSnapshot()).toMatchObject({ groups: [verboo, chatgpt], current: selected, status: 'ready' })
    })

    const discovered = { ...chatgpt, models: [supported] }
    mock.unary('session/modelCatalog', catalog([verboo, discovered]))
    discovery.resolve(read)
    await vi.waitFor(() => {
      expect(directory.store.getSnapshot().groups).toEqual([verboo, discovered])
    })

    mock.unary('session/modelCatalog', catalog([verboo]))
    await product.signOutOpenAi()
    expect(product.hooks.externalStatus.getSnapshot()).toEqual({ signedIn: false })
    await vi.waitFor(() => {
      expect(directory.store.getSnapshot()).toMatchObject({ groups: [verboo], current: selected, status: 'ready' })
    })
  } finally {
    discovery.resolve(read)
  }
}, 60_000)

test('signs in to Claude without moving a conversation or the default model to it', async ({ mock, start }) => {
  authenticated(mock)
  const url = 'https://platform.claude.com/oauth/authorize?state=fixture'
  const stored = { connected: true, installed: true }
  const absent = { connected: false, installed: true }
  const steps = (...items: readonly ClaudeSignInStep[]) => frames(items)
  mock.unary('llmAnthropicConsole/status', ok(stored)).unary('llmAnthropicConsole/signOut', ok(undefined))
  const client = await start()
  const product = await verified(client)
  const remote = mock.remote.llmAnthropicConsole
  const seat = client.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'verboo.claude-connection')
  const { hooks, claudeConnection } = seat!.inject!() as {
    hooks: { claudeDialogOpen: { getSnapshot(): { open: boolean } } }
    claudeConnection: ClaudeConnectionActions
  }
  const status = () => product.hooks.claudeStatus.getSnapshot()
  // The stored sign-in is known before anyone opens the dialog.
  await vi.waitFor(() => { expect(status()).toEqual(stored) })
  await client.flush()
  const defaults = mock.remote.session.initializeDefaultModel.mock.calls.length
  const refresh = vi.spyOn(client.ctx.modelDirectories, 'refreshCatalog')
  const navigation = vi.spyOn(client.ctx.get('externalLinks')!, 'open').mockResolvedValue('window')
  const signal = new AbortController().signal
  const onApprove = vi.fn()

  mock.unary('llmAnthropicConsole/status', ok(absent))
  await expect(claudeConnection.signOut()).resolves.toBe(true)
  expect(status()).toEqual(absent)
  expect(refresh).toHaveBeenCalledTimes(1)
  mock.stream('llmAnthropicConsole/signIn', steps({ phase: 'approve', url }, { phase: 'failed', reason: 'rejected' }))
  await expect(claudeConnection.signIn(signal, onApprove)).resolves.toBe('rejected')
  expect(onApprove).toHaveBeenCalledExactlyOnceWith(url)
  expect(navigation.mock.lastCall?.[0]).toBe(url)
  expect(status()).toEqual(absent)
  mock.stream('llmAnthropicConsole/signIn', steps({ phase: 'approve', url }, { phase: 'connected' }))
    .unary('llmAnthropicConsole/status', ok(stored))
  await expect(claudeConnection.signIn(signal, onApprove)).resolves.toBeNull()
  expect(status()).toEqual(stored)
  expect(refresh).toHaveBeenCalledTimes(3)
  expect(mock.remote.session.initializeDefaultModel.mock.calls).toHaveLength(defaults)

  const reads = remote.status.mock.calls.length
  product.openClaudeDialog()
  expect(hooks.claudeDialogOpen.getSnapshot()).toEqual({ open: true })
  await vi.waitFor(() => { expect(remote.status.mock.calls).toHaveLength(reads + 1) })
  claudeConnection.close()
  expect(hooks.claudeDialogOpen.getSnapshot()).toEqual({ open: false })
  navigation.mockRejectedValueOnce(new Error('Fixture browser refused the page'))
  claudeConnection.openPage(url)
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().actionFailed).not.toBeNull() })

  // An answer lost on the way leaves the stored state to a new read.
  mock.unary('llmAnthropicConsole/signOut', missing).unary('llmAnthropicConsole/status', missing)
  await expect(claudeConnection.signOut()).resolves.toBe(false)
  await claudeConnection.recheck()
  expect(status()).toEqual(stored)
  const rpc = client.connection.rpc
  const call = rpc.call.bind(rpc)
  const closed = vi.spyOn(rpc, 'call').mockImplementation((channel, endpoint, payload, abort) => {
    if (endpoint.startsWith('llmAnthropicConsole/')) throw new Error('Fixture carrier was already disposed')
    return call(channel, endpoint, payload, abort)
  })
  mock.stream('llmAnthropicConsole/signIn', (_args, stream) => { stream.fail(new Error('Fixture carrier was already disposed')) })
  try {
    await expect(claudeConnection.signIn(signal, onApprove)).resolves.toBe('not-completed')
    await expect(claudeConnection.signOut()).resolves.toBe(false)
    expect(status()).toEqual(stored)
  } finally {
    closed.mockRestore()
  }
}, 60_000)

test('opens and completes an external account handoff without sending browser data to the client', async ({ mock, start }) => {
  authenticated(mock)
  const status = { signedIn: true, planType: 'team' }
  const login = { handle: 'fixture-exchange', url: 'https://accounts.example.invalid/authorize' }
  mock.unary('openaiAccountLogin/beginLogin', ok(login)).unary('openaiAccountLogin/awaitLogin', ok(status))
    .unary('openaiAccountLogin/status', ok(status)).unary('openaiAccountLogin/signOut', ok(undefined))
    .unary('llmOpenaiAccount/discoverModels', ok(true))
  const client = await start()
  const product = await verified(client)
  const navigation = vi.spyOn(client.ctx.get('externalLinks')!, 'open').mockResolvedValue('window')
  // The stored session is known before anyone opens the account dialog.
  await vi.waitFor(() => { expect(product.hooks.externalStatus.getSnapshot()).toEqual(status) })
  const statusReads = mock.remote.openaiAccountLogin.status.mock.calls.length
  product.openOpenAiDialog()
  await vi.waitFor(() => { expect(mock.remote.openaiAccountLogin.status.mock.calls).toHaveLength(statusReads + 1) })
  product.closeOpenAiDialog()
  await expect(product.beginOpenAiSignIn()).resolves.toEqual(login)
  expect(mock.remote.openaiAccountLogin.beginLogin).toHaveBeenCalledWith(location.origin + '/auth/callback')
  expect(navigation).toHaveBeenCalledWith(login.url)
  await expect(product.completeOpenAiSignIn(login.handle)).resolves.toBe(true)
  expect(mock.remote.openaiAccountLogin.awaitLogin).toHaveBeenCalledWith(login.handle)
  await vi.waitFor(() => { expect(mock.remote.llmOpenaiAccount.discoverModels).toHaveBeenCalledOnce() })
  await client.flush()
  const reads = mock.remote.session.initializeDefaultModel.mock.calls.length
  for (const unread of [ok(false), missing]) {
    mock.unary('llmOpenaiAccount/discoverModels', unread)
    await expect(product.completeOpenAiSignIn(login.handle)).resolves.toBe(true)
    await client.flush()
    expect(mock.remote.session.initializeDefaultModel.mock.calls).toHaveLength(reads)
  }
  await expect(product.openAiStatus()).resolves.toEqual(status)
  await product.signOutOpenAi()
  product.refreshSubscriptionUsage()
  product.refreshStamina()
  expect(mock.remote.openaiAccountLogin.signOut).toHaveBeenCalledOnce()
  navigation.mockRejectedValueOnce(new Error('Fixture browser refused the handoff'))
  await expect(product.beginOpenAiSignIn()).resolves.toBeUndefined()
  mock.unary('openaiAccountLogin/beginLogin', missing).unary('openaiAccountLogin/awaitLogin', missing).unary('openaiAccountLogin/status', missing)
  await expect(product.beginOpenAiSignIn()).resolves.toBeUndefined()
  await expect(product.completeOpenAiSignIn(login.handle)).resolves.toBe(false)
  await expect(product.openAiStatus()).resolves.toEqual({ signedIn: false })
  mock.unary('openaiAccountLogin/signOut', missing)
  await expect(product.signOutOpenAi()).resolves.toBeUndefined()
  const rpc = client.connection.rpc
  const call = rpc.call.bind(rpc)
  const closed = vi.spyOn(rpc, 'call').mockImplementation((channel, endpoint, payload, signal) => {
    if (endpoint.startsWith('openaiAccountLogin/')) throw new Error('Fixture carrier was already disposed')
    return call(channel, endpoint, payload, signal)
  })
  try {
    await expect(product.completeOpenAiSignIn(login.handle)).resolves.toBe(false)
    await expect(product.openAiStatus()).resolves.toEqual({ signedIn: false })
    await expect(product.signOutOpenAi()).resolves.toBeUndefined()
  } finally {
    closed.mockRestore()
  }
}, 60_000)

test('holds product telemetry to the captured account and current consent', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  const subscribeToComponentErrors = vi.spyOn(SlotCore.prototype, 'onEntryError')
  onTestFinished(() => {
    subscribeToComponentErrors.mockRestore()
    vi.unstubAllGlobals()
  })
  authenticated(mock)
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
  mock.unary('verbooAnalytics/desktopIssue', ok(undefined))
  mock.remote.settings.mutate.mockImplementation(async (ns, operations) => {
    const value = Object.fromEntries(operations.flatMap(operation => operation.op === 'set'
      ? [[String(operation.path[0]), operation.value]] : []))
    return ok({ ns, value, schema: null, applies: 'live', autoGenerate: false, secrets: [], revision: 1 })
  })
  const client = await start()
  const product = await verified(client)
  const id = 'fixture-session' as SessionId
  const conversation = client.ctx.uiConversation
  const directories = client.ctx.modelDirectories
  const directory = { productMessageModel: () => undefined } as ReturnType<typeof directories.directoryFor>
  vi.spyOn(directories, 'directoryFor').mockReturnValue(directory)
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'preference_theme_system', 'completed', subject, 3, proof, undefined, undefined,
  ) })
  product.setTheme('dark')
  product.setFontSize('text', 15)
  product.setLocale('pt')
  product.openShortcuts()
  await vi.waitFor(() => {
    expect(product.hooks.preferences.getSnapshot()).toMatchObject({ theme: 'dark', locale: 'pt', fontSizes: { text: 15 } })
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('preference_language_pt', 'completed', subject, 3, proof, undefined, undefined)
  })
  const finish = conversation.beginProductAction('attachment_image')
  mock.remote.verbooAnalytics.feature.mockRejectedValueOnce(new Error('Fixture analytics transport was unavailable'))
  finish('completed')
  finish('failed')
  conversation.reportControlClick(id, 'stop_button')
  const submit = conversation.beginMessageSubmission(id, 'enter', 'queue', true, {
    provider: 'deepseek-account', name: 'verboo/basic', effort: 'high',
  })
  if (submit === undefined) throw new Error('Expected the granted message observation')
  submit()
  const retired = conversation.beginProductAction('attachment_folder')
  const staleMessage = conversation.beginMessageSubmission(id, 'click', 'queue', true)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('attachment_image', 'completed', subject, 3, proof, undefined, undefined)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('stop_button', 'started', subject, 3, proof, undefined, undefined)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('message_queue_enter', 'started', subject, 3, proof,
    { provider: 'verboo', model: 'verboo/basic', effort: 'high' }, undefined)
  const issue = mock.remote.verbooAnalytics.desktopIssue
  const slots: unknown = subscribeToComponentErrors.mock.contexts[0]
  const overlay = client.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'verboo.onboarding')
  if (!(slots instanceof SlotCore) || overlay === undefined) throw new Error('Expected Desktop slot supervision')
  issue.mockRejectedValueOnce(new Error('Fixture diagnostics transport was unavailable'))
  client.ctx.emit('chat/turn-notice-visible', id, {
    kind: 'error', turn: 2, code: undefined, message: 'Stored attachment metadata does not match its reference.',
  })
  client.ctx.emit('chat/turn-notice-visible', id, { kind: 'output-limit', turn: 3 })
  slots.reportEntryError('shell.overlay', overlay, new Error('Private renderer fixture'), { abdicate: false })
  const rendererId: unknown = expect.any(String)
  expect(issue.mock.calls).toEqual([
    [{ kind: 'turn', sessionId: id, turn: 2, reason: 'attachment_metadata_mismatch' }, subject, 3, proof],
    [{ kind: 'turn', sessionId: id, turn: 3, reason: 'output_limit' }, subject, 3, proof],
    [{ kind: 'renderer', id: rendererId, reason: 'renderer_exception' }, subject, 3, proof],
  ])
  mock.unary('verbooAnalytics/status', ok({ ...consent, consent: null }))
  await expect(product.signOut()).resolves.toBe(true)
  client.ctx.emit('chat/turn-notice-visible', id, { kind: 'output-limit', turn: 4 })
  slots.reportEntryError('shell.overlay', overlay, new Error('Private fault after sign-out'), { abdicate: false })
  expect(issue).toHaveBeenCalledTimes(3)
  retired('completed')
  staleMessage?.()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().profile).toBeNull() })
  expect(mock.remote.verbooAnalytics.feature.mock.calls.some(([category, outcome]) => category === 'attachment_folder' && outcome === 'completed')).toBe(false)
  expect(mock.remote.verbooAnalytics.feature.mock.calls.some(([category]) => category === 'message_queue_button')).toBe(false)
}, 60_000)

test('opens a required payment when the Desktop Plans seat confirms a plan change', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  const id = subscription.id as BillingSubscriptionId
  const quoteId = 'fixture-desktop-quote' as BillingQuoteId
  const changeId = 'fixture-desktop-change' as PlanChangeId
  const url = 'https://payments.example.invalid/desktop-change'
  const date = new Date(Date.now() + 60_000).toISOString()
  const quote: PlanChangeQuote = { id: quoteId, subscriptionId: id, targetPlanId: plan.id, interval: 'month', currency: 'USD',
    amountDueNowCents: 200, creditNowCents: 0, nextRenewalAmountCents: 1000, nextRenewalAt: date, effectiveAt: date, expiresAt: date,
    undoesCancellation: false, removesConcurrencyTier: false }
  mock.unary('verboo/quotePlanChange', ok({ ok: true, data: quote }))
    .unary('verboo/confirmPlanChange', ok({ ok: true, data: { id: changeId, status: 'requires_action', effectiveAt: date, url } }))
  const client = await start()
  await verified(client)
  const links = client.ctx.get('externalLinks')!
  vi.spyOn(links, 'begin').mockImplementation(() => {})
  vi.spyOn(links, 'end').mockImplementation(() => {})
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  const billing = page(client, 'verboo.plan') as BillingInjected
  const state = () => billing.hooks.billingPanel.getSnapshot()

  billing.manageSubscription(subscription)
  billing.previewPlanChange(id, plan, false)
  await vi.waitFor(() => { expect(state().changeOffer?.id).toBe(quoteId) })
  expect(open).not.toHaveBeenCalled()
  billing.confirmPlanChange()
  await vi.waitFor(() => { expect(state()).toMatchObject({ busy: false, change: { id: changeId, status: 'requires_action', url } }) })
  expect(mock.remote.verboo.confirmPlanChange).toHaveBeenCalledExactlyOnceWith(quoteId)
  expect(open).toHaveBeenCalledTimes(1)
  expect(open.mock.calls[0]?.[0]).toBe(url)
}, 60_000)

test('closes the native payment form when its verified account signs out', async ({ mock, start }) => {
  const reply = Promise.withResolvers<boolean>()
  const open = vi.fn().mockReturnValue(reply.promise)
  const close = vi.fn(async () => { throw new Error('Fixture native window was already closed') })
  const diagnostic = vi.fn(async () => 'timeout')
  vi.stubGlobal('__VERBOO_DESKTOP__', { openCardSetup: open, closeCardSetup: close, takeStartupDiagnostic: diagnostic })
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  const id = subscription.id as BillingSubscriptionId
  const operation = 'native-fixture-card'
  const setup = { url: 'https://fixture.example.invalid/card', clientSecret: 'fixture-design', publishableKey: 'fixture-design' }
  const labels = { title: 'Update the card', description: 'Billing account', close: 'Close', loading: 'Loading', failed: 'Failed' }
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
    .unary('verboo/startBillingCardUpdate', ok({ ok: true, data: { id: operation, status: 'pending', url: null, embedded: setup } }))
  const client = await start()
  const account = await verified(client)
  const billing = page(client, 'verboo.plan') as BillingInjected
  billing.manageSubscription(subscription)
  billing.updateBillingCard(id, labels)
  await vi.waitFor(() => { expect(open).toHaveBeenCalledWith(expect.objectContaining({ ...setup, operation, labels })) })
  const [request] = mock.remote.verboo.startBillingCardUpdate.mock.calls
  expect(request?.[0]).toBe(id)
  expect(request?.[2]).toBe(true)
  expect(billing.hooks.billingPanel.getSnapshot().cardUpdate).not.toHaveProperty('embedded')
  await expect(account.signOut()).resolves.toBe(true)
  await vi.waitFor(() => { expect(close).toHaveBeenCalledExactlyOnceWith(operation) })
  reply.resolve(true)
  expect(billing.hooks.billingPanel.getSnapshot()).toMatchObject({ selectedSubscription: null, busy: false })
  expect(diagnostic).toHaveBeenCalledOnce()
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('desktop_startup_recovered_timeout', 'completed', subject, 3, proof, undefined, undefined)
}, 60_000)

test('saves and clears the collapsed preference for only the selected project', async ({ mock, start }) => {
  authenticated(mock)
  const client = await start()
  const form = client.ctx.configForms.get('ui-verboo')
  const mutate = vi.spyOn(form, 'mutate').mockResolvedValue(true)
  const seat = client.ctx.slots.entries('sidebar').find(entry => entry.inject !== undefined)
  if (seat?.inject === undefined) throw new Error('Project sidebar registration is missing')
  const injected: object = seat.inject()
  const sidebar = injected as Pick<SidebarProps, 'setProjectExpanded'>
  const workspaceId = 'fixture-workspace' as WorkspaceId

  await expect(sidebar.setProjectExpanded(workspaceId, false)).resolves.toBe(true)
  await expect(sidebar.setProjectExpanded(workspaceId, true)).resolves.toBe(true)
  const path = ['collapsedProjectFolders', workspaceId]
  expect(mutate.mock.calls).toEqual([
    [[{ op: 'set', path, value: true }]],
    [[{ op: 'unset', path }]],
  ])
})

test('keeps a server in the sidebar, and reads what each one uses only for its own account', async ({ mock, start }) => {
  authenticated(mock, 'fixture-grant' as AccountCredentialRevision)
  const reading: ServerUsage = {
    cpu: { percent: 12, cores: 4 }, memory: { usedBytes: 1, totalBytes: 2 }, disk: { usedBytes: 3, totalBytes: 4 },
  }
  mock.unary('verboo/getServerUsage', ok({ ok: true, data: reading }))
    .unary('verboo/getCredits', missing).unary('verboo/getStamina', missing)
  const client = await start()
  const product = await verified(client)
  const mutate = vi.spyOn(client.ctx.configForms.get('ui-verboo'), 'mutate').mockResolvedValue(true)
  const sidebar = client.ctx.slots.entries('sidebar').find(entry => entry.locale === 'verboo')
  if (sidebar?.inject === undefined) throw new Error('Verboo sidebar is missing')
  const seats: object[] = [sidebar.inject(), page(client, 'verboo.servers')]
  for (const seat of seats as ServerPinsInjected[]) {
    await expect(seat.pinServer(shop, true)).resolves.toBe(true)
    await expect(seat.pinServer(shop, false)).resolves.toBe(true)
  }
  const path = ['pinnedServers', shop]
  const once = [[[{ op: 'set', path, value: true }]], [[{ op: 'unset', path }]]]
  expect(mutate.mock.calls).toEqual([...once, ...once])
  mutate.mockRejectedValueOnce(new Error('Fixture settings write was interrupted'))
  await expect((seats as ServerPinsInjected[])[0]!.pinServer(shop, true)).resolves.toBe(false)

  const address = serverUsageAddress(product.hooks.product.getSnapshot(), shop)
  const lifetime = new AbortController()
  onTestFinished(() => { lifetime.abort() })
  client.ctx.resources.pin(address, lifetime.signal)
  const resource = client.ctx.resources.source(address)
  await vi.waitFor(() => { expect(resource.getSnapshot()).toMatchObject({ status: 'live', value: reading }) })
  expect(mock.remote.verboo.getServerUsage).toHaveBeenCalledExactlyOnceWith(shop)
  mock.unary('verboo/getServerUsage', ok({ ok: false, code: 'server_stopped' }))
  product.refreshServerUsage()
  await vi.waitFor(() => { expect(resource.getSnapshot()).toMatchObject({ status: 'failed', value: reading, failure: { details: { reason: 'server_stopped' } } }) })
})

test('streams the account activity to the sidebar panel until its reader closes', async ({ mock, start }) => {
  authenticated(mock)
  const at = new Date().toISOString()
  const frame: SpeedFrame = { at, stale: false, measurement: null, requests: 2 }
  mock.stream('verboo/watchUsageSpeed', openStream([frame]))
  const client = await start()
  const seat = client.ctx.slots.entries('sidebar').find(entry => entry.locale === 'verboo')
  if (seat?.inject === undefined) throw new Error('Verboo sidebar is missing')
  const controller = new AbortController()
  const iterator = (seat.inject() as SidebarProps).usageSpeed(controller.signal)[Symbol.asyncIterator]()
  await expect(iterator.next()).resolves.toEqual({ done: false, value: frame })
  controller.abort()
  await expect(iterator.next()).resolves.toMatchObject({ done: true })
}, 60_000)

test('hands the support link to external navigation and reports a refused handoff', async ({ mock, start }) => {
  authenticated(mock)
  const client = await start()
  const seat = client.ctx.slots.entries('sidebar').find(entry => entry.locale === 'verboo')
  if (seat?.inject === undefined) throw new Error('Verboo sidebar is missing')
  const sidebar = seat.inject() as SidebarProps & ProductInjected
  const open = vi.spyOn(client.ctx.get('externalLinks')!, 'open')
    .mockResolvedValueOnce('window').mockResolvedValueOnce('blocked')
  const url = 'https://verboo.ai/help'
  sidebar.openSupport()
  expect(open).toHaveBeenCalledExactlyOnceWith(url, { notice: false })
  expect(sidebar.hooks.product.getSnapshot().actionFailed).toBeNull()
  sidebar.openSupport()
  await vi.waitFor(() => { expect(sidebar.hooks.product.getSnapshot().actionFailed).toBe('global') })
}, 60_000)

test('measures the first desktop tour once and lets the same account replay it without telemetry', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  const schema = JSON.parse(JSON.stringify(Config.toJSON())) as JsonValue
  let section = { ns: 'ui-verboo', value: Config({}), schema,
    applies: 'live' as const, autoGenerate: false, secrets: [], revision: 1 }
  mock.remote.settings.describe.mockImplementation(async () => ok({ writable: true, hasDocument: true, namespaces: [section] }))
  mock.remote.settings.mutate.mockImplementation(async (ns, operations) => {
    expect(ns).toBe('ui-verboo')
    const changes = Object.fromEntries(operations.flatMap(operation => operation.op === 'set'
      ? [[String(operation.path[0]), operation.value]] : []))
    section = { ...section, value: Config({ ...section.value, ...changes }), revision: section.revision + 1 }
    return ok(section)
  })
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
  const client = await start()
  const product = await verified(client)
  const entry = client.ctx.slots.entries('shell.overlay').find(seat => seat.options.id === 'verboo.first-use')
  if (entry?.inject === undefined) throw new Error('First-use tour registration is missing')
  const injected: object = entry.inject()
  const tour = injected as FirstUseInjected
  await client.ctx.sessions.refresh()
  await vi.waitFor(() => {
    expect(client.ctx.configForms.get('ui-verboo').getSnapshot()).toMatchObject({
      status: 'ready', value: { firstUseTourSeen: false },
    })
    expect(client.ctx.sessions.list.getSnapshot()).toMatchObject({ phase: 'ready', ids: [] })
    expect(product.hooks.product.getSnapshot()).toMatchObject({ view: { status: 'credential-stored' }, profile })
  })
  await vi.waitFor(() => { expect(tour.hooks.firstUse.getSnapshot()).toEqual({ visible: true, measurable: true }) })
  const priorId = 'prior-fixture-conversation' as SessionId
  mock.streams.push('$events', { type: 'emit', event: 'api-session/added', args: [
    { sessionId: priorId, running: false, blank: false, updatedAt: 1, agentAvailable: true },
  ] })
  await vi.waitFor(() => { expect(tour.hooks.firstUse.getSnapshot().visible).toBe(false) })
  mock.streams.push('$events', { type: 'emit', event: 'api-session/removed', args: [priorId] })
  await vi.waitFor(() => { expect(tour.hooks.firstUse.getSnapshot().visible).toBe(true) })
  window.dispatchEvent(new Event('verboo-view-tour'))
  tour.backFirstUse()
  tour.observeFirstUseStep('desktop_first_use_step_project', 'completed')
  tour.observeFirstUse()
  tour.observeFirstUse()
  tour.startFirstUse()
  tour.startFirstUse()
  tour.observeFirstUseStep('desktop_first_use_step_project', 'started')
  tour.observeFirstUseStep('desktop_first_use_step_project', 'started')
  tour.backFirstUse()
  tour.finishFirstUse(true)
  tour.finishFirstUse(true)
  await vi.waitFor(() => { expect(section.value.firstUseTourSeen).toBe(true) })
  expect(mock.remote.settings.mutate).toHaveBeenCalledWith('ui-verboo', [
    { op: 'set', path: ['firstUseTourSeen'], value: true },
  ], expect.any(Number))
  expect(tour.hooks.firstUse.getSnapshot().visible).toBe(false)
  const observations = () => mock.remote.verbooAnalytics.feature.mock.calls.filter(([feature]) => feature.startsWith('desktop_first_use_'))
  const recorded = observations().map(([feature, outcome]) => [feature, outcome])
  expect(recorded).toEqual([['desktop_first_use_guide', 'started'], ['desktop_first_use_task', 'started'],
    ['desktop_first_use_step_project', 'started'], ['desktop_first_use_step_back', 'started'], ['desktop_first_use_task', 'completed']])
  window.dispatchEvent(new Event('verboo-view-tour'))
  expect(tour.hooks.firstUse.getSnapshot()).toEqual({ visible: true, measurable: false })
  tour.startFirstUse()
  tour.observeFirstUseStep('desktop_first_use_step_project', 'completed')
  tour.finishFirstUse(false)
  expect(observations()).toHaveLength(recorded.length)
  expect(tour.hooks.firstUse.getSnapshot().visible).toBe(false)
  await expect(product.signOut()).resolves.toBe(true)
  window.dispatchEvent(new Event('verboo-view-tour'))
  expect(tour.hooks.firstUse.getSnapshot().visible).toBe(false)
}, 60_000)

test('dismisses the first-use guide through the local window even if its preference write is interrupted', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  const schema = JSON.parse(JSON.stringify(Config.toJSON())) as JsonValue
  const settings = { ns: 'ui-verboo', value: Config({}), schema, applies: 'live' as const, autoGenerate: false, secrets: [], revision: 1 }
  mock.unary('settings/describe', ok({ writable: true, hasDocument: true, namespaces: [settings] }))
    .unary('settings/mutate', ok(settings))
    .unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
  const client = await start()
  await verified(client)
  const entry = client.ctx.slots.entries('shell.overlay').find(seat => seat.options.id === 'verboo.first-use')
  if (entry?.inject === undefined) throw new Error('First-use tour registration is missing')
  const injected: object = entry.inject()
  const tour = injected as FirstUseInjected
  await vi.waitFor(() => { expect(tour.hooks.firstUse.getSnapshot()).toEqual({ visible: true, measurable: true }) })
  const form = client.ctx.configForms.get('ui-verboo')
  const save = vi.spyOn(form, 'set').mockRejectedValueOnce(new Error('Fixture settings write was interrupted'))
  tour.finishFirstUse(false)
  await client.flush()
  expect(save).toHaveBeenCalledExactlyOnceWith('firstUseTourSeen', true)
  expect(tour.hooks.firstUse.getSnapshot().visible).toBe(false)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'desktop_first_use_guide', 'cancelled', subject, 3, proof, undefined, undefined,
  )
  expect(mock.remote.verbooAnalytics.feature.mock.calls.some(([feature]) => feature === 'desktop_first_use_task')).toBe(false)
}, 60_000)

test('recovers a trial payment through its original attempt and refreshes plans after confirmation by the server', async ({ mock, start }) => {
  authenticated(mock)
  mock.unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [], catalog: [plan] } }))
  const at = new Date().toISOString()
  const trialId = 'fixture-trial' as TrialId
  const attemptId = 'fixture-trial-attempt' as TrialAttemptId
  const url = 'https://fixture.example.invalid/trial'
  const offer: TrialOffer = { id: 'fixture-trial-quote' as TrialOfferId, planId: plan.id, name: plan.name,
    paymentMethod: 'card', pixAvailable: false, amountMinor: 100, renewalAmountMinor: 1000, currency: 'USD',
    interval: 'month', expiresAt: '2099-01-01T00:00:00Z', card: { brand: 'visa', last4: '4242' }, methods: ['card'] }
  mock.unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: at, trials: [
    { id: trialId, groupId: plan.id, source: 'free_tokens', state: 'ending', tokensRemaining: 25 },
  ] } })).unary('verboo/trialOffer', missing)
    .unary('verboo/confirmTrialOffer', missing)
    .unary('verboo/resumeTrialPayment', missing).unary('verboo/trialPaymentStatus', missing)
  onTestFinished(() => { localStorage.removeItem(`verboo-trial-purchase:${accountId}`) })
  const client = await start()
  await verified(client)
  const entry = client.ctx.slots.entries('shell.overlay').find(seat => seat.options.id === 'verboo.trial')
  if (entry?.inject === undefined) throw new Error('Trial overlay is missing')
  const injected: object = entry.inject()
  const trial = injected as TrialInjected
  const read = () => trial.hooks.trial.getSnapshot()
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  const reserve = vi.spyOn(links, 'begin').mockImplementation(() => {})
  trial.selectTrialGroup(plan.id)
  await vi.waitFor(() => { expect(read().notices[0]?.id).toBe(trialId) })
  trial.showTrial()
  trial.quoteTrial(plan.id)
  await vi.waitFor(() => { expect(read()).toMatchObject({ open: true, error: 'quote' }) })
  mock.unary('verboo/trialOffer', ok({ ok: true, data: offer }))
  trial.quoteTrial(plan.id)
  await vi.waitFor(() => { expect(read().offer).toEqual(offer) })
  reserve.mockImplementationOnce(() => { throw new ExternalNavigationError('Fixture payment window blocked') })
  trial.confirmTrial('card')
  expect(mock.remote.verboo.confirmTrialOffer).not.toHaveBeenCalled()
  trial.confirmTrial('card')
  await vi.waitFor(() => { expect(read()).toMatchObject({ paying: false, error: 'unconfirmed' }) })
  const initialRequest = mock.remote.verboo.confirmTrialOffer.mock.calls[0]?.[2]
  trial.confirmTrial('card')
  expect(mock.remote.verboo.confirmTrialOffer).toHaveBeenCalledOnce()
  mock.unary('verboo/trialPaymentStatus', ok({ ok: true, data: { status: 'failed' } }))
  trial.refreshTrial()
  await vi.waitFor(() => { expect(read()).toMatchObject({ payment: null, error: 'payment' }) })
  expect(mock.remote.verboo.trialPaymentStatus).toHaveBeenCalledWith(initialRequest)
  trial.quoteTrial(plan.id)
  await vi.waitFor(() => { expect(read().offer).toEqual(offer) })
  mock.unary('verboo/confirmTrialOffer', ok({ ok: true, data: { status: 'pending', attemptId, url: null } }))
    .unary('verboo/trialPaymentStatus', missing)
  trial.confirmTrial('card')
  await vi.waitFor(() => { expect(read()).toMatchObject({ paying: false, payment: { attemptId, status: 'pending' } }) })
  expect(mock.remote.verboo.confirmTrialOffer).toHaveBeenLastCalledWith(offer.id, 'card', expect.any(String))
  expect(mock.remote.verboo.confirmTrialOffer.mock.calls[1]?.[2]).not.toBe(initialRequest)
  reserve.mockImplementationOnce(() => { throw new ExternalNavigationError('Fixture payment window blocked') })
  trial.reopenTrial()
  expect(mock.remote.verboo.resumeTrialPayment).not.toHaveBeenCalled()
  trial.reopenTrial()
  await vi.waitFor(() => { expect(read().error).toBe('unconfirmed') })
  mock.unary('verboo/resumeTrialPayment', ok({ ok: true, data: { status: 'requires_action', attemptId, url } }))
  trial.reopenTrial()
  await vi.waitFor(() => { expect(open).toHaveBeenCalledWith(url, { notice: false }) })
  expect(mock.remote.verboo.resumeTrialPayment.mock.calls).toEqual([[attemptId, trialId], [attemptId, trialId]])
  expect(mock.remote.verboo.confirmTrialOffer).toHaveBeenCalledTimes(2)
  trial.closeTrial()
  const before = mock.remote.verboo.getPlans.mock.calls.length
  mock.unary('verboo/trialPaymentStatus', ok({ ok: true, data: { status: 'succeeded' } }))
  trial.refreshTrial()
  await vi.waitFor(() => {
    expect(read()).toMatchObject({ open: false, payment: { status: 'completed' }, error: null })
    expect(mock.remote.verboo.getPlans.mock.calls.length).toBeGreaterThan(before)
  })
  expect(mock.remote.verboo.trialPaymentStatus).toHaveBeenLastCalledWith(attemptId)
  mock.unary('verboo/getTrialStatus', missing)
  trial.refreshTrial()
  await vi.waitFor(() => { expect(read()).toMatchObject({ stale: true, notices: [{ id: trialId }] }) })
}, 60_000)

test('keeps analytics requests attached to the selected subscription, period and stream lifetime', async ({ mock, start }) => {
  authenticated(mock)
  const at = new Date().toISOString()
  const summary: UsageSummary = { timezone: 'UTC', bucket: 'day', reqTotal: 12, tokensInTotal: 34,
    tokensOutTotal: 56, cachedTokens: 7, buckets: [] }
  const speed: SpeedFrame = { at, stale: false, measurement: { at, value: 42, quality: 'measured', partial: false, previous: false }, requests: 2 }
  const activity = [{ date: at.slice(0, 10), count: 12 }]
  mock.unary('verboo/getUsageSubscriptions', ok({ ok: true, data: [subscription] }))
    .unary('verboo/getUsageSummary', ok({ ok: true, data: summary }))
    .unary('verboo/getUsageActivity', ok({ ok: true, data: activity }))
    .stream('verboo/watchUsageSpeed', openStream([speed]))
  const client = await start()
  await verified(client)
  const analytics = page(client, 'verboo.analytics') as AnalyticsActions
  const controller = new AbortController()
  const signal = controller.signal
  const iterator = analytics.speed(signal)[Symbol.asyncIterator]()
  try {
    await expect(analytics.subscriptions(signal)).resolves.toEqual({ ok: true, data: [subscription] })
    await expect(analytics.summary('7d', plan.id, signal)).resolves.toEqual({ ok: true, data: summary })
    await expect(analytics.activity(signal)).resolves.toEqual({ ok: true, data: activity })
    await expect(iterator.next()).resolves.toEqual({ done: false, value: speed })
    expect(mock.remote.verboo.getUsageSummary).toHaveBeenCalledWith('7d', plan.id)
    mock.unary('verboo/getUsageSubscriptions', missing).unary('verboo/getUsageSummary', missing).unary('verboo/getUsageActivity', missing)
    for (const read of [analytics.subscriptions(signal), analytics.summary('24h', null, signal), analytics.activity(signal)]) {
      await expect(read).resolves.toEqual({ ok: false, code: 'request_failed' })
    }
  } finally {
    controller.abort()
    await expect(iterator.next()).resolves.toMatchObject({ done: true })
    await iterator.return?.()
  }
}, 60_000)

test('commands servers, rereads them and opens the official page', async ({ mock, start }) => {
  authenticated(mock)
  mock.unary('verboo/controlServer', ok({ ok: true, data: null }))
    .unary('verboo/serversURL', ok('https://code.verboo.ai/dashboard/vps'))
  const client = await start()
  const product = await verified(client)
  const servers = page(client, 'verboo.servers') as ServersActions
  const server = { id: '00000000-0000-4000-8000-000000000701', name: 'Loja' } as CloudServer
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().servers).toMatchObject({ enabled: true }) })
  const reads = mock.log.calls('verboo/getServers').length
  await expect(servers.controlServer(server, 'stop')).resolves.toBe(true)
  await expect(servers.controlServer(server, 'reinstall')).resolves.toBe(true)
  expect(mock.remote.verboo.controlServer.mock.calls.map(call => call.slice(0, 3)))
    .toEqual([[server.id, 'stop', null], [server.id, 'reinstall', 'Loja']])
  mock.unary('verboo/renameServer', ok({ ok: true, data: null }))
  await expect(servers.renameServer(server, 'Loja nova')).resolves.toBe(true)
  expect(mock.remote.verboo.renameServer).toHaveBeenCalledExactlyOnceWith(server.id, 'Loja nova')
  mock.unary('verboo/renameServer', missing)
  await expect(servers.renameServer(server, 'Loja')).resolves.toBe(false)
  mock.unary('verboo/setServerNotices', ok({ ok: true, data: null }))
  await expect(servers.setServerNotices(server, false)).resolves.toBe(true)
  expect(mock.remote.verboo.setServerNotices).toHaveBeenCalledExactlyOnceWith(server.id, false)
  mock.unary('verboo/setServerNotices', missing)
  await expect(servers.setServerNotices(server, true)).resolves.toBe(false)
  servers.loadServers()
  expect(mock.log.calls('verboo/getServers')).toHaveLength(reads + 7)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  servers.openServersSite()
  await vi.waitFor(() => { expect(open).toHaveBeenCalledWith('https://code.verboo.ai/dashboard/vps', { notice: false }) })
  mock.unary('verboo/controlServer', missing).unary('verboo/serversURL', missing).unary('verboo/getServers', missing)
  await expect(servers.controlServer(server, 'start')).resolves.toBe(false)
  expect(product.hooks.product.getSnapshot()).toMatchObject({ servers: { enabled: true }, serversFailed: true })
  servers.openServersSite()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().actionFailed).toBe('global') })
}, 60_000)

const talk = 'fixture-talk' as SessionId
const helper = 'fixture-helper' as SessionId
const loose = 'fixture-loose' as SessionId
const works = (change: Partial<CloudPlaces> = {}): CloudPlaces =>
  ({ available: true, projects: [], servers: [{ id: shop, state: 'ready' }], absence: null, ...change })

/** A desktop window with a project conversation, its subagent, a project and a conversation of their own, and one running server. */
async function cloudWindow({ mock, start }: { mock: RemoteMock; start: () => Promise<TestClient> }) {
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Reflect.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
    onTestFinished(() => { Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect') })
  }
  vi.stubGlobal('__VERBOO_DESKTOP__', { titlebar: 'native' })
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  const date = new Date().toISOString()
  const project: WorkspaceView = { workspaceId: 'fixture-site' as WorkspaceId, title: 'Site', path: placeOf().path, sessionIds: [talk],
    createdAt: date, updatedAt: date }
  const empty: WorkspaceView = { ...project, workspaceId: 'fixture-empty' as WorkspaceId, title: 'Empty', path: '/work/empty', sessionIds: [] }
  const row = { updatedAt: 1, running: false, blank: true, agentAvailable: true }
  mock.load(sessionWorld)
    .unary('verboo/getServers', ok({ ok: true, data: { enabled: true, canBuy: false, waiting: 0, servers: [server(shop, 'Shop')] } }))
    .unary('session/list', ok({ items: [
      { ...row, sessionId: talk }, { ...row, sessionId: helper, origin: 'subagent', parentSessionId: talk }, { ...row, sessionId: loose },
    ] }))
    .stream('session/follow', followScript(ok({ cursor: -1, records: [], hasMore: false,
      projections: { asOfSeq: -1, values: { modelSelection: { next: null } } } })))
    .stream('workspace/follow', openStream([{ type: 'baseline', value: { items: [project, empty],
      archivedSessionIds: [], pinnedSessionIds: [] } }]))
    .stream('verboo/watchCloud', openStream([works()]))
    .unary('commands/list', ok([])).unary('skills/list', ok([])).stream('job/list', openStream([]))
    .unary('session/create', ok({ sessionId: talk, reused: true })).unary('verboo/switchCloud', ok({ outcome: 'done' }))
  const client = await start()
  const product = await verified(client)
  const panes = page(client, 'conversation') as PanesInjected
  const show = (id: SessionId) => { panes.selectConversation(panes.hooks.panes.getSnapshot().layout.focused, id) }
  const overlay = client.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'verboo.cloud')
  if (overlay?.inject === undefined) throw new Error('The cloud dialog is missing')
  const injected: object = overlay.inject()
  const t = client.ctx.locale.bind('verboo')
  const inside = (selector: string) => {
    const found = document.querySelector<HTMLElement>(selector)
    if (found === null) throw new Error(`Missing ${selector}`)
    return within(found)
  }
  const button = (label: string, title = 'Site') => vi.waitFor(() =>
    inside('#verboo-desktop-context').getByRole('button', { name: `${label}: ${title}` }), 5_000)
  /** Open the menu of a project and choose its cloud action. */
  const turn = async (label: string, title = 'Site') => {
    const menu = await button(t('projectActions'), title)
    await vi.waitFor(() => {
      if (screen.queryByRole('menu') === null) fireEvent.click(menu)
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: label }))
    }, 5_000)
  }
  show(talk)
  fireEvent.click(await vi.waitFor(() => inside('[data-verboo-window-bar]').getByRole('button', { name: t('expand') }), 5_000))
  await button(t('projectActions'))
  return { client, product, show, t, button, turn, answers: () => inside('[role="dialog"]'), dialog: injected as CloudDialogInjected }
}

test('takes a project to the cloud with its focused conversation, and offers it while a server is active', async ({ mock, start }) => {
  const { client, show, t, button, turn } = await cloudWindow({ mock, start })
  // The browser of the server shows sites the language and the time of this computer.
  expect(mock.log.streams('verboo/watchCloud')[0]?.args[0]).toEqual({
    languages: navigator.languages, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })
  const destinations = () => mock.remote.verboo.switchCloud.mock.calls.map(call => call.slice(0, 4))
  expect((await button(t('cloudTurnOn'))).dataset.verbooCloud).toBe('off')
  await turn(t('cloudTurnOn'))
  await vi.waitFor(() => { expect(destinations()).toEqual([[site.path, talk, shop, {}]]) })
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf({ away: true })], servers: [{ id: shop, state: 'server_stopped' }] }))
  expect((await button(t('cloudStopped'))).dataset.verbooCloud).toBe('lost')

  show(helper)
  await turn(t('cloudTurnOff'))
  await vi.waitFor(() => { expect(destinations()).toEqual([[site.path, talk, shop, {}], [site.path, talk, null, {}]]) })
  mock.streams.push('verboo/watchCloud', works())
  show(loose)
  fireEvent.click(await button(t('cloudTurnOn'), 'Empty'))
  await turn(t('cloudTurnOn'))
  await vi.waitFor(() => { expect(destinations().slice(2)).toEqual([['/work/empty', null, shop, {}], [site.path, null, shop, {}]]) })

  mock.unary('verboo/getServers', ok({ ok: true, data: { enabled: false, canBuy: false, waiting: 0, servers: [server(shop, 'Shop')] } }))
  ;(page(client, 'verboo.servers') as ServersActions).loadServers()
  fireEvent.click(await button(t('projectActions')))
  await vi.waitFor(() => { expect(screen.queryByRole('menuitem', { name: t('cloudTurnOn') })).toBeNull() })
  expect(screen.getByRole('menuitem', { name: t('renameProject') })).toBeTruthy()
}, 60_000)

/** The window of {@link cloudWindow}, whose stored settings say whether the tip about the cloud was closed before. */
function tipWindow(tools: { mock: RemoteMock; start: () => Promise<TestClient> }, cloudTipDismissed: boolean) {
  const schema = JSON.parse(JSON.stringify(Config.toJSON())) as JsonValue
  const settings = { ns: 'ui-verboo', value: Config({ cloudTipDismissed }), schema, applies: 'live' as const,
    autoGenerate: false, secrets: [], revision: 1 }
  tools.mock.unary('settings/describe', ok({ writable: true, hasDocument: true, namespaces: [settings] }))
    .unary('settings/mutate', ok(settings)).unary('schedule/catalog', ok([]))
  return cloudWindow(tools)
}

test('remembers what the user already saw, and reaches the server for what other pages ask of it', async ({ mock, start }) => {
  mock.unary('verboo/seenInCloud', ok(null)).unary('verboo/taskAddress', ok({ state: 'closed' })).unary('verboo/serverMcp', ok([]))
  const { client, product, show, t } = await cloudWindow({ mock, start })
  const seen = () => mock.remote.verboo.seenInCloud.mock.calls.map(([id]) => id)
  const missed = (...ids: SessionId[]) => works({ absence: { since: '2027-01-01T08:00:00Z',
    conversations: ids.map(id => ({ id, state: 'finished', at: '2027-01-01T09:00:00Z' })) } })
  // The conversation in front of the user needs no reminder, and one that was opened later needs none any more.
  mock.streams.push('verboo/watchCloud', missed(talk, loose))
  await vi.waitFor(() => { expect(new Set(seen())).toEqual(new Set([talk])) })
  show(loose)
  await vi.waitFor(() => { expect(new Set(seen())).toEqual(new Set([talk, loose])) })
  fireEvent.click(within(screen.getByRole('region', { name: t('cloudAway') })).getByRole('button', { name: t('close') }))
  expect(seen().at(-1)).toBeNull()

  const { signal } = new AbortController()
  const addresses = client.ctx.get('scheduleAddresses')!
  const task = 'fixture-task' as Parameters<typeof addresses.request>[0]
  expect(addresses.offered()).toBe(true)
  await expect(addresses.request(task, 'read', signal)).resolves.toEqual({ state: 'closed' })
  expect(mock.remote.verboo.taskAddress.mock.calls[0]?.slice(0, 2)).toEqual([task, 'read'])
  mock.unary('verboo/taskAddress', missing)
  await expect(addresses.request(task, 'open', signal)).resolves.toEqual({ state: 'failed' })
  mock.remote.verboo.taskAddress.mockRejectedValueOnce(new Error('Fixture connection was lost'))
  await expect(addresses.request(task, 'open', signal)).resolves.toEqual({ state: 'failed' })

  const states = [{ server: shop, name: 'Shop', states: [{ name: 'docs', state: 'ready' as const }] }]
  mock.unary('verboo/serverMcp', ok(states))
  await expect(product.serverMcp(signal)).resolves.toEqual(states)
  mock.unary('verboo/serverMcp', missing)
  await expect(product.serverMcp(signal)).resolves.toEqual([])
}, 60_000)

test('tells how to use the cloud while no project does, until the tip is closed, even if that cannot be saved', async ({ mock, start }) => {
  const { client, t, button, turn } = await tipWindow({ mock, start }, false)
  const tip = () => document.querySelector<HTMLElement>('#verboo-desktop-context [data-verboo-cloud-tip]')
  const shown = async () => {
    await vi.waitFor(() => { expect(tip()).not.toBeNull() }, 5_000)
    return within(tip()!)
  }
  await shown()
  await turn(t('cloudTurnOn'))
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf({ away: true })] }))
  await button(t('cloudOn'))
  expect(tip()).toBeNull()
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf()] }))

  const close = (await shown()).getByRole('button', { name: t('close') })
  const save = vi.spyOn(client.ctx.configForms.get('ui-verboo'), 'set').mockRejectedValueOnce(new Error('Fixture settings write was interrupted'))
  fireEvent.click(close)
  await vi.waitFor(() => { expect(tip()).toBeNull() })
  expect(save).toHaveBeenCalledExactlyOnceWith('cloudTipDismissed', true)
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf({ away: true })] }))
  await button(t('cloudOn'))
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf()] }))
  await button(t('cloudTurnOn'))
  expect(tip()).toBeNull()
}, 60_000)

test('keeps the tip about the cloud closed in the next windows', async ({ mock, start }) => {
  const { client, t, button } = await tipWindow({ mock, start }, true)
  await button(t('cloudTurnOn'))
  await vi.waitFor(() => { expect(client.ctx.configForms.get('ui-verboo').getSnapshot().status).toBe('ready') })
  await client.flush()
  expect(document.querySelector('[data-verboo-cloud-tip]')).toBeNull()
}, 60_000)

testBindings('stops following the cloud when the product is unloaded', async ({ mock, start }) => {
  const client = await start()
  const dialogs = () => client.ctx.slots.entries('shell.overlay').filter(entry => entry.options.id === 'verboo.cloud')
  await mock.streams.opened('verboo/watchCloud', 1)
  expect(dialogs()).toHaveLength(1)
  await client.unload('@deepseek-ai/dsh-client-ui-verboo')
  await vi.waitFor(() => { expect(mock.log.streams('verboo/watchCloud').map(stream => stream.state)).toEqual(['cancelled']) })
  expect(dialogs()).toEqual([])
}, 60_000)

test('keeps the window working when the cloud state can no longer be followed', async ({ mock, start }) => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => { report.mockRestore() })
  const { product, t, button, turn } = await cloudWindow({ mock, start })
  mock.unary('verboo/switchCloud', ok({ outcome: 'working' }))
  mock.streams.end('verboo/watchCloud')
  await vi.waitFor(() => {
    expect(report).toHaveBeenCalledWith('Verboo: the cloud state could not be followed',
      expect.objectContaining({ message: 'cloud_stream_ended' }))
  })
  await turn(t('cloudTurnOn'))
  await button(t('cloudWaiting'))
  await expect(product.signOut()).resolves.toBe(true)
  await vi.waitFor(() => { expect(document.querySelector('[data-verboo-cloud]')).toBeNull() })
}, 60_000)

test('continues what an earlier window began, also in a project that this one does not list', async ({ mock, start }) => {
  const { dialog } = await cloudWindow({ mock, start })
  const asked = () => dialog.hooks.cloud.getSnapshot().asked?.project
  mock.unary('verboo/switchCloud', ok({ outcome: 'files', reason: 'full' }))
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf({ going: true }), placeOf({ path: '/work/elsewhere', going: true })] }))
  await vi.waitFor(() => { expect(asked()).toEqual({ path: site.path, sessionId: null, title: 'Site' }) })
  expect(mock.remote.verboo.switchCloud.mock.calls.map(call => call.slice(0, 4))).toEqual([[site.path, null, shop, {}], ['/work/elsewhere', null, shop, {}]])
  dialog.dismissCloud()
  expect(asked()).toEqual({ path: '/work/elsewhere', sessionId: null, title: '/work/elsewhere' })
}, 60_000)

test('carries every cloud decision to the Host and reports the ones it could not carry out', async ({ mock, start }) => {
  const { dialog, t, button, turn, answers } = await cloudWindow({ mock, start })
  const cloud = dialog.hooks.cloud
  const question = () => cloud.getSnapshot().asked?.question
  const failed = { kind: 'failed', server: shop }
  const lost = new Error('Fixture transport closed')

  mock.unary('verboo/switchCloud', missing)
  await turn(t('cloudTurnOn'))
  await vi.waitFor(() => { expect(question()).toEqual(failed) })
  mock.remote.verboo.switchCloud.mockRejectedValueOnce(lost)
  dialog.decideCloud(shop, { take: true })
  await vi.waitFor(() => { expect(question()).toEqual(failed) })
  expect(mock.remote.verboo.switchCloud).toHaveBeenLastCalledWith(site.path, talk, shop, { take: true })

  mock.unary('verboo/switchCloud', ok({ outcome: 'unreachable', server: shop, state: 'server_stopped' }))
    .unary('verboo/controlServer', ok({ ok: false, code: 'request_failed' }))
  for (const refuse of [
    () => {},
    () => { mock.unary('verboo/controlServer', missing) },
    () => { mock.remote.verboo.controlServer.mockRejectedValueOnce(lost) },
  ]) {
    refuse()
    mock.remote.verboo.controlServer.mockClear()
    dialog.decideCloud(shop)
    await vi.waitFor(() => { expect(question()).toEqual(failed) })
    expect(mock.remote.verboo.controlServer).toHaveBeenCalledExactlyOnceWith(shop, 'start', null)
  }
  mock.unary('verboo/controlServer', ok({ ok: true, data: null }))
  dialog.decideCloud(shop)
  await vi.waitFor(() => { expect(mock.remote.verboo.controlServer).toHaveBeenCalledTimes(2) })
  mock.unary('verboo/switchCloud', ok({ outcome: 'working' })).unary('verboo/abandonCloud', ok(undefined))
  fireEvent.click(await button(t('cloudWaiting')))
  fireEvent.click(await vi.waitFor(() => answers().getByRole('button', { name: t('cloudCancel') })))
  await button(t('cloudTurnOn'))
  expect(mock.remote.verboo.abandonCloud).toHaveBeenCalledExactlyOnceWith(placeOf().path)
  expect(cloud.getSnapshot()).toMatchObject({ change: null, asked: null })

  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf({ files: filesOf({ state: 'emptied',
    conflicts: [{ path: 'a.ts', computer: 'changed', server: 'changed' }] }) })] }))
  fireEvent.click(await button(t('cloudAttention', { count: 2 })))
  mock.unary('verboo/restoreCloudFiles', ok(true)).unary('verboo/allowCloudSecrets', ok(true)).unary('verboo/resolveCloudConflict', missing)
  fireEvent.click(await vi.waitFor(() => answers().getByRole('button', { name: t('cloudRestore') })))
  await vi.waitFor(() => { expect(mock.remote.verboo.restoreCloudFiles).toHaveBeenCalledExactlyOnceWith(placeOf().path) })
  fireEvent.click(answers().getByRole('switch', { name: t('cloudSecrets') }))
  await vi.waitFor(() => { expect(mock.remote.verboo.allowCloudSecrets).toHaveBeenCalledExactlyOnceWith(placeOf().path, true) })
  expect(question()).toEqual({ kind: 'details' })
  mock.unary('verboo/restoreCloudFiles', missing).unary('verboo/allowCloudSecrets', missing)
  for (const command of [
    () => dialog.resolveCloudConflict('a.ts', 'both'), () => dialog.restoreCloudFiles(), () => dialog.allowCloudSecrets(false),
  ]) {
    dialog.dismissCloud()
    fireEvent.click(await button(t('cloudAttention', { count: 2 })))
    await command()
    expect(question()).toEqual({ kind: 'details', failed: true })
  }
  expect(answers().getByRole('alert').textContent).toBe(t('cloudCommandFailed'))
}, 60_000)

test('writes the request to join a conflict in the project conversation, also from its subagent', async ({ mock, start }) => {
  const { client, show, t, button, answers, dialog } = await cloudWindow({ mock, start })
  const { sessions, uiWorkspace } = client.ctx
  mock.unary('verboo/resolveCloudConflict', ok(['a (1).ts', 'a (2).ts']))
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf({
    files: filesOf({ conflicts: [{ path: 'a.ts', computer: 'changed', server: 'changed' }] }) })] }))
  show(helper)
  const join = async () => {
    fireEvent.click(await button(t('cloudAttention', { count: 1 })))
    fireEvent.click(await vi.waitFor(() => answers().getByRole('button', { name: t('cloudJoin') })))
  }
  const refused = () => vi.waitFor(() => { expect(answers().getByRole('alert').textContent).toBe(t('cloudCommandFailed')) })
  const closed = vi.spyOn(uiWorkspace, 'openSession')
    .mockImplementationOnce(() => { vi.spyOn(sessions, 'scope').mockReturnValueOnce(undefined) })
  await join()
  await refused()
  expect(closed).toHaveBeenCalledExactlyOnceWith(talk)
  dialog.dismissCloud()

  await join()
  await vi.waitFor(() => { expect(document.querySelector('[role="dialog"]')).toBeNull() })
  const scope = sessions.scope(talk)
  if (scope === undefined) throw new Error('The project conversation was not opened')
  const conversations = client.ctx.get('conversation')!
  const input = conversations.input.for(scope)
  const request = t('cloudJoinPrompt', { file: 'a.ts', copy: 'a (1).ts, a (2).ts' })
  expect(input.state.getSnapshot().draft).toBe(request)
  expect(mock.remote.verboo.resolveCloudConflict).toHaveBeenLastCalledWith(placeOf().path, 'a.ts', 'both')

  const focus = vi.spyOn(input, 'focus').mockImplementation(() => {})
  vi.spyOn(conversations.input, 'requestDraftInitialization').mockReturnValueOnce('blocked')
  await join()
  await refused()
  expect(focus).not.toHaveBeenCalled()
  dialog.dismissCloud()
  await join()
  await vi.waitFor(() => { expect(focus).toHaveBeenCalledOnce() })
  expect(input.state.getSnapshot().draft).toContain(`${request}\n`)
  expect(mock.remote.session.prompt).not.toHaveBeenCalled()
  await client.unload('@deepseek-ai/dsh-client-ui-conversation')
}, 60_000)

test('writes the request to join a conflict in a new conversation when none of the project is open', async ({ mock, start }) => {
  const { client, show, t, button, answers, dialog } = await cloudWindow({ mock, start })
  const { sessions, uiWorkspace } = client.ctx
  const conflicts = [{ path: 'b.ts', computer: 'changed', server: 'changed' }] as const
  mock.unary('verboo/resolveCloudConflict', ok(['b (1).ts']))
  mock.streams.push('verboo/watchCloud', works({ projects: [
    placeOf({ files: filesOf({ conflicts }) }), placeOf({ path: '/work/elsewhere', files: filesOf({ conflicts }) }),
  ] }))
  show(loose)
  const join = async () => { fireEvent.click(await vi.waitFor(() => answers().getByRole('button', { name: t('cloudJoin') }))) }
  const refused = () => vi.waitFor(() => { expect(answers().getByRole('alert').textContent).toBe(t('cloudCommandFailed')) })
  const attention = t('cloudAttention', { count: 1 })
  const opened = vi.spyOn(uiWorkspace, 'openWorkspace').mockRejectedValueOnce(new Error('Fixture creation refused')).mockResolvedValueOnce()
  for (let attempt = 0; attempt < 2; attempt++) {
    fireEvent.click(await button(attention))
    await join()
    await refused()
    dialog.dismissCloud()
  }
  fireEvent.click(await button(attention))
  await join()
  await vi.waitFor(() => { expect(document.querySelector('[role="dialog"]')).toBeNull() })
  expect(opened.mock.calls.map(([id]) => id)).toEqual(Array(3).fill('fixture-site'))
  const scope = sessions.scope(talk)
  if (scope === undefined) throw new Error('No conversation of the project was opened')
  expect(client.ctx.get('conversation')!.input.for(scope).state.getSnapshot().draft)
    .toContain(t('cloudJoinPrompt', { file: 'b.ts', copy: 'b (1).ts' }))
  await client.unload('@deepseek-ai/dsh-client-ui-conversation')
}, 60_000)

test('reports a conflict of a project that left the list while its details were open', async ({ mock, start }) => {
  const { client, t, button, answers } = await cloudWindow({ mock, start })
  mock.unary('verboo/resolveCloudConflict', ok(['a (1).ts']))
  mock.streams.push('verboo/watchCloud', works({ projects: [placeOf({ path: '/work/empty',
    files: filesOf({ conflicts: [{ path: 'a.ts', computer: 'changed', server: 'changed' }] }) })] }))
  fireEvent.click(await button(t('cloudAttention', { count: 1 }), 'Empty'))
  const joining = await vi.waitFor(() => answers().getByRole('button', { name: t('cloudJoin') }))
  mock.streams.push('workspace/follow', { type: 'remove', workspaceId: 'fixture-empty' as WorkspaceId })
  await vi.waitFor(() => { expect(client.ctx.workspaces.list.getSnapshot().items).toHaveLength(1) })
  fireEvent.click(joining)
  await vi.waitFor(() => { expect(answers().getByRole('alert').textContent).toBe(t('cloudCommandFailed')) })
}, 60_000)

test('publishes allowance and usage refresh only to the current account resource readers', async ({ mock, start }) => {
  authenticated(mock, 'fixture-grant' as AccountCredentialRevision)
  mock.unary('verboo/getStamina', missing).unary('verboo/getUsageWindows', missing).unary('llmOpenaiAccount/usage', missing)
    .unary('verboo/getCredits', missing)
  const client = await start()
  const product = await verified(client)
  const state = product.hooks.product.getSnapshot()
  const plans = page(client, 'verboo.plan') as PlanUsageActions & CreditsInjected
  const resources = [
    { address: staminaAddress(state), refresh: () => { product.refreshStamina() }, request: 'verboo/getStamina' },
    { address: usageWindowsAddress(state), refresh: () => { plans.refreshUsageWindows() }, request: 'verboo/getUsageWindows' },
    { address: creditsAddress(state), refresh: () => { plans.refreshCredits() }, request: 'verboo/getCredits' },
    { address: subscriptionUsageAddress(state), refresh: () => { product.refreshSubscriptionUsage() }, request: 'llmOpenaiAccount/usage' },
  ]
  const lifetime = new AbortController()
  try {
    for (const resource of resources) {
      expect(resource.address).toContain(state.profile?.id)
      client.ctx.resources.pin(resource.address, lifetime.signal)
    }
    await vi.waitFor(() => {
      for (const resource of resources) expect(client.ctx.resources.source(resource.address).getSnapshot().status).toBe('failed')
    })
    const allowance = { groupId: plan.id, groupName: plan.name, limited: true, blocked: false, availableAt: null, accountingPending: false,
      windows: [], asOf: new Date().toISOString() }
    mock.unary('verboo/getUsageWindows', ok({ ok: true, data: [allowance] }))
    const counts = resources.map(resource => mock.log.calls(resource.request).length)
    for (const resource of resources) resource.refresh()
    await vi.waitFor(() => {
      for (const [index, resource] of resources.entries())
        expect(mock.log.calls(resource.request).length).toBeGreaterThan(counts[index]!)
      expect(client.ctx.resources.source(usageWindowsAddress(state)).getSnapshot()).toMatchObject({
        value: [allowance],
      })
    })
    await expect(product.signOut()).resolves.toBe(true)
    const retired = resources.map(resource => mock.log.calls(resource.request).length)
    for (const resource of resources) resource.refresh()
    expect(resources.map(resource => mock.log.calls(resource.request).length)).toEqual(retired)
  } finally {
    lifetime.abort()
  }
}, 60_000)

test('adds credits from the product and refreshes the balance after the payment and when a paid turn stops', async ({ mock, start }) => {
  authenticated(mock, 'fixture-grant' as AccountCredentialRevision)
  const id = '00000000-0000-4000-8000-000000000801' as CreditTopupId
  const url = 'https://checkout.stripe.com/c/pay/fixture'
  const wallet = { balanceUsd: '0.000000000', topup: { presetsUsd: [10, 25], suggestedUsd: 25 } }
  mock.unary('verboo/getCredits', ok({ ok: true, data: wallet }))
    .unary('verboo/startCreditTopup', ok({ ok: false, code: 'terms_required' }))
    .unary('verboo/getCreditTopup', ok({ ok: true, data: { id, status: 'pending' } }))
    .unary('verboo/billingTermsURL', ok({ ok: true, data: 'https://code.verboo.ai/terms' }))
    .unary('verboo/getStamina', missing).unary('verboo/getUsageWindows', missing).unary('llmOpenaiAccount/usage', missing)
  const client = await start()
  const product = await verified(client)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  const plans = page(client, 'verboo.plan') as CreditsInjected
  const phase = () => plans.hooks.creditTopup.getSnapshot().phase
  const reads = () => mock.log.calls('verboo/getCredits').length
  const lifetime = new AbortController()
  onTestFinished(() => { lifetime.abort() })
  const address = creditsAddress(product.hooks.product.getSnapshot())
  client.ctx.resources.pin(address, lifetime.signal)
  await vi.waitFor(() => { expect(client.ctx.resources.source(address).getSnapshot()).toMatchObject({ value: wallet }) })

  plans.startCreditTopup(25)
  await vi.waitFor(() => { expect(phase()).toBe('terms') })
  plans.openCreditTerms()
  await vi.waitFor(() => { expect(open).toHaveBeenLastCalledWith('https://code.verboo.ai/terms', { notice: false }) })
  plans.acknowledgeCreditTopup()
  expect(phase()).toBe('terms')
  plans.dismissCreditTopup()
  expect(phase()).toBe('idle')

  mock.unary('verboo/startCreditTopup', ok({ ok: true, data: { id, status: 'pending', url } }))
  open.mockRejectedValueOnce(new Error('Fixture browser is unavailable'))
  plans.startCreditTopup(25)
  await vi.waitFor(() => { expect(phase()).toBe('waiting') })
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().navigationFailed).toBe(true) })
  plans.reopenCreditTopup()
  await vi.waitFor(() => { expect(open).toHaveBeenLastCalledWith(url, { notice: false }) })
  expect(mock.remote.verboo.startCreditTopup).toHaveBeenLastCalledWith(25)

  // Returning from the payment page reads the top-up without waiting for the next interval.
  const before = reads()
  const initialized = mock.log.calls('session/initializeDefaultModel').length
  mock.unary('verboo/getCreditTopup', ok({ ok: true, data: { id, status: 'paid' } }))
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  window.dispatchEvent(new Event('focus'))
  expect(mock.log.calls('verboo/getCreditTopup')).toHaveLength(0)
  visibility.mockRestore()
  window.dispatchEvent(new Event('focus'))
  await vi.waitFor(() => { expect(phase()).toBe('paid') })
  await vi.waitFor(() => { expect(reads()).toBeGreaterThan(before) })
  expect(mock.log.calls('session/initializeDefaultModel').length).toBeGreaterThan(initialized)
  const manual = reads()
  plans.refreshCredits()
  await vi.waitFor(() => { expect(reads()).toBeGreaterThan(manual) })

  const id2 = 'fixture-paid-conversation' as SessionId
  const current = { provider: 'deepseek-account', model: 'max/flash' }
  const directory = { store: { getSnapshot: () => ({ current }) } } as ReturnType<typeof client.ctx.modelDirectories.directoryFor>
  vi.spyOn(client.ctx.modelDirectories, 'directoryFor').mockReturnValue(directory)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  const status = async (running: boolean) => {
    mock.streams.push('$events', { type: 'emit', event: 'api-session/status', args: [id2, running] })
    await mock.streams.drained('$events')
    await vi.advanceTimersByTimeAsync(30_000)
  }
  const readsDuring = async (running: boolean) => {
    const before = reads()
    await status(running)
    return reads() - before
  }
  // The wallet poller may also read in the same interval; a paid turn that stops adds two reads of its own.
  const polled = await readsDuring(false)
  current.provider = 'verboo-credits'
  expect(await readsDuring(true)).toBe(polled)
  expect(await readsDuring(false)).toBe(polled + 2)
}, 60_000)

test('routes the first desktop draft, plugin command and model selection through their owning conversation', async ({ mock, start }) => {
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Reflect.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
    onTestFinished(() => { Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect') })
  }
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  const id = 'fixture-desktop-conversation' as SessionId
  const workspaceId = 'fixture-desktop-project' as WorkspaceId
  const date = new Date().toISOString()
  const workspace: WorkspaceView = { workspaceId, title: 'Fixture project', path: '/fixture/project', sessionIds: [id],
    createdAt: date, updatedAt: date }
  const provider = 'deepseek-account'
  const inherited = { provider, model: 'fixture/basic' }
  const chosen = { provider, model: 'fixture/pro' }
  const trialBalance = {
    groupId: plan.id, subscriptionId: 'completed-fixture-trial' as TrialId, tokenLimit: 100, tokensRemaining: 80,
    accountingBlocked: false, exhausted: false,
  }
  const trialNotices = [
    { id: 'routed-fixture-trial', groupId: plan.id, source: 'trial', state: 'ending' },
    { id: 'unrelated-fixture-trial', groupId: 'other-group', source: 'trial', state: 'ending' },
  ]
  mock.load(sessionWorld)
    .unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [], catalog: [{ ...plan, slug: 'fixture' }] } }))
    .unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: date, trials: trialNotices, freeTokenBalance: trialBalance } }))
    .unary('session/list', ok({ items: [{ sessionId: id, updatedAt: 1, running: false, blank: true, agentAvailable: true }] }))
    .unary('session/create', ok({ sessionId: id, reused: true }))
    .stream('session/follow', followScript(ok({ cursor: -1, records: [], hasMore: false,
      projections: { asOfSeq: -1, values: { modelSelection: { next: null } } } })))
    .stream('workspace/follow', openStream([{ type: 'baseline', value: { items: [workspace],
      archivedSessionIds: [], pinnedSessionIds: [] } }]))
    .unary('commands/list', ok([])).unary('skills/list', ok([]))
    .stream('job/list', openStream([]))
    .unary('verboo/pluginCatalog', ok([])).unary('verboo/listPlugins', ok({ ok: true, value: [] }))
    .unary('session/modelCatalog', ok({ default: inherited, routableProviders: [provider], failures: [],
      groups: [{ id: provider, name: 'Verboo', models: [{ id: inherited.model, name: 'Basic' }, { id: chosen.model, name: 'Pro' }] }] }))
    .unary('session/selectModel', ok({ selected: chosen })).unary('verbooAnalytics/status', ok(consent))
    .unary('verbooAnalytics/feature', ok(undefined))
  const client = await start()
  const product = await verified(client)
  product.openSession(id)
  await vi.waitFor(() => {
    expect(client.ctx.sessions.binding(id)?.session.getSnapshot()).toMatchObject({ blank: true, openState: 'open' })
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('preference_theme_system', 'completed', subject, 3, proof, undefined, undefined)
  })
  const scope = client.ctx.sessions.scope(id)
  if (scope === undefined) throw new Error('Desktop conversation scope was released')
  const panes = page(client, 'conversation') as PanesInjected
  const focused = panes.hooks.panes.getSnapshot().layout.focused
  panes.selectConversation(focused, id)
  panes.splitPane(focused, 'x')
  panes.splitPane(focused, 'y')
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('pane_split_right', 'started', subject, 3, proof, undefined, undefined)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('pane_split_down', 'started', subject, 3, proof, undefined, undefined)
  const directory = client.ctx.modelDirectories.directoryFor(id)
  expect((await directory.load()).current).toEqual(inherited)
  const sessionHooks = (key: Parameters<typeof client.ctx.slots.entries>[0], seatId?: string) => {
    const entry = client.ctx.slots.entries(key).find(row => row.options.id === seatId && row.locale === 'verboo')
    if (entry?.inject === undefined) throw new Error(`Missing Verboo slot ${key}`)
    return entry.inject as (sessionId?: SessionId) => {
      hooks: { staminaModel?: ReturnType<typeof client.ctx.modelDirectories.directoryFor>['store']; executionConnection?: typeof client.connection.state }
    }
  }
  const trialDock = sessionHooks('conversation.composer.dock', 'verboo.trial-notice')
  const staminaFill = sessionHooks('conversation.input.primary.background')
  const usageDock = sessionHooks('conversation.composer.dock', 'verboo.subscription-usage')
  const creditsDock = sessionHooks('conversation.composer.dock', 'verboo.credits-notice')
  const silentRetry = client.ctx.slots.entries('conversation.chat.node').find(entry =>
    entry.options.key === 'model-retry' && entry.options.priority === -100)
  if (silentRetry === undefined) throw new Error('Expected the Desktop retry renderer')
  const SilentRetry = silentRetry.component as () => null
  const retryView = render(createElement(SilentRetry))
  try { expect(retryView.container.childElementCount).toBe(0) } finally { retryView.unmount() }
  const trial = trialDock(id) as object as TrialInjected & { beginTrialComposerCta(): (() => void) | undefined }
  await vi.waitFor(() => {
    expect(trial.hooks.trial.getSnapshot().notices).toEqual([expect.objectContaining({ groupId: plan.id })])
  })
  const observeTrialPlans = () => mock.remote.verbooAnalytics.feature.mock.calls
    .filter(([feature]) => feature.startsWith('desktop_trial_composer_cta_'))
  const openTrialPlans = trial.beginTrialComposerCta()
  expect(openTrialPlans).toBeTypeOf('function')
  openTrialPlans?.()
  openTrialPlans?.()
  expect(observeTrialPlans()).toEqual([
    ['desktop_trial_composer_cta_impression', 'completed', subject, 3, proof, undefined, expect.stringMatching(/^[a-f0-9-]{36}$/)],
    ['desktop_trial_composer_cta_clicked', 'completed', subject, 3, proof, undefined, observeTrialPlans()[0]?.[6]],
  ])
  for (const view of [trialDock, staminaFill, usageDock, creditsDock]) {
    expect(view(id).hooks.staminaModel).toBe(directory.store)
    expect(view().hooks.staminaModel?.getSnapshot()).toEqual({ current: null })
  }
  const paid = creditsDock(id) as object as CreditsInjected
  const topup = { id: '00000000-0000-4000-8000-000000000802' as CreditTopupId, status: 'pending' as const, url: 'https://checkout.stripe.com/c/pay/fixture' }
  vi.spyOn(client.ctx.get('externalLinks')!, 'open').mockResolvedValue('window')
  for (const [response, phase, outcome] of [
    [{ ok: false, code: 'unavailable' }, 'failed', 'failed'], [{ ok: true, data: topup }, 'waiting', 'completed'],
  ] as const) {
    mock.unary('verboo/startCreditTopup', ok(response))
    paid.startCreditTopup(25)
    await vi.waitFor(() => { expect(paid.hooks.creditTopup.getSnapshot().phase).toBe(phase) })
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('checkout', outcome, subject, 3, proof, undefined, undefined)
  }
  paid.dismissCreditTopup()
  expect(sessionHooks('conversation.composer.dock', 'verboo.execution')().hooks.executionConnection?.getSnapshot()).toBe('connected')
  const suppressed = client.ctx.slots.entriesOfSlot('conversation.composer.dock').find(row =>
    row.options.id === 'activity' && row.options.priority === -100)
  if (suppressed === undefined) throw new Error('The product did not suppress the generic activity badge')
  const Suppressed = suppressed.component as () => null
  const view = render(createElement(Suppressed))
  try { expect(view.container.childElementCount).toBe(0) } finally { view.unmount() }
  client.ctx.uiConversation.beginMessageSubmission(id, 'click', 'queue', false)?.()
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'message_button', 'started', subject, 3, proof,
    { provider: 'verboo', model: inherited.model, effort: 'default', origin: 'inherited' }, undefined,
  )
  await expect(directory.select(chosen)).resolves.toMatchObject({ ok: true })
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'model_choice', 'completed', subject, 3, proof,
    { provider: 'verboo', model: chosen.model, effort: 'default' }, undefined,
  )
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('model_switch', 'completed', subject, 3, proof, undefined, undefined)
  // The sidebar meter follows the focused pane and keeps its last group beside an external model or a route without one.
  const sidebarSeat = client.ctx.slots.entries('sidebar').find(entry => entry.locale === 'verboo')
  if (sidebarSeat?.inject === undefined) throw new Error('Verboo sidebar is missing')
  const { staminaModel } = (sidebarSeat.inject() as { hooks: { staminaModel: typeof directory.store } }).hooks
  panes.focusPane(focused)
  expect(staminaModel.getSnapshot()).toEqual({ current: chosen })
  const accepted = directory.store.getSnapshot()
  const modelRead = vi.spyOn(directory.store, 'getSnapshot')
  for (const current of [{ provider: 'openai-codex', model: 'fixture' }, { provider, model: 'retired/model' }]) {
    modelRead.mockReturnValue({ ...accepted, current })
    product.dismiss()
    expect(staminaModel.getSnapshot()).toEqual({ current: chosen })
  }
  modelRead.mockRestore()
  product.dismiss()
  client.ctx.commandUi.beginFeatureObservation('goal', id)('failed')
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('goal', 'failed', subject, 3, proof, undefined, undefined)
  const trigger = client.ctx.inputTriggers.sessionOf(scope)
  const signal = new AbortController().signal
  const connections = page(client, 'verboo.connections') as PluginsInjected
  await expect(trigger.adjudicate('/plugin', signal, { attachments: 0 })).resolves.toBe('handled')
  expect(connections.hooks.connectionsNavigation.getSnapshot()).toEqual({ tab: 'plugins', projectId: workspaceId })
  await expect(trigger.adjudicate('/plugin install @fixture/tool', signal, { attachments: 0 })).resolves.toBe('handled')
  expect(connections.hooks.connectionsNavigation.getSnapshot()).toEqual({
    tab: 'plugins', projectId: workspaceId, importDraft: { kind: 'npm', value: '@fixture/tool' },
  })
  const notice = client.ctx.slots.entries('conversation.input.notice').find(entry => entry.locale === 'verboo')
  if (notice?.inject === undefined) throw new Error('Trial prompt notice is missing')
  const injectedNotice: object = notice.inject(id as never)
  const promptNotice = injectedNotice as TrialPromptInjected
  const owner = Symbol('fixture trial block')
  const composerBlock = client.ctx.conversation.blocks.storeFor(id)
  promptNotice.setTrialPromptBlock(owner, 'Fixture balance hold')
  expect(composerBlock.getSnapshot()).toEqual({ reason: 'Fixture balance hold', sendOnly: true })
  promptNotice.setTrialPromptBlock(owner)
  expect(composerBlock.getSnapshot()).toBeUndefined()

  await mock.streams.opened('session/follow', 1)
  const eventSource = client.ctx.sessions.binding(id)?.eventSource
  if (!(eventSource instanceof MutableSessionEventSource)) throw new Error('Missing desktop event feed')
  const eventsBeforeRefusal = eventSource.getSnapshot()
  eventSource.replace(eventsBeforeRefusal.entries, eventsBeforeRefusal.hasMore)
  const trialReads = mock.remote.verboo.getTrialStatus.mock.calls.length
  type AnswerEvent = Omit<Extract<SessionEvent, { type: 'assistant/message' }>, 'seq' | 'time'>
  const reply = (turn: number, content: Parameters<typeof createAssistantMessage>[0]['content'], interrupted = false): AnswerEvent => ({
    type: 'assistant/message',
    surfaceOp: 'append',
    data: {
      turn, step: 1, stream: [], ...(interrupted ? { interrupted: true } : {}),
      message: createAssistantMessage({ content, source: chosen }),
    },
  })
  const storageKey = `verboo:trial-progress:${accountId}:${trialBalance.subscriptionId}`
  onTestFinished(() => { localStorage.removeItem(storageKey) })
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    reply(1, [{ type: 'text', text: 'Interrupted' }], true),
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    reply(2, [{ type: 'text', text: ' ' }]),
    { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'Fixture throttle' } } } },
    { type: 'turn/start', data: { turn: 3 } },
    reply(3, [{ type: 'text', text: 'Checking' }, { type: 'tool-call', id: ToolCallId('trial-tool'), name: 'fixture', arguments: '{}' }]),
    { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 4 } },
    { type: 'step/start', data: { turn: 4, step: 1 } },
    reply(4, [{ type: 'text', text: 'Answer reached its output limit' }]),
    { type: 'turn/end', data: { turn: 4, reason: { kind: 'max-tokens' } } },
    { type: 'turn/start', data: { turn: 5 } },
    { type: 'step/start', data: { turn: 5, step: 1 } },
    reply(5, [{ type: 'text', text: 'Completed answer' }]),
    { type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } },
  ] as const
  eventSource.settleAssistant(LlmAttemptId('abandoned-trial-attempt'))
  for (const [seq, event] of events.entries()) {
    await pushEvent(mock, { ...event, seq: SessionSeq(seq), time: Date.now() })
  }
  expect(localStorage.getItem(storageKey)).toBe(id)
  await vi.waitFor(() => { expect(mock.remote.verboo.getTrialStatus.mock.calls.length).toBeGreaterThan(trialReads) })

  const beforeRefusal = mock.remote.verboo.getTrialStatus.mock.calls.length
  await pushEvent(mock, { type: 'turn/start', seq: SessionSeq(events.length), time: Date.now(), data: { turn: 6 } })
  await pushEvent(mock, { type: 'turn/end', seq: SessionSeq(events.length + 1), time: Date.now(),
    data: { turn: 6, reason: { kind: 'error', error: { code: 'VERBOO_TRIAL_EXHAUSTED', message: 'Fixture trial ended' } } } })
  await vi.waitFor(() => { expect(mock.remote.verboo.getTrialStatus.mock.calls.length).toBeGreaterThan(beforeRefusal) })
  expect(localStorage.getItem(storageKey)).toBeNull()

  const originalCta = trial.beginTrialComposerCta()
  const renewedBalance = { ...trialBalance, subscriptionId: 'new-fixture-trial' as TrialId }
  // A refresh joins a read still in flight, which would answer with the previous trial.
  await vi.waitFor(() => { expect(trial.hooks.trial.getSnapshot().loading).toBe(false) })
  mock.unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: date, trials: trialNotices, freeTokenBalance: renewedBalance } }))
  trial.refreshTrial()
  await vi.waitFor(() => {
    expect(trial.hooks.trial.getSnapshot().freeTokenBalance?.subscriptionId).toBe(renewedBalance.subscriptionId)
  })
  originalCta?.()
  expect(observeTrialPlans().filter(([feature]) => feature.endsWith('_clicked'))).toHaveLength(1)
  const renewedCta = trial.beginTrialComposerCta()

  mock.unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: date, trials: trialNotices } }))
  trial.refreshTrial()
  await vi.waitFor(() => { expect(trial.hooks.trial.getSnapshot().freeTokenBalance).toBeUndefined() })
  const readsWithoutBalance = mock.remote.verboo.getTrialStatus.mock.calls.length
  const nextSeq = events.length + 2
  eventSource.append({ type: 'event', event: {
    type: 'turn/start', seq: SessionSeq(nextSeq), time: Date.now(), data: { turn: 7 },
  } })
  eventSource.settleAssistant(LlmAttemptId('completed-without-trial'), { type: 'event', event: {
    ...reply(7, [{ type: 'text', text: 'Completed without a token grant' }]), seq: SessionSeq(nextSeq + 1), time: Date.now(),
  } })
  eventSource.append({ type: 'event', event: {
    type: 'turn/end', seq: SessionSeq(nextSeq + 2), time: Date.now(), data: { turn: 7, reason: { kind: 'completed' } },
  } })
  expect(mock.remote.verboo.getTrialStatus.mock.calls).toHaveLength(readsWithoutBalance)

  mock.streams.push('workspace/follow', { type: 'remove', workspaceId })
  await vi.waitFor(() => { expect(client.ctx.workspaces.list.getSnapshot().items).toEqual([]) })
  await expect(trigger.adjudicate('/plugin', signal, { attachments: 0 })).resolves.toBe('handled')
  expect(connections.hooks.connectionsNavigation.getSnapshot()).toEqual({ tab: 'plugins' })
  using retained = client.ctx.sessions.retain(id, { source: 'mainView' })
  await retained.ready
  panes.closePane(focused)
  await vi.waitFor(() => { expect(trial.hooks.trial.getSnapshot().notices).toHaveLength(2) })
  const change = Promise.withResolvers<ReturnType<typeof ok<{ selected: typeof inherited }>>>()
  mock.remote.session.selectModel.mockReturnValueOnce(change.promise)
  const retiredChoice = directory.select(inherited)
  await vi.waitFor(() => { expect(mock.remote.session.selectModel).toHaveBeenCalledTimes(2) })
  const choices = () => mock.remote.verbooAnalytics.feature.mock.calls.filter(([feature]) => feature === 'model_choice')
  const previousChoices = choices().length
  try { await expect(product.signOut()).resolves.toBe(true) } finally { change.resolve(ok({ selected: inherited })) }
  renewedCta?.()
  expect(trial.beginTrialComposerCta()).toBeUndefined()
  expect(observeTrialPlans().filter(([feature]) => feature.endsWith('_clicked'))).toHaveLength(1)
  await retiredChoice
  await expect(directory.select(chosen)).resolves.toMatchObject({ ok: true })
  client.ctx.uiConversation.beginProductAction('attachment_folder')('failed')
  expect(choices()).toHaveLength(previousChoices)
  expect(mock.remote.verbooAnalytics.feature.mock.calls.some(([feature]) => feature === 'attachment_folder')).toBe(false)
  // Another account never inherits the previous owner's group.
  expect(staminaModel.getSnapshot().current).not.toBeNull()
  const signedOut = product.hooks.product.getSnapshot()
  const nextOwner = vi.spyOn(product.hooks.product, 'getSnapshot')
    .mockReturnValue({ ...signedOut, profile: { ...profile, id: 'another-fixture-account' as AccountUserId },
      plans: { subscriptions: [{ ...subscription, planId: plan.id, slug: 'fixture' }], catalog: [] } })
  product.dismiss()
  expect(staminaModel.getSnapshot()).toEqual({ current: null })
  nextOwner.mockRestore()
  await client.unload('@deepseek-ai/dsh-client-ui-conversation')
  await client.flush()
}, 60_000)

test('registers localized shortcut and plugin commands in the assembled product', async ({ mock, start }) => {
  authenticated(mock)
  mock.unary('verboo/getProfileSettings', missing)
  const client = await start()
  const shortcutRegistration = vi.spyOn(client.ctx.shortcuts, 'register')
  const commandRegistration = vi.spyOn(client.ctx.commandUi, 'register')
  await client.reload('@deepseek-ai/dsh-client-ui-verboo')
  const product = await verified(client)
  const t = client.ctx.locale.bind('verboo')
  const command = commandRegistration.mock.calls.find(([entry]) => entry.name === 'plugin')?.[0]
  expect(command?.label?.()).toBe(t('plugins'))
  expect(command?.description?.()).toBe(t('pluginsCommandDescription'))
  const shortcut = shortcutRegistration.mock.calls.find(([entry]) => entry.id === 'verboo.preferences')?.[0]
  if (shortcut === undefined) throw new Error('Preferences shortcut was not registered')
  expect(shortcut.label()).toBe(t('preferences'))
  const point = { region: 'page' as const, target: null }
  expect(shortcut.resolve({ ...point, modal: 'fixture-modal' })).toEqual({ status: 'blocked', reason: 'modal' })
  const action = shortcut.resolve({ ...point, modal: null })
  if (action.status !== 'handled') throw new Error('The preferences shortcut cannot open preferences')
  action.run()
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('verboo.preferences')
  const remove = client.ctx.slots.inject('sidebar.panellist', () =>
    client.ctx.slots.register({ name: 'sidebar.panellist', id: 'fixture-panel' }, () => null))
  try {
    await vi.waitFor(() => {
      expect(product.hooks.navigation.getSnapshot()).toContainEqual({ id: 'fixture-panel', label: 'fixture-panel' })
    })
  } finally {
    remove()
  }
}, 60_000)

test('reports an observed desktop update and resumes account reads after connectivity recovers', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  const remove = vi.fn()
  let receive: ((state: DesktopUpdateState) => void) | undefined
  const bridge = {
    getState: vi.fn(async (): Promise<DesktopUpdateState> => ({ phase: 'idle', percent: null })),
    subscribe: vi.fn((listener: (state: DesktopUpdateState) => void) => { receive = listener; return remove }),
    install: vi.fn(async (_confirmed: boolean) => {}),
    retry: vi.fn(async () => {}),
    setPaused: vi.fn(async (_paused: boolean) => {}),
    cancel: vi.fn(async () => {}),
  } satisfies DesktopUpdateBridge
  vi.stubGlobal('__VERBOO_UPDATE__', bridge)
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
  const client = await start()
  const product = await verified(client)
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'preference_theme_system', 'completed', subject, 3, proof, undefined, undefined,
  ) })
  const entry = client.ctx.slots.entries('sidebar').find(seat => seat.locale === 'verboo')
  if (entry?.inject === undefined) throw new Error('Verboo sidebar is missing')
  const injected: object = entry.inject()
  const updater = injected as {
    installDesktopUpdate(confirmed: boolean): Promise<void>
    pauseDesktopUpdate(paused: boolean): Promise<void>
    cancelDesktopUpdate(): Promise<void>
    retryDesktopUpdate(): Promise<void>
  }
  if (receive === undefined) throw new Error('Desktop updater never subscribed')
  const report = receive
  report({ phase: 'downloading', percent: 30 })
  report({ phase: 'ready', percent: 100 })
  await updater.installDesktopUpdate(true)
  await updater.pauseDesktopUpdate(true)
  await updater.cancelDesktopUpdate()
  await updater.retryDesktopUpdate()
  expect(bridge.install).toHaveBeenCalledExactlyOnceWith(true)
  expect(bridge.setPaused).toHaveBeenCalledExactlyOnceWith(true)
  expect(bridge.cancel).toHaveBeenCalledOnce()
  expect(bridge.retry).toHaveBeenCalledOnce()
  const plans = mock.remote.verboo.getPlans.mock.calls.length
  const online = vi.spyOn(navigator, 'onLine', 'get')
  let interrupted = false
  const interrupt = client.connection.state.subscribe(() => {
    if (interrupted || client.connection.state.getSnapshot() !== 'connected') return
    interrupted = true
    online.mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
  })
  try {
    online.mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    await vi.waitFor(() => { expect(client.connection.state.getSnapshot()).toBe('disconnected') })
    expect(mock.remote.verboo.getPlans.mock.calls).toHaveLength(plans)
    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => {
      expect(interrupted).toBe(true)
      expect(client.connection.state.getSnapshot()).toBe('disconnected')
    })
    expect(mock.remote.verbooAnalytics.feature).not.toHaveBeenCalledWith(
      'desktop_connection_recovered', 'completed', subject, 3, proof, undefined, undefined,
    )
    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => {
      expect(product.hooks.product.getSnapshot().profile).toEqual(profile)
      expect(mock.remote.verboo.getPlans.mock.calls.length).toBeGreaterThan(plans)
      expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
        'desktop_connection_recovered', 'completed', subject, 3, proof, undefined, undefined,
      )
    })
  } finally {
    interrupt()
    online.mockRestore()
  }
  expect(mock.remote.verbooAnalytics.feature.mock.calls.filter(([feature]) => feature.startsWith('desktop_update_')))
    .toEqual([['desktop_update_download', 'started', subject, 3, proof, undefined, undefined],
      ['desktop_update_download', 'completed', subject, 3, proof, undefined, undefined]])
  await client.dispose()
  expect(remove).toHaveBeenCalledOnce()
}, 60_000)

test('retries an unavailable desktop account and verifies the model before re-enabling the composer', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  mock.stream('account/watch', openStream([]))
    .unary('account/getState', missing).unary('account/getProfile', missing).unary('session/initializeDefaultModel', missing)
  const client = await start()
  const product = onboarding(client)
  const state = () => product.hooks.product.getSnapshot()
  mock.streams.end('account/watch')
  await vi.waitFor(() => { expect(state()).toMatchObject({ view: null, initialized: true, accountFailed: true }) })
  product.retryAccount()
  await vi.waitFor(() => { expect(mock.remote.account.getState).toHaveBeenCalledOnce() })
  const rpc = client.connection.rpc
  const call = rpc.call.bind(rpc)
  const failed = vi.fn()
  const unavailable = vi.spyOn(rpc, 'call').mockImplementation((channel, endpoint, payload, signal) => {
    if (endpoint === 'account/getState') {
      failed()
      throw new Error('Fixture carrier disconnected')
    }
    return call(channel, endpoint, payload, signal)
  })
  try {
    product.retryAccount()
    await client.flush()
    expect(failed).toHaveBeenCalledOnce()
    expect(state().accountFailed).toBe(true)
  } finally {
    unavailable.mockRestore()
  }
  mock.unary('account/getState', ok({ ...account, status: 'credential-stored' }))
  product.retryAccount()
  await vi.waitFor(() => { expect(state()).toMatchObject({ view: { status: 'credential-stored' }, accountFailed: true, profile: null }) })
  mock.unary('account/getProfile', ok({ status: 'ready', value: profile }))
  product.retryAccount()
  await vi.waitFor(() => { expect(state()).toMatchObject({ profile, accountFailed: false, modelFailed: true, initializingModel: false }) })
  mock.unary('session/initializeDefaultModel', ok(undefined))
  product.retryModel()
  await vi.waitFor(() => { expect(state()).toMatchObject({ modelFailed: false, initializingModel: false }) })
  expect(mock.remote.session.initializeDefaultModel).toHaveBeenCalledTimes(2)
  expect(mock.remote.session.modelCatalog.mock.calls.length).toBeGreaterThan(1)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockRejectedValue(new Error('Fixture documentation link unavailable'))
  product.help()
  await vi.waitFor(() => { expect(state().actionFailed).toBe('global') })
  expect(open).toHaveBeenCalledWith('https://code.verboo.ai/pt/docs', { notice: false })
  product.dismiss()
  mock.unary('account/signOut', missing)
  await expect(product.signOut()).resolves.toBe(false)
  expect(state().profile).toEqual(profile)
}, 60_000)

test('discards an already-delivered account frame and a late failure after its reader is replaced', async ({ mock, start }) => {
  authenticated(mock)
  const client = await start()
  const name = '@deepseek-ai/dsh-client-ui-verboo'
  const remote = client.ctx.remote
  const original = remote.$stream.bind(remote)
  const accept = vi.fn()
  const deliveries: { deliver(): void; fail(): void }[] = []
  const intercept = vi.spyOn(remote, '$stream').mockImplementation(<Item>(options: RemoteStreamOptions<Item>) => {
    const stream = original(options)
    if (options.name !== 'verboo-account') return stream
    const queued = Promise.withResolvers<IteratorResult<RemoteStreamItem<Item>>>()
    deliveries.push({
      deliver: () => {
        const late: AccountView = { ...account, status: 'credential-stored', credentialRevision: 'retired' as AccountCredentialRevision }
        queued.resolve({ done: false, value: { generation: 1, value: late as Item, signal: stream.signal, accept } })
      },
      fail: () => { queued.reject(new Error('Fixture account stream failed after its reader retired')) },
    })
    vi.spyOn(stream, Symbol.asyncIterator).mockReturnValue({ next: () => queued.promise })
    return stream
  })
  try {
    await client.reload(name)
    const oldFrame = onboarding(client)
    await client.reload(name)
    const oldError = onboarding(client)
    intercept.mockRestore()
    await client.reload(name)
    deliveries[0]!.deliver()
    deliveries[1]!.fail()
    await verified(client)
    await client.flush()
    expect(accept).not.toHaveBeenCalled()
    for (const retired of [oldFrame, oldError])
      expect(retired.hooks.product.getSnapshot()).toMatchObject({ view: null, initialized: false, accountFailed: false })
  } finally {
    intercept.mockRestore()
  }
}, 60_000)

test('keeps desktop authorization retry, cancellation and diagnostics on the current sign-in attempt', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  const id = 'fixture-authorization' as SignInAttemptId
  const url = 'https://accounts.example.invalid/authorize'
  const waiting: AccountView = { ...account, attempt: { id, phase: 'waiting-browser', authorizeUrl: url } }
  mock.stream('account/watch', openStream([account]))
    .unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
    .unary('account/startSignIn', missing).unary('account/cancelSignIn', missing)
  const client = await start()
  const product = onboarding(client)
  const state = () => product.hooks.product.getSnapshot()
  const seen = () => mock.remote.verbooAnalytics.feature.mock.calls.map(([feature, outcome]) => [feature, outcome])
  const links = client.ctx.get('externalLinks')!
  const reserve = vi.spyOn(links, 'begin').mockImplementation(() => {})
  const release = vi.spyOn(links, 'end').mockImplementation(() => {})
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  await vi.waitFor(() => {
    expect(state().initialized).toBe(true)
    expect(mock.log.calls('verbooAnalytics/status').some(call => call.state === 'answered')).toBe(true)
  })
  reserve.mockImplementationOnce(() => { throw new ExternalNavigationError('Fixture authorization blocked') })
  product.start()
  expect(state().browserBlocked).toBe(true)
  reserve.mockImplementationOnce(() => { throw new Error('Fixture external-link state unavailable') })
  product.start()
  expect(state().actionFailed).toBe('global')
  product.start()
  await vi.waitFor(() => {
    expect(state().actionFailed).toBe('sign-in')
    expect(seen()).toContainEqual(['desktop_signin_prepare', 'failed'])
    expect(release).toHaveBeenCalled()
  })
  mock.unary('account/startSignIn', ok(waiting))
  open.mockResolvedValueOnce('blocked')
  product.start()
  await vi.waitFor(() => {
    expect(state().view?.attempt?.id).toBe(id)
    expect(seen()).toContainEqual(['desktop_signin_browser_open', 'failed'])
  })
  product.reopen()
  await vi.waitFor(() => {
    expect(seen()).toContainEqual(['desktop_signin_browser_open', 'completed'])
    expect(open).toHaveBeenLastCalledWith(url, { notice: false })
  })
  product.cancel()
  await vi.waitFor(() => { expect(state().actionFailed).toBe('sign-in') })
  const push = async (view: AccountView) => {
    mock.streams.push('account/watch', view)
    await mock.streams.drained('account/watch')
  }
  await push({ ...account, attempt: { id, phase: 'exchanging' } })
  await push({ ...account, attempt: { id, phase: 'committing' } })
  await push({ ...account, attempt: { id, phase: 'expired' } })
  expect(seen().filter(([feature]) => feature === 'desktop_signin_callback')).toEqual([
    ['desktop_signin_callback', 'started'], ['desktop_signin_callback', 'failed'],
  ])
  const next = 'fixture-authorization-retry' as SignInAttemptId
  mock.unary('account/startSignIn', ok({ ...account, attempt: { id: next, phase: 'waiting-browser', authorizeUrl: url } }))
    .unary('account/cancelSignIn', ok({ ...account, attempt: { id: next, phase: 'cancelled' } }))
  product.start()
  await vi.waitFor(() => {
    expect(state().view?.attempt).toMatchObject({ id: next, phase: 'waiting-browser' })
    expect(open).toHaveBeenCalledTimes(3)
  })
  product.cancel()
  await vi.waitFor(() => { expect(state().view?.attempt).toMatchObject({ id: next, phase: 'cancelled' }) })
  expect(mock.remote.account.cancelSignIn.mock.calls).toEqual([[id], [next]])
  expect(seen()).toContainEqual(['desktop_signin_authorization', 'cancelled'])
}, 60_000)

test('pauses account polling while hidden and reconciles active billing and integration handoffs when visible', async ({ mock, start }) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  onTestFinished(() => {
    visibility.mockRestore()
    vi.useRealTimers()
  })
  authenticated(mock)
  const url = 'https://payments.example.invalid/fixture'
  const address = 'https://fixture.example.invalid/mcp'
  const id = 'pending-integration' as ConnectionId
  const at = new Date().toISOString()
  const connecting: CustomMcpServerView = { name: 'fixture-mcp', transport: 'streamable-http', url: address, command: '',
    args: [], auth: 'oauth', enabled: true, oauthSignedIn: false, credentialRefs: [], headerNames: [], envNames: [],
    createdAt: at, updatedAt: at, status: { state: 'connecting', toolCount: 0, lastError: '', missing: [] } }
  mock.unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [
    { id, toolkit: 'fixture', label: 'Fixture integration', status: 'pending' },
  ] } })).unary('verbooMcp/list', ok({ ok: true, data: [connecting] }))
    .unary('verboo/billingURL', ok({ ok: true, data: url }))
  const client = await start()
  const product = await verified(client)
  const links = client.ctx.get('externalLinks')!
  const open = vi.spyOn(links, 'open').mockResolvedValue('window')
  vi.spyOn(links, 'begin').mockImplementation(() => {})
  vi.spyOn(links, 'end').mockImplementation(() => {})
  product.billing(plan.id, true)
  await vi.waitFor(() => {
    expect(open).toHaveBeenCalledWith(url, { notice: false })
    expect(product.hooks.product.getSnapshot()).toMatchObject({ handoff: 'billing', mcpServers: [connecting] })
  })
  const endpoints = ['verboo/getPlans', 'verboo/getConnections', 'verbooMcp/list', 'verboo/getTrialStatus', 'verboo/currentPurchase']
  const counts = () => endpoints.map(endpoint => mock.log.calls(endpoint).length)
  const visible = counts()
  visibility.mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  await vi.advanceTimersByTimeAsync(5_000)
  expect(counts()).toEqual(visible)
  visibility.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(5_000)
  for (const [index, count] of counts().entries()) expect(count, endpoints[index]).toBeGreaterThan(visible[index]!)
  mock.unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [] } }))
    .unary('verbooMcp/list', ok({ ok: true, data: [{ ...connecting, status: { ...connecting.status, state: 'reconnecting' } }] }))
  product.loadConnections()
  product.loadMcpServers()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot()).toMatchObject({
    connections: { accounts: [] }, mcpServers: [{ status: { state: 'reconnecting' } }],
  }) })
  const prior = counts()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(counts()[1]).toBe(prior[1])
  expect(counts()[2]).toBeGreaterThan(prior[2]!)
  mock.unary('verboo/connect', ok({ ok: true, data: { id, url, expiresAt: '2099-01-01T00:00:00Z' } }))
    .unary('verbooMcp/list', ok({ ok: true, data: [] }))
  product.loadMcpServers()
  await expect(product.connect('fixture', 'Fixture integration')).resolves.toBe(true)
  await vi.waitFor(() => {
    expect(product.hooks.product.getSnapshot()).toMatchObject({ handoff: 'connection', mcpServers: [] })
  })
  const connection = counts()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(counts()[0]).toBe(connection[0])
  expect(counts()[1]).toBeGreaterThan(connection[1]!)
  expect(counts()[2]).toBe(connection[2])
  await expect(product.signOut()).resolves.toBe(true)
  const signedOut = counts()
  window.dispatchEvent(new Event('focus'))
  expect(counts()).toEqual(signedOut)
  await client.dispose()
  const retired = counts()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(counts()).toEqual(retired)
}, 60_000)

test('observes only bounded product preferences, and keeps theme and language labels local', async ({ mock, start }) => {
  const serialized = (schema: Schema): JsonValue => JSON.parse(JSON.stringify(schema.toJSON())) as JsonValue
  const section = (ns: string, schema: Schema, value: Record<string, JsonValue>) => ({
    ns, schema: serialized(schema), value, applies: 'live' as const, autoGenerate: false, secrets: [], revision: 1,
  })
  let settings = [
    section('ui-verboo', Schema.object({ minimalist: Schema.boolean(), conversationWidth: Schema.string(), paneLayout: Schema.string() }),
      { minimalist: true, conversationWidth: 'standard', paneLayout: '' }),
    section('ui-conversation', Schema.object({ busyEnter: Schema.union(['queue', 'steer']) }), { busyEnter: 'queue' }),
    section('ui-settings', Schema.object({ enabled: Schema.boolean() }), { enabled: false }),
    section('agent-preset-registry', Schema.object({ selectedDefault: Schema.string() }), { selectedDefault: 'cordis' }),
  ]
  authenticated(mock)
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
  mock.remote.settings.describe.mockImplementation(async () => ok({ writable: true, hasDocument: true, namespaces: settings }))
  mock.remote.settings.mutate.mockImplementation(async (ns, operations) => {
    const entry = settings.find(view => view.ns === ns)
    const fields = new Map(Object.entries(entry?.value ?? {}))
    for (const operation of operations) {
      const key = String(operation.path[0])
      if (operation.op === 'set') fields.set(key, operation.value)
      else fields.delete(key)
    }
    const value = Object.fromEntries(fields)
    if (entry === undefined) return ok({ ...section(ns, Schema.object({}), value), revision: 2 })
    const updated = { ...entry, value, revision: entry.revision + 1 }
    settings = settings.map(view => view === entry ? updated : view)
    return ok(updated)
  })
  const client = await start()
  const product = await verified(client)
  const observations = () => mock.remote.verbooAnalytics.feature.mock.calls.map(([feature]) => feature)
  await vi.waitFor(() => { expect(observations()).toEqual(expect.arrayContaining([
    'preference_busy_queue', 'preference_minimalist_on', 'preference_coding_tools_off', 'preference_preset_cordis', 'preference_theme_system',
  ])) })
  const forms = client.ctx.configForms
  await expect(forms.get('ui-conversation').unset('busyEnter')).resolves.toBe(true)
  expect(observations().some(feature => feature === 'preference_busy_steer')).toBe(false)
  await expect(forms.get('ui-conversation').set('busyEnter', 'steer')).resolves.toBe(true)
  await expect(forms.get('ui-verboo').set('minimalist', false)).resolves.toBe(true)
  await expect(forms.get('ui-settings').set('enabled', true)).resolves.toBe(true)
  await expect(forms.get('agent-preset-registry').set('selectedDefault', 'fixture-private-preset')).resolves.toBe(true)
  await expect(product.setConversationWidth('wide')).resolves.toBe(true)
  expect(product.hooks.preferences.getSnapshot()).toMatchObject({ conversationWidth: 'wide', canSetConversationWidth: true })
  const removeLanguage = client.ctx.locale.addLanguage({ id: 'nl', label: 'Nederlands', fallback: 'en' })
  const removeTheme = client.ctx.theme.register({ id: 'fixture-private-theme', colorScheme: 'dark', tokens: {} })
  try {
    product.setLocale('nl')
    client.ctx.theme.setTheme('fixture-private-theme')
    await vi.waitFor(() => {
      expect(product.hooks.preferences.getSnapshot()).toMatchObject({ theme: 'fixture-private-theme', locale: 'nl' })
      expect(observations()).toEqual(expect.arrayContaining([
        'preference_busy_steer', 'preference_minimalist_off', 'preference_coding_tools_on', 'preference_preset_other', 'preference_language_other',
      ]))
    })
    expect(observations().filter(feature => feature === 'preference_busy_steer')).toHaveLength(1)
    expect(observations().some(feature => feature.includes('fixture'))).toBe(false)
  } finally {
    removeLanguage()
    removeTheme()
  }
}, 60_000)

test('ignores a consent read and an integration probe that finish after their account is retired', async ({ mock, start }) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const diagnostic = vi.fn().mockRejectedValueOnce(new Error('Fixture diagnostic store was busy')).mockResolvedValue('unknown')
  vi.stubGlobal('__VERBOO_DESKTOP__', { takeStartupDiagnostic: diagnostic })
  onTestFinished(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  authenticated(mock)
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined)).unary('account/startSignIn', missing)
  const client = await start()
  const product = await verified(client)
  const fixtureSession = 'fixture-observation' as SessionId
  const observe = () => client.ctx.commandUi.beginFeatureObservation('goal', fixtureSession)
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'preference_theme_system', 'completed', subject, 3, proof, undefined, undefined,
  ) })
  observe()('completed')
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('goal', 'completed', subject, 3, proof, undefined, undefined)
  mock.remote.verbooAnalytics.status.mockRejectedValueOnce(new Error('Fixture consent service was unavailable'))
  await vi.advanceTimersByTimeAsync(15_000)
  observe()('failed')
  expect(mock.remote.verbooAnalytics.feature).not.toHaveBeenCalledWith('goal', 'failed', subject, 3, proof, undefined, undefined)
  expect(client.ctx.uiConversation.beginMessageSubmission(fixtureSession, 'enter', 'queue', false)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(diagnostic).toHaveBeenCalledTimes(2)
  const probe = Promise.withResolvers<never>()
  mock.remote.verbooMcp.probe.mockReturnValueOnce(probe.promise)
  const operation = product.probeMcpServer({ name: 'fixture', transport: 'streamable-http', url: 'https://fixture.example.invalid/mcp',
    headers: {}, command: '', args: [], env: {}, auth: 'oauth', enabled: true })
  const consentRead = Promise.withResolvers<ReturnType<typeof ok<ProductAnalyticsStatus>>>()
  mock.remote.verbooAnalytics.status.mockReturnValueOnce(consentRead.promise)
  mock.unary('verbooAnalytics/status', missing)
  await vi.advanceTimersByTimeAsync(15_000)
  try {
    expect(mock.log.calls('verbooAnalytics/status').at(-1)?.state).toBe('pending')
    expect(mock.remote.verbooMcp.probe).toHaveBeenCalledOnce()
    const staleGoal = observe()
    await expect(product.signOut()).resolves.toBe(true)
    staleGoal('failed')
  } finally {
    consentRead.resolve(ok(consent))
    probe.reject(new Error('Fixture probe transport closed after sign-out'))
  }
  await expect(operation).resolves.toBe(false)
  const links = client.ctx.get('externalLinks')!
  vi.spyOn(links, 'begin').mockImplementation(() => {})
  product.start()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().actionFailed).toBe('sign-in') })
  expect(mock.remote.verbooAnalytics.feature.mock.calls.some(([feature]) =>
    feature === 'mcp' || feature === 'desktop_signin_prepare' || feature.startsWith('desktop_startup_recovered_'))).toBe(false)
}, 60_000)

test('keeps desktop turn-completion notifications opt-in and survives native failures', async ({ mock, start }) => {
  authenticated(mock)
  const notify = vi.fn<(title: string, body: string) => Promise<void>>().mockRejectedValueOnce(new Error('Fixture notification failed'))
    .mockResolvedValue(undefined)
  const desktop: { notifyTaskComplete?: typeof notify } = {}
  vi.stubGlobal('__VERBOO_DESKTOP__', desktop)
  const preference = 'dsh.verboo.notifications.v1'
  localStorage.removeItem(preference)
  onTestFinished(() => { localStorage.removeItem(preference); vi.unstubAllGlobals() })
  const client = await start()
  await verified(client)
  const complete = async () => {
    mock.streams.push('$events', { type: 'emit', event: 'api-session/turn-completed', args: ['fixture-session'] })
    await mock.streams.drained('$events')
  }
  await complete()
  localStorage.setItem(preference, 'on')
  await complete()
  expect(notify).not.toHaveBeenCalled()
  desktop.notifyTaskComplete = notify
  await complete()
  await complete()
  await vi.waitFor(() => { expect(notify).toHaveBeenCalledTimes(2) })
  expect(notify.mock.calls.every(([title, body]) => title.trim() !== '' && body.trim() !== '')).toBe(true)
}, 60_000)

test('offers computer control only where the desktop application has it', async ({ mock, start }) => {
  mock.unary('verbooAnalytics/status', ok({ consent: null, pending: 0, lost: 0, failure: 'none' }))
  onTestFinished(() => { vi.unstubAllGlobals() })
  const seat = (client: TestClient) =>
    client.ctx.slots.entries('conversation.input.left').find(entry => entry.options.id === 'verboo.computer-use')
  const control = {
    supported: true, on: false, shortcut: 'ctrl+space', shortcuts: ['ctrl+space'], stop: 'escape', shortcutTaken: false, captureAllowed: true, inputAllowed: true, balloons: true,
  }
  const native = {
    read: vi.fn().mockResolvedValue(control), set: vi.fn().mockResolvedValue({ ...control, on: true }),
    setShortcut: vi.fn(), requestPermission: vi.fn(), finished: vi.fn(), answered: vi.fn(), say: vi.fn(), toggleBar: vi.fn(),
    present: vi.fn().mockResolvedValue(undefined), subscribe: vi.fn(() => vi.fn()),
  }
  vi.stubGlobal('__VERBOO_DESKTOP__', { computerUse: native })
  const client = await start()
  const injected = seat(client)?.inject?.() as { computer: { set(on: boolean): Promise<void> } } | undefined
  await injected?.computer.set(true)
  expect(native.set).toHaveBeenCalledWith(true)
}, 60_000)

test('shows no computer control in a desktop application without it', async ({ mock, start }) => {
  mock.unary('verbooAnalytics/status', ok({ consent: null, pending: 0, lost: 0, failure: 'none' }))
  onTestFinished(() => { vi.unstubAllGlobals() })
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  const client = await start()
  expect(client.ctx.slots.entries('conversation.input.left').some(entry => entry.options.id === 'verboo.computer-use')).toBe(false)
}, 60_000)
