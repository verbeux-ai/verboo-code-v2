// @vitest-environment jsdom
/** Exercise the product's plugin review and permission controls through Connections. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { InstalledPlugin, PluginCatalogEntry, PluginPreview, PluginResult } from '@deepseek-ai/dsh-api-verboo-product/plugin-types'
import { ConnectionsPanel, pluginImportDraft, type ConnectionsNavigation, type PluginsInjected } from '../src/client/Plugins.tsx'
import { en } from '../src/client/locales.ts'

vi.mock(import('../src/client/Connections.tsx'), async original => ({
  ...await original(), ConnectionsPage: ({ sections }: { sections?: ReactNode }) => <section aria-label="Accounts">{sections}</section>,
}))

const copy: Readonly<Record<string, string>> = en
const t = (key: string, values?: Record<string, unknown>) => (copy[key] ?? key).replace(/\{(\w+)\}/g, (_match, name: string) => {
  const value = values?.[name]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
})

const project = (title: string): WorkspaceView => ({
  workspaceId: title as WorkspaceView['workspaceId'], title, sessionIds: [], path: `/fixture/${title}`,
  createdAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z',
})
const alpha = project('Alpha')
const beta = project('Beta')
const preview: PluginPreview = { token: 'fixture-reviewed', title: 'Reviewed plugin', source: 'example/reviewed',
  revision: '1234567890abcdef', skills: [{ name: 'review', description: 'Review a document' }] }
const popularity: PluginCatalogEntry = { id: 'frontend-design', title: 'Frontend design', url: 'https://example.invalid/design',
  installs: 19223, version: '1.0.0', adapted: true }
const mcp: PluginCatalogEntry = { id: 'unlisted-mcp', title: 'Example tool service', url: 'https://example.invalid/mcp',
  mcp: { transport: 'streamable-http', url: 'https://example.invalid/mcp' } }

type Panel = ComponentProps<typeof ConnectionsPanel>

function fixture(options: { items?: WorkspaceView[]; navigation?: ConnectionsNavigation } = {}) {
  const state = {
    workspaces: { items: options.items ?? [alpha, beta], state: 'idle', phase: 'ready', error: null,
      pinnedSessionIds: [], archivedSessionIds: [] } satisfies WorkspaceSnapshot,
    navigation: options.navigation ?? { tab: 'plugins' },
  }
  const showConnections = vi.fn<PluginsInjected['showConnections']>()
  const readPluginCatalog = vi.fn<PluginsInjected['readPluginCatalog']>().mockResolvedValue([popularity, mcp])
  const listPlugins = vi.fn<PluginsInjected['listPlugins']>().mockResolvedValue({ ok: true, value: [] })
  const pickPluginFolder = vi.fn<PluginsInjected['pickPluginFolder']>().mockResolvedValue(null)
  const inspectPlugin = vi.fn<PluginsInjected['inspectPlugin']>().mockResolvedValue({ ok: true, value: preview })
  const installPlugin = vi.fn<PluginsInjected['installPlugin']>()
  const removePlugin = vi.fn<PluginsInjected['removePlugin']>().mockResolvedValue({ ok: true, value: true })
  const owned: Pick<Panel, 't' | 'useConnectionsNavigation' | 'usePluginWorkspaces' | 'usePreferences'
  | 'useExternalStatus' | 'useClaudeStatus' | 'showConnections' | 'listPlugins' | 'readPluginCatalog' | 'pickPluginFolder' | 'inspectPlugin' | 'installPlugin' | 'removePlugin'> = {
    t, useConnectionsNavigation: select => select(state.navigation), usePluginWorkspaces: select => select(state.workspaces),
    usePreferences: select => select({ locale: 'en', theme: 'system', languages: [],
      fontSizes: { text: 14, code: 13, terminal: 13 }, conversationWidth: 'standard', canSetConversationWidth: true }),
    useExternalStatus: select => select({ signedIn: false }), useClaudeStatus: select => select({ connected: false, installed: true }),
    showConnections, readPluginCatalog, listPlugins, pickPluginFolder, inspectPlugin, installPlugin, removePlugin,
  }
  return { props: owned as Panel, state, readPluginCatalog, listPlugins, pickPluginFolder, inspectPlugin,
    installPlugin, removePlugin, showConnections }
}

const button = (name: string) => screen.getByRole('button', { name })
const article = (title: string) => within(screen.getByRole('heading', { name: title }).closest<HTMLElement>('article')!)
const review = async () => within(await screen.findByRole('dialog', { name: en.pluginsInstall }))

afterEach(cleanup)

it.each([
  ['install https://github.com/example/skills', { kind: 'github', value: 'https://github.com/example/skills' }],
  ['install\t@sample/skills', { kind: 'npm', value: '@sample/skills' }], ['install ', undefined], ['remove sample', undefined],
] as const)('parses the registered installation command %s', (command, expected) => {
  expect(pluginImportDraft(command)).toEqual(expected)
})

it('switches between Accounts and Plugins with the selected project and restores focus', async () => {
  const f = fixture({ navigation: { tab: 'accounts', projectId: alpha.workspaceId, suggestedToolkit: 'github' } })
  const view = render(<ConnectionsPanel {...f.props} />)
  const pluginTab = button(en.plugins)
  fireEvent.click(pluginTab)
  expect(f.showConnections).toHaveBeenCalledExactlyOnceWith({ tab: 'plugins', projectId: alpha.workspaceId })
  f.state.navigation = { tab: 'plugins', projectId: alpha.workspaceId }
  view.rerender(<ConnectionsPanel {...f.props} />)
  expect(button(en.plugins)).toBe(document.activeElement)
  expect(button(en.plugins).getAttribute('aria-current')).toBe('page')
  fireEvent.click(button(en.plugins))
  expect(f.showConnections).toHaveBeenCalledTimes(1)
  await screen.findByRole('heading', { name: mcp.title })
  fireEvent.click(article(mcp.title).getByRole('button', { name: en.pluginsConfigureMcp }))
  expect(f.showConnections).toHaveBeenLastCalledWith({ tab: 'accounts', projectId: alpha.workspaceId,
    mcpPreset: { name: mcp.id, configuration: mcp.mcp } })
  fireEvent.click(article(popularity.title).getByRole('button', { name: en.pluginsReview }))
  expect((await review()).getByRole<HTMLSelectElement>('combobox', { name: en.pluginsProject }).value).toBe(alpha.workspaceId)
})

it('keeps Providers between Accounts and Plugins, without the actions of either', () => {
  const f = fixture({ navigation: { tab: 'accounts' } })
  const view = render(<ConnectionsPanel {...f.props} />)
  expect(within(screen.getByRole('navigation', { name: en.connections })).getAllByRole('button').map(item => item.textContent))
    .toEqual([en.connectionsAccountsMcp, en.connectionsProviders, en.plugins])
  expect(screen.queryByRole('group', { name: 'Claude' })).toBeNull()
  fireEvent.click(button(en.connectionsProviders))
  expect(f.showConnections).toHaveBeenCalledExactlyOnceWith({ tab: 'providers' })
  f.state.navigation = { tab: 'providers' }
  view.rerender(<ConnectionsPanel {...f.props} />)
  expect(button(en.connectionsProviders)).toBe(document.activeElement)
  expect(screen.getByRole('group', { name: 'ChatGPT' })).toBeTruthy()
  expect(screen.getByRole('group', { name: 'Claude' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.mcpAdd })).toBeNull()
})

it('opens an MCP configuration without assigning a project when none was requested', async () => {
  const f = fixture()
  render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: mcp.title })
  fireEvent.click(article(mcp.title).getByRole('button', { name: en.pluginsConfigureMcp }))
  expect(f.showConnections).toHaveBeenCalledExactlyOnceWith({ tab: 'accounts', mcpPreset: { name: mcp.id, configuration: mcp.mcp } })
})

it('retries a failed catalog load while preserving a previously read installation list', async () => {
  const f = fixture()
  const installed: InstalledPlugin = { ...preview, id: 'fixture-installed', scope: { kind: 'profile' } }
  f.readPluginCatalog.mockRejectedValueOnce(new Error('Fixture catalog unavailable'))
  f.listPlugins.mockResolvedValueOnce({ ok: true, value: [installed] })
    .mockResolvedValueOnce({ ok: false, code: 'storage-error' }).mockRejectedValueOnce(new Error('Fixture list unavailable'))
  render(<ConnectionsPanel {...f.props} />)
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  await screen.findByText(en.pluginsStorageError)
  fireEvent.click(button(en.pluginsInstalled))
  expect(screen.getByRole('heading', { name: installed.title })).toBeTruthy()
  await act(async () => { fireEvent.click(button(en.retry)) })
  expect(f.listPlugins).toHaveBeenCalledTimes(2)
  expect(screen.getByText(en.pluginsStorageError)).toBeTruthy()
  expect(screen.getByRole('heading', { name: installed.title })).toBeTruthy()
  await act(async () => { fireEvent.click(button(en.retry)) })
  expect(f.listPlugins).toHaveBeenCalledTimes(3)
  expect(screen.getByText(en.pluginsStorageError)).toBeTruthy()
  expect(screen.getByRole('heading', { name: installed.title })).toBeTruthy()
  await act(async () => { fireEvent.click(button(en.retry)) })
  expect(screen.getByText(en.pluginsEmpty)).toBeTruthy()
  expect(screen.queryByText(en.pluginsStorageError)).toBeNull()
})

it('does not show results from a catalog read abandoned by navigation', async () => {
  const f = fixture()
  const saved = Promise.withResolvers<PluginResult<InstalledPlugin[]>>()
  f.listPlugins.mockReturnValueOnce(saved.promise)
  const view = render(<ConnectionsPanel {...f.props} />)
  f.state.navigation = { tab: 'accounts' }
  view.rerender(<ConnectionsPanel {...f.props} />)
  await act(async () => { saved.resolve({ ok: false, code: 'storage-error' }) })
  expect(screen.getByRole('region', { name: 'Accounts' })).toBeTruthy()
  expect(screen.queryByText(en.pluginsStorageError)).toBeNull()
})

it('reviews a catalog item before applying the selected project scope once', async () => {
  const f = fixture()
  const checked = Promise.withResolvers<PluginResult<PluginPreview>>()
  f.inspectPlugin.mockReturnValueOnce(checked.promise)
  const updated: InstalledPlugin = { ...preview, id: 'installed-plugin', scope: { kind: 'project', workspaceId: beta.workspaceId } }
  f.listPlugins.mockResolvedValue({ ok: true, value: [{ ...updated, title: 'Previous version' }] })
  f.installPlugin.mockResolvedValue({ ok: true, value: updated })
  render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  expect(screen.getByText(en.pluginsRankSource)).toBeTruthy()
  expect(article(popularity.title).getByText(en.pluginsFrontendDesignDescription)).toBeTruthy()
  expect(article(popularity.title).getByText(/19,223/)).toBeTruthy()
  const start = article(popularity.title).getByRole('button', { name: en.pluginsReview })
  fireEvent.click(start)
  expect(start.getAttribute('aria-busy')).toBe('true')
  expect(f.inspectPlugin).toHaveBeenCalledExactlyOnceWith({ kind: 'catalog', id: popularity.id }, expect.any(AbortSignal))
  expect(f.installPlugin).not.toHaveBeenCalled()
  await act(async () => { checked.resolve({ ok: true, value: preview }) })
  const dialog = await review()
  const install = dialog.getByRole('button', { name: en.pluginsInstall })
  expect(install.hasAttribute('disabled')).toBe(true)
  expect(dialog.getByText('example/reviewed · 1234567890ab')).toBeTruthy()
  expect(dialog.getByText('Review a document')).toBeTruthy()
  fireEvent.change(dialog.getByRole('combobox', { name: en.pluginsProject }), { target: { value: beta.workspaceId } })
  fireEvent.click(install)
  await vi.waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(f.installPlugin).toHaveBeenCalledExactlyOnceWith(preview.token, { kind: 'project', workspaceId: beta.workspaceId })
  expect(screen.getByText(en.pluginsInstalledNotice)).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Previous version' })).toBeNull()
  expect(article(updated.title).getByText(`${en.pluginsProject} · ${beta.title}`)).toBeTruthy()
})

it('prefills a new installation command when Plugins is already open', async () => {
  const f = fixture()
  const view = render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  f.state.navigation = { tab: 'plugins', importDraft: { kind: 'npm', value: '@sample/first' } }
  view.rerender(<ConnectionsPanel {...f.props} />)
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: en.pluginsNpm })
  expect(input.value).toBe('@sample/first')
  f.state.navigation = { tab: 'plugins', importDraft: { kind: 'npm', value: '@sample/second' } }
  view.rerender(<ConnectionsPanel {...f.props} />)
  expect(input.value).toBe('@sample/second')
  expect(f.inspectPlugin).not.toHaveBeenCalled()
})

it.each(['github', 'npm'] as const)('reviews a typed %s source and keeps its failed draft editable', async (kind) => {
  const f = fixture()
  const checked = Promise.withResolvers<PluginResult<PluginPreview>>()
  f.inspectPlugin.mockReturnValue(checked.promise)
  render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  fireEvent.click(button(en.pluginsImport))
  fireEvent.click(button(kind === 'github' ? en.pluginsGitHub : en.pluginsNpm))
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: kind === 'github' ? en.pluginsGitHub : en.pluginsNpm })
  const submit = within(input.closest('form')!).getByRole('button', { name: en.pluginsReview })
  expect(submit.hasAttribute('disabled')).toBe(true)
  const value = kind === 'github' ? 'https://github.com/example/skills' : '@sample/skills'
  fireEvent.change(input, { target: { value: ` ${value} ` } })
  fireEvent.click(submit)
  expect(f.inspectPlugin).toHaveBeenCalledExactlyOnceWith(kind === 'github' ? { kind, url: value } : { kind, spec: value }, expect.any(AbortSignal))
  expect(submit.getAttribute('aria-busy')).toBe('true')
  await act(async () => { checked.resolve({ ok: false, code: 'integrity-mismatch' }) })
  expect(screen.getByText(en.pluginsIntegrityMismatch)).toBeTruthy()
  expect(input.value.trim()).toBe(value)
  expect(input.hasAttribute('disabled')).toBe(false)
  fireEvent.click(within(input.closest('form')!).getByRole('button', { name: en.cancel }))
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(f.installPlugin).not.toHaveBeenCalled()
})

it('handles folder selection cancellation and a later failure without importing a plugin', async () => {
  const f = fixture()
  const selection = Promise.withResolvers<string | null>()
  f.pickPluginFolder.mockReturnValueOnce(selection.promise).mockResolvedValueOnce('/fixture/review-folder')
  f.inspectPlugin.mockRejectedValueOnce(new Error('Fixture inspection unavailable'))
  render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  const pick = () => {
    fireEvent.click(button(en.pluginsImport))
    fireEvent.click(button(en.pluginsFolder))
  }
  pick()
  expect(button(en.pluginsImport).getAttribute('aria-busy')).toBe('true')
  await act(async () => { selection.resolve(null) })
  expect(f.inspectPlugin).not.toHaveBeenCalled()
  pick()
  await screen.findByText(en.pluginsSourceUnavailable)
  expect(f.inspectPlugin).toHaveBeenCalledExactlyOnceWith({ kind: 'folder', path: '/fixture/review-folder' }, expect.any(AbortSignal))
  expect(f.installPlugin).not.toHaveBeenCalled()
})

it.each(['success', 'failure'] as const)('ignores a late inspection %s after navigating to Accounts', async (outcome) => {
  const f = fixture()
  const checked = Promise.withResolvers<PluginResult<PluginPreview>>()
  f.inspectPlugin.mockReturnValueOnce(checked.promise)
  const view = render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  fireEvent.click(article(popularity.title).getByRole('button', { name: en.pluginsReview }))
  const signal = f.inspectPlugin.mock.lastCall?.[1]
  expect(signal?.aborted).toBe(false)
  fireEvent.click(button(en.connectionsAccountsMcp))
  expect(f.showConnections).toHaveBeenCalledExactlyOnceWith({ tab: 'accounts' })
  f.state.navigation = { tab: 'accounts', mcpPreset: { name: 'fixture', configuration: { transport: 'streamable-http', url: 'https://example.invalid' } } }
  view.rerender(<ConnectionsPanel {...f.props} />)
  expect(signal?.aborted).toBe(true)
  await act(async () => {
    if (outcome === 'success') checked.resolve({ ok: true, value: preview })
    else checked.reject(new Error('Fixture work ended after cancellation'))
  })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button(en.connectionsAccountsMcp)).toBe(document.activeElement)
})

it('keeps the approval visible after a storage failure and discards an expired review', async () => {
  const f = fixture({ items: [alpha], navigation: { tab: 'plugins', projectId: beta.workspaceId } })
  const pending = Promise.withResolvers<PluginResult<InstalledPlugin>>()
  f.installPlugin.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('Fixture storage unavailable'))
    .mockResolvedValueOnce({ ok: false, code: 'preview-expired' })
  render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  fireEvent.click(article(popularity.title).getByRole('button', { name: en.pluginsReview }))
  const dialog = await review()
  expect(dialog.getByRole<HTMLSelectElement>('combobox', { name: en.pluginsProject }).value).toBe(alpha.workspaceId)
  fireEvent.click(dialog.getByRole('radio', { name: en.pluginsProfile }))
  expect(dialog.getByText(en.pluginsProfileDescription)).toBeTruthy()
  fireEvent.click(dialog.getByRole('radio', { name: en.pluginsProject }))
  const install = dialog.getByRole('button', { name: en.pluginsInstall })
  fireEvent.click(install)
  expect(dialog.getByRole('status', { name: en.loading })).toBeTruthy()
  expect(install.hasAttribute('disabled')).toBe(true)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(screen.getByRole('dialog')).toBeTruthy()
  await act(async () => { pending.resolve({ ok: false, code: 'storage-error' }) })
  expect(dialog.getByText(en.pluginsStorageError)).toBeTruthy()
  fireEvent.click(install)
  await vi.waitFor(() => { expect(dialog.getByText(en.pluginsStorageError)).toBeTruthy() })
  fireEvent.click(install)
  await screen.findByText(en.pluginsPreviewExpired)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(f.installPlugin.mock.calls).toEqual(Array.from({ length: 3 }, () => [preview.token, { kind: 'project', workspaceId: alpha.workspaceId }]))
})

it('requires explicit profile approval when no project is available', async () => {
  const f = fixture({ items: [] })
  const plugin: InstalledPlugin = { ...preview, id: 'profile-plugin', version: '2.0.0', scope: { kind: 'profile' } }
  f.installPlugin.mockResolvedValue({ ok: true, value: plugin })
  render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  const begin = article(popularity.title).getByRole('button', { name: en.pluginsReview })
  fireEvent.click(begin)
  let dialog = await review()
  expect(dialog.getByRole('radio', { name: en.pluginsProject }).hasAttribute('disabled')).toBe(true)
  expect(dialog.getByRole<HTMLInputElement>('radio', { name: en.pluginsProfile }).checked).toBe(true)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(begin)
  dialog = await review()
  fireEvent.click(dialog.getByRole('button', { name: en.cancel }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(f.installPlugin).not.toHaveBeenCalled()
  fireEvent.click(begin)
  dialog = await review()
  fireEvent.click(dialog.getByRole('button', { name: en.pluginsInstall }))
  await screen.findByText(en.pluginsInstalledNotice)
  expect(f.installPlugin).toHaveBeenCalledExactlyOnceWith(preview.token, { kind: 'profile' })
  expect(article(plugin.title).getByText(`${plugin.source} · ${plugin.version}`)).toBeTruthy()
})

it('removes only the selected installation and preserves other scopes through failures', async () => {
  const f = fixture()
  const one: InstalledPlugin = { id: 'profile-one', title: 'Profile plugin', source: 'fixture/profile',
    skills: [{ name: 'check', description: 'Review this task' }], scope: { kind: 'profile' } }
  const two: InstalledPlugin = { ...one, id: 'retired-project', title: 'Retired project plugin',
    scope: { kind: 'project', workspaceId: 'retired-project' } }
  f.listPlugins.mockResolvedValue({ ok: true, value: [one, two] })
  const pending = Promise.withResolvers<PluginResult<boolean>>()
  f.removePlugin.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('Fixture unavailable'))
  render(<ConnectionsPanel {...f.props} />)
  await screen.findByRole('heading', { name: popularity.title })
  fireEvent.click(button(en.pluginsInstalled))
  expect(article(one.title).getByText(one.source)).toBeTruthy()
  expect(article(two.title).getByText(en.pluginsProjectUnavailable)).toBeTruthy()
  const opener = article(two.title).getByRole('button', { name: en.pluginsRemove })
  const open = () => {
    fireEvent.click(opener)
    return within(screen.getByRole('dialog', { name: en.pluginsRemove }))
  }
  let dialog = open()
  expect(dialog.getByText(two.title)).toBeTruthy()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  dialog = open()
  fireEvent.click(dialog.getByRole('button', { name: en.cancel }))
  expect(f.removePlugin).not.toHaveBeenCalled()
  dialog = open()
  const remove = dialog.getByRole('button', { name: en.pluginsRemove })
  fireEvent.click(remove)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(remove.hasAttribute('disabled')).toBe(true)
  await act(async () => { pending.resolve({ ok: false, code: 'project-unavailable' }) })
  expect(dialog.getByText(en.pluginsProjectUnavailable)).toBeTruthy()
  fireEvent.click(remove)
  await dialog.findByText(en.pluginsStorageError)
  fireEvent.click(remove)
  await vi.waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(screen.queryByRole('heading', { name: two.title })).toBeNull()
  expect(screen.getByRole('heading', { name: one.title })).toBeTruthy()
  expect(f.removePlugin.mock.calls).toEqual([[two.id], [two.id], [two.id]])
})
