// @vitest-environment jsdom
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, onTestFinished, vi } from 'vitest'
import { bundleRoster, createClientTest, type TestClient } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountCredentialRevision, AccountDetails, AccountUserId, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { ok, openStream, type RemoteMock } from '@deepseek-ai/dsh-remote-mock'
import type {
  BillingQuoteId, BillingSubscriptionId, ConnectionId, Plan, PlanChangeId, PlanChangeQuote, PlanId,
  PurchaseAttemptId, PurchaseProgress, SpeedFrame, Subscription, TrialAttemptId, TrialId, TrialOffer, TrialOfferId, UsageSummary,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CustomMcpServerView, McpServerInput, McpServerProbe } from '@deepseek-ai/dsh-api-verboo-mcp/types'
import type { ProductAnalyticsStatus, ProductAnalyticsSubject } from '@deepseek-ai/dsh-host-verboo-analytics/types'
import type { BillingInjected, FirstUseInjected, ProductInjected } from '../src/client/contracts.ts'
import type { PluginsInjected } from '../src/client/Plugins.tsx'
import type { TrialInjected } from '../src/client/Trial.tsx'
import type { AnalyticsActions } from '../src/client/Analytics.tsx'
import type { PlanUsageActions } from '../src/client/PlanUsage.tsx'
import type { PanesInjected } from '../src/client/panes/Panes.tsx'
import type { DesktopUpdateBridge, DesktopUpdateState } from '../src/client/update-source.ts'
import { ExternalNavigationError } from '../src/client/navigation.ts'
import { staminaAddress } from '../src/client/stamina-resource.ts'
import { subscriptionUsageAddress } from '../src/client/subscription-usage-resource.ts'
import { usageWindowsAddress } from '../src/client/usage-windows-resource.ts'
import { Config } from '../src/config.ts'
import { followScript, sessionWorld } from '../../../api/session-controller/tests/remote/session.client.ts'

const account: AccountView = {
  status: 'signed-out',
  attempt: null,
  links: { usageUrl: 'https://code.verboo.ai/pt/dashboard', topUpUrl: 'https://code.verboo.ai/pt/plans' },
}
const test = createClientTest({
  roster: bundleRoster(
    PROFILE_TEMPLATES.verboo!.bundles,
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../../apps/cli/package.json'),
    { get: (name: string) => name === 'profileContext' ? { name: 'verboo' } : undefined },
  ),
}, { mount: true })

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
    .unary('verbooAnalytics/status', ok({ consent: null, pending: 0, lost: 0, failure: 'none' }))
    .unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [subscription], catalog: [plan] } }))
    .unary('verboo/getConnections', ok({ ok: true, data: { available: true, toolkits: [], accounts: [] } }))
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
    .unary('verbooAnalytics/status', ok({ consent: null, pending: 0, lost: 0, failure: 'none' }))
    .unary('verboo/getPlans', ok({ ok: true, data: { subscriptions: [], catalog: [] } }))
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
  expect(mock.remote.account.signOut).not.toHaveBeenCalled()
  await expect(product.signOutAll(accountId)).resolves.toBe(true)
  expect(product.hooks.product.getSnapshot().profile).toBeNull()
  expect(mock.remote.account.signOut).toHaveBeenCalledTimes(1)
}, 60_000)

