// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type {
  CloudServer, CloudServerId, Connection, Connections, ConnectionId, ServerMcp, ServerMcpState, Toolkit,
} from '@deepseek-ai/dsh-api-verboo-product/types'
import type { CustomMcpServerView, McpServerProbe } from '@deepseek-ai/dsh-api-verboo-mcp/types'
import type { ProductSnapshot } from '../src/client/model.ts'
import { ConnectionsPage } from '../src/client/Connections.tsx'
import { en, pt, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const toolkit = (slug: string, name: string, available = true, authType: Toolkit['authType'] = 'oauth'): Toolkit => ({
  slug, name, available, authType,
})
const account = (id: string, toolkitSlug: string, label: string, status: Connection['status'] = 'connected'): Connection => ({
  id: id as ConnectionId, toolkit: toolkitSlug, label, status,
})
const server = (overrides: Partial<CustomMcpServerView> = {}): CustomMcpServerView => ({
  name: 'docs',
  transport: 'streamable-http',
  auth: 'headers',
  oauthSignedIn: false,
  url: 'https://mcp.example.com/mcp',
  headerNames: ['Authorization'],
  command: '',
  args: [],
  envNames: [],
  enabled: true,
  credentialRefs: ['VERBOO_MCP_DOCS_AUTHORIZATION'],
  createdAt: '2026-11-05T12:00:00Z',
  updatedAt: '2026-11-05T12:00:00Z',
  status: { state: 'connected', toolCount: 3, lastError: '', missing: [] },
  ...overrides,
})

function fixture(locale: 'pt' | 'en' | 'zh' = 'pt', overrides: Partial<ProductSnapshot> = {}) {
  const connections: Connections = {
    available: true,
    toolkits: [
      toolkit('github', 'GitHub'),
      toolkit('slack', 'Slack'),
      toolkit('notion', 'Notion'),
      toolkit('public_searxng', 'SearXNG', true, 'none'),
    ],
    accounts: [account('connection-1', 'github', 'Work')],
  }
  const state: ProductSnapshot = {
    view: null,
    profile: null,
    profilePreviouslyVerified: false,
    initialized: true,
    accountFailed: false,
    actionFailed: null,
    starting: false,
    plans: null,
    connections,
    plansFailed: false,
    connectionsFailed: false, servers: null, serversFailed: false,
    loadingPlans: false,
    loadingConnections: false,
    busy: null,
    handoff: null,
    handoffUntil: 0,
    connectedTarget: null,
    feedback: null,
    modelFailed: false,
    initializingModel: false,
    browserBlocked: false,
    navigationFailed: false,
    authorizationIds: [],
    mcpServers: [server()],
    loadingMcp: false,
    mcpFailed: false,
    mcpProbe: null,
    probingMcp: false,
    mcpError: null,
    ...overrides,
  }
  const copy: Readonly<Record<string, string>> = locale === 'pt' ? pt : locale === 'zh' ? zh : en
  const props: ComponentProps<typeof ConnectionsPage> = {
    useProduct: (selector: (snapshot: ProductSnapshot) => unknown) => selector(state),
    usePreferences: (
      selector: (snapshot: { locale: string; theme: string; languages: readonly { id: string; label: string }[] }) => unknown,
    ) => selector({ locale, theme: 'system', languages: [] }),
    useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
    t: (key: string, values?: Record<string, unknown>) => (copy[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => {
      const value = values?.[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    }),
    loadConnections: vi.fn(),
    start: vi.fn(),
    loadMcpServers: vi.fn(),
    serverMcp: vi.fn(async () => []),
    saveMcpServer: vi.fn(async () => true),
    deleteMcpServer: vi.fn(async () => true),
    setMcpEnabled: vi.fn(async () => true),
    probeMcpServer: vi.fn(async () => true),
    signInMcpServer: vi.fn(async () => true),
    setMcpToken: vi.fn(async () => true),
    signOutMcpServer: vi.fn(async () => true),
    clearMcpProbe: vi.fn(),
    connect: vi.fn(async () => true),
    disconnect: vi.fn(async () => true),
    reopenConnection: vi.fn(),
    dismiss: vi.fn(),
  } as ComponentProps<typeof ConnectionsPage>
  return { props, state }
}

describe('connections page structure', () => {
  it('filters the catalog when a conversation suggests a service', () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} suggestedToolkit="github" />)
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Slack' })).toBeNull()
  })

  it('keeps previous connections and provides sign-in or retry for a signed-out account', () => {
    const { props } = fixture('pt', { connectionsFailed: true, connectionsFailureReason: 'signed_out' })
    render(<ConnectionsPage {...props} />)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(pt.readAuthDescription)
    expect(alert.textContent).toContain(pt.readStale)
    fireEvent.click(screen.getByRole('button', { name: pt.readSignIn }))
    expect(props.start).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: pt.retry }))
    expect(props.loadConnections).toHaveBeenCalledOnce()
    expect(props.loadMcpServers).not.toHaveBeenCalled()
  })

  it('separates owned accounts, MCP servers and the catalog', () => {
    const { props } = fixture()
    const view = render(<ConnectionsPage {...props} />)
    expect(view.container.querySelector('[data-verboo-page="connections"]')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Conexões' })).toBeTruthy()
    expect(screen.getByText('Work')).toBeTruthy()
    // The page action owns MCP creation; the servers need no heading of their own.
    expect(screen.getByRole('button', { name: /Adicionar servidor MCP/ })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'docs' })).toBeTruthy()
  })

  it('hides the catalog items until a category is chosen', () => {
    const { props, state } = fixture()
    state.connections!.toolkits.push(toolkit('figma', 'Figma'), toolkit('stripe', 'Stripe'))
    render(<ConnectionsPage {...props} />)
    // Nothing is listed before a choice: only the category entries are offered.
    expect(screen.queryByRole('heading', { name: 'GitHub' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Figma' })).toBeNull()
    expect(screen.getByText('Escolha uma categoria para ver os serviços.')).toBeTruthy()
    const categories = screen.getByRole('group', { name: 'Filtrar por categoria' })
    expect(within(categories).getByRole('button', { name: /Desenvolvimento/ })).toBeTruthy()
    expect(within(categories).getByRole('button', { name: /Design/ })).toBeTruthy()
  })

  it('reveals one category at a time and returns to the category list', () => {
    const { props, state } = fixture()
    state.connections!.toolkits.push(toolkit('figma', 'Figma'), toolkit('stripe', 'Stripe'))
    render(<ConnectionsPage {...props} />)
    const categories = screen.getByRole('group', { name: 'Filtrar por categoria' })
    fireEvent.click(within(categories).getByRole('button', { name: /Desenvolvimento/ }))
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Figma' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Stripe' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Todas as categorias/ }))
    expect(screen.queryByRole('heading', { name: 'GitHub' })).toBeNull()
    expect(screen.getByText('Escolha uma categoria para ver os serviços.')).toBeTruthy()
    const reopened = screen.getByRole('group', { name: 'Filtrar por categoria' })
    fireEvent.click(within(reopened).getByRole('button', { name: /Design/ }))
    expect(screen.getByRole('heading', { name: 'Figma' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'GitHub' })).toBeNull()
  })

  it('searches across every category even while none is selected', () => {
    const { props, state } = fixture()
    state.connections!.toolkits.push(toolkit('figma', 'Figma'))
    render(<ConnectionsPage {...props} />)
    fireEvent.change(screen.getByLabelText('Buscar um serviço'), { target: { value: 'fig' } })
    expect(screen.getByRole('heading', { name: 'Figma' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'GitHub' })).toBeNull()
    expect(screen.getByText('1 resultado')).toBeTruthy()
  })

  it('reports an empty MCP section with an actionable next step', () => {
    const { props } = fixture('pt', { mcpServers: [] })
    render(<ConnectionsPage {...props} />)
    expect(screen.getByText(/Nenhum servidor MCP/)).toBeTruthy()
  })

  it('keeps a failed MCP read distinguishable from an empty one', () => {
    const { props } = fixture('pt', { mcpServers: null, mcpFailed: true })
    render(<ConnectionsPage {...props} />)
    expect(screen.queryByText(/Nenhum servidor MCP/)).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('shows missing credential references on the server card', () => {
    const { props } = fixture('pt', {
      mcpServers: [server({ status: { state: 'waiting-credentials', toolCount: 0, lastError: '', missing: ['VERBOO_MCP_DOCS_AUTHORIZATION'] } })],
    })
    render(<ConnectionsPage {...props} />)
    expect(screen.getByText(/VERBOO_MCP_DOCS_AUTHORIZATION/)).toBeTruthy()
  })
})