test('uses registered controls to open a reviewed plugin source and manage a workspace', async ({ mock, start }) => {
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
  onTestFinished(() => { vi.unstubAllGlobals() })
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
  vi.spyOn(links, 'begin').mockImplementation(() => {})
  vi.spyOn(links, 'end').mockImplementation(() => {})
  const billing = page(client, 'verboo.plan') as BillingInjected
  const state = () => billing.hooks.billingPanel.getSnapshot()
  const settled = async (check: () => void) => vi.waitFor(() => { expect(state().busy).toBe(false); check() })
  billing.choosePurchase(plan)
  await settled(() => { expect(state().offer?.id).toBe(quoteId) })
  billing.confirmPurchase()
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
    'preference_theme_system', 'completed', subject, 3, proof, undefined,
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
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('checkout', 'completed', subject, 3, proof, undefined)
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
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('mcp', 'completed', subject, 3, proof, undefined)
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
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('mcp', 'failed', subject, 3, proof, undefined)
  mock.remote.verbooMcp.probe.mockRejectedValueOnce(new Error('Fixture probe transport closed'))
  await expect(product.probeMcpServer(input)).resolves.toBe(false)
  mock.unary('verboo/billingURL', missing)
  product.billing(plan.id, true)
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('checkout', 'failed', subject, 3, proof, undefined) })
  reserve.mockImplementationOnce(() => { throw new ExternalNavigationError('Fixture navigation blocked') })
  await expect(product.connect('fixture-toolkit', 'Fixture integration')).resolves.toBe(false)
  expect(product.hooks.product.getSnapshot().browserBlocked).toBe(true)
}, 60_000)

test('opens and completes an external account handoff without sending browser data to the client', async ({ mock, start }) => {
  authenticated(mock)
  const status = { signedIn: true, planType: 'team' }
  const login = { handle: 'fixture-exchange', url: 'https://accounts.example.invalid/authorize' }
  mock.unary('openaiAccountLogin/beginLogin', ok(login)).unary('openaiAccountLogin/awaitLogin', ok(status))
    .unary('openaiAccountLogin/status', ok(status)).unary('openaiAccountLogin/signOut', ok(undefined))
    .unary('llmOpenaiAccount/discoverModels', ok(undefined))
  const client = await start()
  const product = await verified(client)
  const navigation = vi.spyOn(client.ctx.get('externalLinks')!, 'open').mockResolvedValue('window')
  product.openOpenAiDialog()
  await vi.waitFor(() => { expect(product.hooks.externalStatus.getSnapshot()).toEqual(status) })
  product.closeOpenAiDialog()
  await expect(product.beginOpenAiSignIn()).resolves.toEqual(login)
  expect(mock.remote.openaiAccountLogin.beginLogin).toHaveBeenCalledWith(location.origin + '/auth/callback')
  expect(navigation).toHaveBeenCalledWith(login.url)
  await expect(product.completeOpenAiSignIn(login.handle)).resolves.toBe(true)
  expect(mock.remote.openaiAccountLogin.awaitLogin).toHaveBeenCalledWith(login.handle)
  await vi.waitFor(() => { expect(mock.remote.llmOpenaiAccount.discoverModels).toHaveBeenCalledOnce() })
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
  mock.remote.openaiAccountLogin.awaitLogin.mockRejectedValueOnce(new Error('Fixture exchange stopped'))
  mock.remote.openaiAccountLogin.status.mockRejectedValueOnce(new Error('Fixture status stopped'))
  mock.remote.openaiAccountLogin.signOut.mockRejectedValueOnce(new Error('Fixture sign-out stopped'))
  await expect(product.completeOpenAiSignIn(login.handle)).resolves.toBe(false)
  await expect(product.openAiStatus()).resolves.toEqual({ signedIn: false })
  await expect(product.signOutOpenAi()).resolves.toBeUndefined()
}, 60_000)

test('holds product telemetry to the captured account and current consent', async ({ mock, start }) => {
  vi.stubGlobal('__VERBOO_DESKTOP__', {})
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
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
    'preference_theme_system', 'completed', subject, 3, proof, undefined,
  ) })
  product.setTheme('dark')
  product.setFontSize('text', 15)
  product.setLocale('pt')
  product.openShortcuts()
  await vi.waitFor(() => {
    expect(product.hooks.preferences.getSnapshot()).toMatchObject({ theme: 'dark', locale: 'pt', fontSizes: { text: 15 } })
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('preference_language_pt', 'completed', subject, 3, proof, undefined)
  })
  const finish = conversation.beginProductAction('attachment_image')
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
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('attachment_image', 'completed', subject, 3, proof, undefined)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('stop_button', 'started', subject, 3, proof, undefined)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('message_queue_enter', 'started', subject, 3, proof,
    { provider: 'verboo', model: 'verboo/basic', effort: 'high' })
  await expect(product.signOut()).resolves.toBe(true)
  retired('completed')
  staleMessage?.()
  await vi.waitFor(() => { expect(product.hooks.product.getSnapshot().profile).toBeNull() })
  expect(mock.remote.verbooAnalytics.feature.mock.calls.some(([category, outcome]) => category === 'attachment_folder' && outcome === 'completed')).toBe(false)
  expect(mock.remote.verbooAnalytics.feature.mock.calls.some(([category]) => category === 'message_queue_button')).toBe(false)
}, 60_000)