describe('mcp server editing', () => {
  it('opens the create dialog, validates the name and saves a valid definition', async () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Adicionar servidor MCP/ }))
    const dialog = screen.getByRole('dialog')
    const save = within(dialog).getByRole('button', { name: 'Salvar' })
    expect((save as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(within(dialog).getByLabelText('Nome do servidor'), { target: { value: 'new server' } })
    expect(within(dialog).getByText(/nome/i)).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText('Nome do servidor'), { target: { value: 'fresh' } })
    fireEvent.change(within(dialog).getByLabelText('URL do endpoint'), { target: { value: 'https://mcp.example.com/mcp' } })
    await Promise.resolve()
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Salvar' }).disabled).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))
    await vi.waitFor(() => {
      expect(props.saveMcpServer).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'fresh', transport: 'streamable-http', url: 'https://mcp.example.com/mcp' }),
      )
    })
  })

  it('edits an existing server with keys shown and secrets blank', async () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    const card = screen.getByRole('heading', { name: 'docs' }).closest('article')!
    fireEvent.click(within(card).getByRole('button', { name: 'Editar' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByLabelText<HTMLInputElement>('Nome do servidor').readOnly).toBe(true)
    expect(within(dialog).getByDisplayValue('Authorization')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))
    await vi.waitFor(() => {
      expect(props.saveMcpServer).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'docs', headers: { Authorization: '' } }),
      )
    })
  })

  it('tests a definition without saving it and renders the outcome', async () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Adicionar servidor MCP/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Nome do servidor'), { target: { value: 'fresh' } })
    fireEvent.change(within(dialog).getByLabelText('URL do endpoint'), { target: { value: 'https://mcp.example.com/mcp' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Testar conexão' }))
    await vi.waitFor(() => {
      expect(props.probeMcpServer).toHaveBeenCalled()
    })
    expect(props.saveMcpServer).not.toHaveBeenCalled()
  })

  it('renders a probe that connected but could not list tools differently from a connect failure', () => {
    const probe = (stage: McpServerProbe['stage']): McpServerProbe => ({
      ok: false,
      stage,
      message: 'diagnostic',
      serverName: null,
      serverVersion: null,
      toolNames: [],
      truncated: false,
      durationMs: 12,
    })
    const withProbe = (stage: McpServerProbe['stage']) => {
      const built = fixture('pt', { mcpProbe: probe(stage) })
      const view = render(<ConnectionsPage {...built.props} />)
      const card = view.container.querySelector('article')!
      fireEvent.click(within(card).getByRole('button', { name: 'Testar' }))
      return view.container.textContent ?? ''
    }
    const connectText = withProbe('connect')
    cleanup()
    const listText = withProbe('list')
    expect(connectText).toContain('Não foi possível conectar')
    expect(listText).toContain('a listagem de ferramentas falhou')
    expect(connectText).not.toBe(listText)
  })

  it('cancels a removal without calling the Host', () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    const card = screen.getByRole('heading', { name: 'docs' }).closest('article')!
    fireEvent.click(within(card).getByRole('button', { name: 'Remover' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(props.deleteMcpServer).not.toHaveBeenCalled()
  })

  it('confirms a removal before calling the Host', async () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    const card = screen.getByRole('heading', { name: 'docs' }).closest('article')!
    fireEvent.click(within(card).getByRole('button', { name: 'Remover' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover servidor' }))
    await vi.waitFor(() => {
      expect(props.deleteMcpServer).toHaveBeenCalledWith('docs')
    })
  })

  it('toggles a server without opening a dialog', async () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    const card = screen.getByRole('heading', { name: 'docs' }).closest('article')!
    fireEvent.click(within(card).getByRole('button', { name: 'Desativar docs' }))
    await vi.waitFor(() => {
      expect(props.setMcpEnabled).toHaveBeenCalledWith('docs', false)
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the Host reason when a save was refused', () => {
    const { props } = fixture('pt', {
      actionFailed: 'mcp-save',
      mcpError: 'name must match [A-Za-z0-9_-]{1,32}',
    })
    render(<ConnectionsPage {...props} />)
    const card = screen.getByRole('heading', { name: 'docs' }).closest('article')!
    fireEvent.click(within(card).getByRole('button', { name: 'Editar' }))
    expect(screen.getByRole('dialog').textContent).toContain('name must match')
  })
})

describe('secrets of a definition', () => {
  const note = 'Com um projeto na nuvem, eles também ficam cifrados no seu servidor.'
  it.each([0, 1])('says that they go to the server only when the account has one (%i)', (count) => {
    const machine = { id: 'server-1' as CloudServerId } as CloudServer
    const { props } = fixture('pt', { servers: { enabled: true, canBuy: true, waiting: 0, servers: Array<CloudServer>(count).fill(machine) } })
    render(<ConnectionsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Adicionar servidor MCP/ }))
    expect(screen.getByRole('dialog').textContent.includes(note)).toBe(count === 1)
  })
})

describe('owned service accounts', () => {
  it('shows the connection status and disconnects only after confirmation', async () => {
    const { props } = fixture('pt', {
      connections: {
        available: true,
        toolkits: [toolkit('github', 'GitHub')],
        accounts: [account('connection-1', 'github', 'Work', 'expired')],
      },
    })
    render(<ConnectionsPage {...props} />)
    expect(screen.getByText('Autorização expirada')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Desconectar' }))
    expect(props.disconnect).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Desconectar conta' }))
    await vi.waitFor(() => {
      expect(props.disconnect).toHaveBeenCalledWith('connection-1')
    })
  })

  it('reopens a pending authorization link', () => {
    const { props } = fixture('pt', {
      connections: {
        available: true,
        toolkits: [toolkit('github', 'GitHub')],
        accounts: [account('connection-1', 'github', 'Work', 'pending')],
      },
      authorizationIds: ['connection-1' as ConnectionId],
    })
    render(<ConnectionsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Abrir navegador novamente/ }))
    expect(props.reopenConnection).toHaveBeenCalledWith('connection-1')
  })

  it('offers the catalog connection flow and rejects a duplicate name', () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtrar por categoria' })).getByRole('button', { name: /Desenvolvimento/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Conectar GitHub' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Nome da conexão'), { target: { value: 'work' } })
    expect(within(dialog).getByText(/já tem uma conexão/)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Nome da conexão'), { target: { value: 'Personal' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Continuar no navegador/ }))
    expect(props.connect).toHaveBeenCalledWith('github', 'Personal')
  })

  it('labels a public service that needs no authorization', () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtrar por categoria' })).getByRole('button', { name: /Outros/ }))
    expect(screen.getByText('Disponível')).toBeTruthy()
  })
})

describe('english copy', () => {
  it('uses the same structure in English', () => {
    const { props } = fixture('en')
    render(<ConnectionsPage {...props} />)
    expect(screen.getByRole('button', { name: /Add MCP server/ })).toBeTruthy()
    expect(screen.getAllByText('Connected').length).toBeGreaterThan(0)
    expect(screen.getByText('Pick a category to see its services.')).toBeTruthy()
  })
})

describe('service brand marks', () => {
  /** The card head holding the service icon, for one revealed service. */
  const serviceHead = (name: string) =>
    screen.getByRole('heading', { name }).closest('div')!.parentElement!

  /** Reveal one catalog service by name and return its card. */
  const openService = (name: string) => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.change(screen.getByPlaceholderText('Buscar um serviço'), { target: { value: name } })
    return screen.getByRole('heading', { name }).closest('article')!
  }

  it('shows the catalog mark instead of the product glyph', () => {
    const { props } = fixture('pt', {
      connections: {
        available: true,
        toolkits: [{ ...toolkit('googledrive', 'Google Drive'), logo: 'https://logos.test/drive.svg' }],
        accounts: [],
      },
    })
    render(<ConnectionsPage {...props} />)
    fireEvent.change(screen.getByPlaceholderText('Buscar um serviço'), { target: { value: 'drive' } })
    const head = serviceHead('Google Drive')
    const mark = head.querySelector('img')!
    expect(mark.getAttribute('src')).toBe('https://logos.test/drive.svg')
    // The adjacent service name labels it, so the mark is decorative.
    expect(mark.getAttribute('alt')).toBe('')
    expect(mark.getAttribute('aria-hidden')).toBe('true')
    expect(head.querySelector('svg')).toBeNull()
  })

  it('keeps the product glyph when the catalog carries no mark', () => {
    openService('GitHub')
    const head = serviceHead('GitHub')
    expect(head.querySelector('img')).toBeNull()
    expect(head.querySelector('svg')).not.toBeNull()
  })

  it('falls back to the glyph when the mark cannot be loaded', () => {
    const { props } = fixture('pt', {
      connections: {
        available: true,
        toolkits: [{ ...toolkit('googledrive', 'Google Drive'), logo: 'https://logos.test/missing.svg' }],
        accounts: [],
      },
    })
    render(<ConnectionsPage {...props} />)
    fireEvent.change(screen.getByPlaceholderText('Buscar um serviço'), { target: { value: 'drive' } })
    const head = serviceHead('Google Drive')
    fireEvent.error(head.querySelector('img')!)
    expect(head.querySelector('img')).toBeNull()
    expect(head.querySelector('svg')).not.toBeNull()
  })

  it('shows the mark beside an owned account', () => {
    const { props } = fixture('pt', {
      connections: {
        available: true,
        toolkits: [{ ...toolkit('github', 'GitHub'), logo: 'https://logos.test/github.svg' }],
        accounts: [account('connection-1', 'github', 'Work')],
      },
    })
    render(<ConnectionsPage {...props} />)
    const section = screen.getByRole('heading', { name: 'Contas conectadas' }).closest('section')!
    expect(section.querySelector('img')?.getAttribute('src')).toBe('https://logos.test/github.svg')
  })

  it('names the account service from the catalog inside the same row', () => {
    const { props } = fixture('pt', {
      connections: {
        available: true,
        toolkits: [toolkit('github', 'GitHub')],
        accounts: [account('connection-1', 'github', 'Work'), account('connection-2', 'mystery', 'Other')],
      },
    })
    render(<ConnectionsPage {...props} />)
    expect(screen.getByText('GitHub')).not.toBeNull()
    // A toolkit the catalog no longer lists keeps its raw slug.
    expect(screen.getByText('mystery')).not.toBeNull()
  })
})

describe('OAuth for a custom MCP server', () => {
  const oauthFixture = (overrides: Partial<CustomMcpServerView> = {}) => {
    const base = fixture('pt', {
      mcpServers: [server({ auth: 'oauth', headerNames: ['Authorization'], ...overrides })],
      loadingMcp: false,
    })
    return base
  }

  it('offers a sign-in action and no header rows for an OAuth definition', () => {
    const { props } = oauthFixture()
    render(<ConnectionsPage {...props} />)
    expect(screen.getByRole('button', { name: /Entrar/ })).toBeTruthy()
    // The bearer value is the Host's, so the card names no header keys.
    expect(screen.queryByText(/1 cabeçalho/)).toBeNull()
  })

  it('asks the Host to begin the sign-in', () => {
    const { props } = oauthFixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Entrar/ }))
    expect(props.signInMcpServer).toHaveBeenCalledWith('docs')
  })

  it('replaces the sign-in action with sign-out once the definition holds a grant', () => {
    const { props } = oauthFixture({ oauthSignedIn: true })
    render(<ConnectionsPage {...props} />)
    expect(screen.queryByRole('button', { name: /^Entrar$/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Sair/ }))
    expect(props.signOutMcpServer).toHaveBeenCalledWith('docs')
  })

  it('stores a pasted token, and refuses to submit a blank one', () => {
    const { props } = oauthFixture()
    render(<ConnectionsPage {...props} />)
    const field = screen.getByLabelText('Ou cole um token')
    const submit = screen.getByRole('button', { name: 'Usar token' })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(field, { target: { value: '  abc123  ' } })
    expect((submit as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(submit)
    expect(props.setMcpToken).toHaveBeenCalledWith('docs', 'abc123')
  })

  it('hides the token fallback once the definition can authenticate', () => {
    const { props } = oauthFixture({ oauthSignedIn: true })
    render(<ConnectionsPage {...props} />)
    expect(screen.queryByLabelText('Ou cole um token')).toBeNull()
  })

  it('offers the header mode instead of OAuth on a stdio definition', () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Adicionar servidor MCP/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Comando' }))
    // A spawned process completes no redirect, so the mode picker does not exist.
    expect(within(dialog).queryByRole('button', { name: 'Entrar' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Cabeçalhos' })).toBeNull()
  })

  it('switches the editor between header and OAuth modes', () => {
    const { props } = fixture()
    render(<ConnectionsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Adicionar servidor MCP/ }))
    const dialog = screen.getByRole('dialog')
    // Headers is the default mode for an HTTP definition.
    expect(within(dialog).getByRole('button', { name: 'Cabeçalhos' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Entrar' }))
    expect(within(dialog).getByRole('button', { name: 'Entrar' }).getAttribute('aria-pressed')).toBe('true')
    // The header rows belong to the header mode only.
    expect(within(dialog).queryByRole('button', { name: /Adicionar cabeçalho/ })).toBeNull()
  })
})

describe('MCP servers on the servers of the user', () => {
  afterEach(() => { vi.useRealTimers() })

  const on = (states: readonly ServerMcpState[], name: string | null = 'Loja', id = 'server-1'): ServerMcp => ({
    server: id as CloudServerId, name, states,
  })
  async function shown(answers: readonly (readonly ServerMcp[])[], servers = [server()]) {
    vi.useFakeTimers()
    const { props } = fixture('pt', { mcpServers: servers })
    const left = [...answers]
    const read = vi.fn<(signal: AbortSignal) => Promise<readonly ServerMcp[]>>(
      async () => (left.length > 1 ? left.shift() : left[0]) ?? [],
    )
    const all = { ...props, serverMcp: read }
    const view = render(<ConnectionsPage {...all} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    return { view, read, all }
  }
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('says that one starts and then works there, and looks less often after that', async () => {
    const { read, view } = await shown([
      [on([{ name: 'docs', state: 'waiting' }])], [on([{ name: 'docs', state: 'starting' }])], [on([{ name: 'docs', state: 'ready' }])],
    ])
    expect(screen.getByText('Iniciando em Loja…')).toBeTruthy()
    await pass(2_000)
    expect(screen.getByText('Iniciando em Loja…')).toBeTruthy()
    await pass(2_000)
    expect(screen.getByText('Funciona em Loja')).toBeTruthy()
    await pass(14_000)
    expect(read).toHaveBeenCalledTimes(3)
    await pass(1_000)
    expect(read).toHaveBeenCalledTimes(4)
    view.unmount()
    expect(read.mock.calls[0]?.[0].aborted).toBe(true)
    await pass(60_000)
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('explains each failure with what the program or the service said', async () => {
    const failures: [ServerMcpState, string][] = [
      [{ name: 'docs', state: 'failed', reason: 'command_missing', detail: 'my-tool' }, 'O servidor não tem my-tool e não conseguiu instalar.'],
      [{ name: 'docs', state: 'failed', reason: 'stopped', detail: 'bad key' }, 'O programa parou no servidor. bad key'],
      [{ name: 'docs', state: 'failed', reason: 'refused' }, 'O serviço recusou a chave ou o login vindo do servidor.'],
      [{ name: 'docs', state: 'failed', reason: 'unreachable', detail: '' }, 'O servidor não conseguiu acessar o serviço.'],
      [{ name: 'docs', state: 'failed', detail: 'odd' }, ' odd'],
    ]
    for (const [state, text] of failures) {
      const { view } = await shown([[on([state], null)]])
      expect(screen.getByText('Não funciona em Servidor')).toBeTruthy()
      expect([...view.container.querySelectorAll('p')].map(one => one.textContent)).toContain(text)
      view.unmount()
    }
  })

  it('names every server, and says once that one stays on this computer', async () => {
    const { view } = await shown([[
      on([{ name: 'docs', state: 'ready' }, { name: 'files', state: 'local' }]),
      on([{ name: 'docs', state: 'failed', reason: 'stopped' }, { name: 'files', state: 'local' }], 'Blog', 'server-2'),
    ]], [server(), server({ name: 'files' }), server({ name: 'off', enabled: false })])
    expect(screen.getByText('Funciona em Loja')).toBeTruthy()
    expect(screen.getByText('Não funciona em Blog')).toBeTruthy()
    expect(screen.getAllByText('Só neste computador, porque usa um arquivo ou endereço dele')).toHaveLength(1)
    expect(view.container.textContent).not.toContain('off em')
  })

  it('reads again after a change, and nothing without definitions or behind another window', async () => {
    const { all, read, view } = await shown([[on([{ name: 'docs', state: 'ready' }])]])
    const use = (servers: CustomMcpServerView[] | null) => {
      const { state } = fixture('pt', { mcpServers: servers })
      view.rerender(<ConnectionsPage {...all} useProduct={selector => selector(state)} />)
    }
    use([server({ status: { state: 'reconnecting', toolCount: 0, lastError: '', missing: [] } })])
    await pass(0)
    expect(read).toHaveBeenCalledTimes(1)
    use([server({ updatedAt: '2026-11-06T12:00:00Z' })])
    await pass(0)
    expect(read).toHaveBeenCalledTimes(2)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await pass(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Funciona em Loja')).toBeTruthy()
    visibility.mockRestore()
    await pass(15_000)
    expect(read).toHaveBeenCalledTimes(3)
    use(null)
    await pass(60_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(screen.queryByText('Funciona em Loja')).toBeNull()
  })
})