test('closes the native payment form when its verified account signs out', async ({ mock, start }) => {
  const reply = Promise.withResolvers<boolean>()
  const open = vi.fn().mockReturnValue(reply.promise)
  const close = vi.fn(async () => {})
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
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('desktop_startup_recovered_timeout', 'completed', subject, 3, proof, undefined)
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

test('recovers a trial payment through its original attempt and refreshes plans after confirmation by the server', async ({ mock, start }) => {
  authenticated(mock)
  const at = new Date().toISOString()
  const trialId = 'fixture-trial' as TrialId
  const attemptId = 'fixture-trial-attempt' as TrialAttemptId
  const url = 'https://fixture.example.invalid/trial'
  const offer: TrialOffer = { id: 'fixture-trial-quote' as TrialOfferId, planId: plan.id, name: plan.name,
    paymentMethod: 'pix', pixAvailable: true, amountMinor: 100, renewalAmountMinor: 1000, currency: 'USD',
    interval: 'month', expiresAt: '2099-01-01T00:00:00Z', card: null, methods: ['card', 'pix'] }
  mock.unary('verboo/getTrialStatus', ok({ ok: true, data: { asOf: at, trials: [
    { id: trialId, groupId: plan.id, source: 'free_tokens', state: 'ending', tokensRemaining: 25 },
  ] } })).unary('verboo/trialOffer', missing)
    .unary('verboo/confirmTrialOffer', ok({ ok: true, data: { status: 'pending', attemptId, url: null } }))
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
  vi.spyOn(links, 'begin').mockImplementation(() => {})
  trial.selectTrialGroup(plan.id)
  await vi.waitFor(() => { expect(read().notices[0]?.id).toBe(trialId) })
  trial.showTrial()
  await vi.waitFor(() => { expect(read()).toMatchObject({ open: true, error: 'quote' }) })
  mock.unary('verboo/trialOffer', ok({ ok: true, data: offer }))
  trial.quoteTrial(plan.id, 'pix')
  await vi.waitFor(() => { expect(read().offer).toEqual(offer) })
  trial.confirmTrial('pix')
  await vi.waitFor(() => { expect(read()).toMatchObject({ paying: false, payment: { attemptId, status: 'pending' } }) })
  expect(mock.remote.verboo.confirmTrialOffer).toHaveBeenCalledWith(offer.id, 'pix', expect.any(String))
  trial.reopenTrial()
  await vi.waitFor(() => { expect(read().error).toBe('unconfirmed') })
  mock.unary('verboo/resumeTrialPayment', ok({ ok: true, data: { status: 'requires_action', attemptId, url } }))
  trial.reopenTrial()
  await vi.waitFor(() => { expect(open).toHaveBeenCalledWith(url, { notice: false }) })
  expect(mock.remote.verboo.resumeTrialPayment.mock.calls).toEqual([[attemptId, trialId], [attemptId, trialId]])
  expect(mock.remote.verboo.confirmTrialOffer).toHaveBeenCalledOnce()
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
  const speed: SpeedFrame = { at, stale: false, measurement: { at, value: 42, quality: 'measured', partial: false, previous: false } }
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

test('publishes allowance and usage refresh only to the current account resource readers', async ({ mock, start }) => {
  authenticated(mock, 'fixture-grant' as AccountCredentialRevision)
  mock.unary('verboo/getStamina', missing).unary('verboo/getUsageWindows', missing).unary('llmOpenaiAccount/usage', missing)
  const client = await start()
  const product = await verified(client)
  const state = product.hooks.product.getSnapshot()
  const plans = page(client, 'verboo.plan') as PlanUsageActions
  const resources = [
    { address: staminaAddress(state), refresh: product.refreshStamina, request: 'verboo/getStamina' },
    { address: usageWindowsAddress(state), refresh: plans.refreshUsageWindows, request: 'verboo/getUsageWindows' },
    { address: subscriptionUsageAddress(state), refresh: product.refreshSubscriptionUsage, request: 'llmOpenaiAccount/usage' },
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

test('routes the first desktop draft, plugin command and model selection through their owning conversation', async ({ mock, start }) => {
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
  mock.load(sessionWorld)
    .unary('session/list', ok({ items: [{ sessionId: id, updatedAt: 1, running: false, blank: true, agentAvailable: true }] }))
    .unary('session/create', ok({ sessionId: id, reused: true }))
    .stream('session/follow', followScript(ok({ cursor: -1, records: [], hasMore: false,
      projections: { asOfSeq: -1, values: { modelSelection: { next: null } } } })))
    .stream('workspace/follow', openStream([{ type: 'baseline', value: { items: [workspace],
      archivedSessionIds: [], pinnedSessionIds: [] } }]))
    .unary('commands/list', ok([])).unary('skills/list', ok([]))
    .unary('verboo/pluginCatalog', ok([])).unary('verboo/listPlugins', ok({ ok: true, value: [] }))
    .unary('session/modelCatalog', ok({ default: inherited, routableProviders: [provider], failures: [],
      groups: [{ id: provider, name: 'Verboo', models: [{ id: inherited.model, name: 'Basic' }, { id: chosen.model, name: 'Pro' }] }] }))
    .unary('session/selectModel', ok({ selected: chosen })).unary('verbooAnalytics/status', ok(consent))
    .unary('verbooAnalytics/feature', ok(undefined))
  const client = await start()
  const product = await verified(client)
  const t = client.ctx.locale.bind('verboo')
  product.openSession(id)
  await vi.waitFor(() => {
    expect(client.ctx.sessions.binding(id)?.session.getSnapshot()).toMatchObject({ blank: true, openState: 'open' })
    expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('preference_theme_system', 'completed', subject, 3, proof, undefined)
  })
  const scope = client.ctx.sessions.scope(id)
  if (scope === undefined) throw new Error('Desktop conversation scope was released')
  const suggestion = client.ctx.slots.entries('conversation.input.dock').find(seat => seat.options.id === 'verboo.first-message')
  if (suggestion?.inject === undefined) throw new Error('First-message suggestion is missing')
  const suggest = suggestion.inject as (sessionId: SessionId) => { fillFirstMessage(text: string): void }
  const input = client.ctx.get('conversation')!.input.for(scope)
  const focus = vi.spyOn(input, 'focus')
  suggest('missing-fixture-session' as SessionId).fillFirstMessage('No session owns this draft')
  const text = t('firstReplySuggestionPrompt')
  suggest(id).fillFirstMessage(text)
  await vi.waitFor(() => {
    expect(input.state.getSnapshot().draft).toBe(text)
    expect(focus).toHaveBeenCalledOnce()
  })
  suggest(id).fillFirstMessage('A second suggestion preserves the active draft')
  expect(input.state.getSnapshot().draft).toBe(text)
  expect(mock.remote.session.prompt).not.toHaveBeenCalled()
  const panes = page(client, 'conversation') as PanesInjected
  const focused = panes.hooks.panes.getSnapshot().layout.focused
  panes.splitPane(focused, 'x')
  panes.splitPane(focused, 'y')
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('pane_split_right', 'started', subject, 3, proof, undefined)
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('pane_split_down', 'started', subject, 3, proof, undefined)
  const directory = client.ctx.modelDirectories.directoryFor(id)
  expect((await directory.load()).current).toEqual(inherited)
  client.ctx.uiConversation.beginMessageSubmission(id, 'click', 'queue', false)?.()
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'message_button', 'started', subject, 3, proof,
    { provider: 'verboo', model: inherited.model, effort: 'default', origin: 'inherited' },
  )
  await expect(directory.select(chosen)).resolves.toMatchObject({ ok: true })
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'model_choice', 'completed', subject, 3, proof,
    { provider: 'verboo', model: chosen.model, effort: 'default' },
  )
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('model_switch', 'completed', subject, 3, proof, undefined)
  client.ctx.commandUi.beginFeatureObservation('goal', id)('failed')
  expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith('goal', 'failed', subject, 3, proof, undefined)
  const trigger = client.ctx.inputTriggers.sessionOf(scope)
  const signal = new AbortController().signal
  const connections = page(client, 'verboo.connections') as PluginsInjected
  await expect(trigger.adjudicate('/plugin', signal, { attachments: 0 })).resolves.toBe('handled')
  expect(connections.hooks.connectionsNavigation.getSnapshot()).toEqual({ tab: 'plugins', projectId: workspaceId })
  await expect(trigger.adjudicate('/plugin install @fixture/tool', signal, { attachments: 0 })).resolves.toBe('handled')
  expect(connections.hooks.connectionsNavigation.getSnapshot()).toEqual({
    tab: 'plugins', projectId: workspaceId, importDraft: { kind: 'npm', value: '@fixture/tool' },
  })
  await client.flush()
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
  } satisfies DesktopUpdateBridge
  vi.stubGlobal('__VERBOO_UPDATE__', bridge)
  onTestFinished(() => { vi.unstubAllGlobals() })
  authenticated(mock)
  mock.unary('verbooAnalytics/status', ok(consent)).unary('verbooAnalytics/feature', ok(undefined))
  const client = await start()
  const product = await verified(client)
  await vi.waitFor(() => { expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
    'preference_theme_system', 'completed', subject, 3, proof, undefined,
  ) })
  const entry = client.ctx.slots.entries('sidebar').find(seat => seat.locale === 'verboo')
  if (entry?.inject === undefined) throw new Error('Verboo sidebar is missing')
  const injected: object = entry.inject()
  const updater = injected as {
    installDesktopUpdate(confirmed: boolean): Promise<void>
    retryDesktopUpdate(): Promise<void>
  }
  if (receive === undefined) throw new Error('Desktop updater never subscribed')
  const report = receive
  report({ phase: 'downloading', percent: 30 })
  report({ phase: 'ready', percent: 100 })
  await updater.installDesktopUpdate(true)
  await updater.retryDesktopUpdate()
  expect(bridge.install).toHaveBeenCalledExactlyOnceWith(true)
  expect(bridge.retry).toHaveBeenCalledOnce()
  const plans = mock.remote.verboo.getPlans.mock.calls.length
  const online = vi.spyOn(navigator, 'onLine', 'get')
  try {
    online.mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    await vi.waitFor(() => { expect(client.connection.state.getSnapshot()).toBe('disconnected') })
    expect(mock.remote.verboo.getPlans.mock.calls).toHaveLength(plans)
    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => {
      expect(product.hooks.product.getSnapshot().profile).toEqual(profile)
      expect(mock.remote.verboo.getPlans.mock.calls.length).toBeGreaterThan(plans)
      expect(mock.remote.verbooAnalytics.feature).toHaveBeenCalledWith(
        'desktop_connection_recovered', 'completed', subject, 3, proof, undefined,
      )
    })
  } finally {
    online.mockRestore()
  }
  expect(mock.remote.verbooAnalytics.feature.mock.calls.filter(([feature]) => feature.startsWith('desktop_update_')))
    .toEqual([['desktop_update_download', 'started', subject, 3, proof, undefined],
      ['desktop_update_download', 'completed', subject, 3, proof, undefined]])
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
  product.retryAccount()
  await vi.waitFor(() => { expect(state()).toMatchObject({ view: null, accountFailed: true }) })
  mock.remote.account.getState.mockRejectedValueOnce(new Error('Fixture carrier disconnected'))
  product.retryAccount()
  await vi.waitFor(() => { expect(mock.remote.account.getState).toHaveBeenCalledTimes(2) })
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
