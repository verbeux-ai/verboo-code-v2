import { afterEach, expect, it, vi } from 'vitest'
import { auth } from '@modelcontextprotocol/client'
import { beginMcpOAuth, completeMcpOAuth, createMcpOAuthProvider, type McpOAuthSlot, type McpOAuthStore } from '../src/verboo-oauth.ts'

vi.mock('@modelcontextprotocol/client', async importOriginal => ({
  ...await importOriginal<typeof import('@modelcontextprotocol/client')>(),
  auth: vi.fn(),
}))

afterEach(() => { vi.mocked(auth).mockReset() })

function store() {
  const values = new Map<McpOAuthSlot, string>()
  const persistence: McpOAuthStore = {
    read: slot => Promise.resolve(values.get(slot)),
    write: (slot, value) => { values.set(slot, value); return Promise.resolve() },
    clear: (slot) => { values.delete(slot); return Promise.resolve() },
  }
  return { values, persistence }
}

it('treats an unreadable grant as absent and refuses to redeem without a verifier', async () => {
  const { persistence, values } = store()
  values.set('tokens', 'interrupted write')
  const provider = createMcpOAuthProvider({ store: persistence, clientName: 'Fixture' })
  expect(provider.clientMetadata.redirect_uris).toEqual([])
  expect(await provider.storedTokens()).toBeUndefined()
  await expect(provider.codeVerifier()).rejects.toThrow('no PKCE verifier is stored')
  await provider.saveCodeVerifier('current-fixture-verifier')
  expect(await provider.codeVerifier()).toBe('current-fixture-verifier')
})

it('returns the current redirect or requires a fresh interactive sign-in', async () => {
  const { persistence } = store()
  const provider = createMcpOAuthProvider({
    store: persistence, clientName: 'Fixture', redirectUrl: 'http://127.0.0.1:1234/callback', scope: 'read',
  })
  expect(provider.clientMetadata.redirect_uris).toEqual(['http://127.0.0.1:1234/callback'])
  expect(provider.clientMetadata.scope).toBe('read')
  const endpoint = 'https://mcp.example.test/mcp'
  const authorization = new URL('https://login.example.test/authorize')
  vi.mocked(auth).mockResolvedValueOnce('REDIRECT')
  await provider.redirectToAuthorization(authorization)
  await expect(beginMcpOAuth(provider, endpoint)).rejects.toThrow('no redirect URL was supplied')
  vi.mocked(auth).mockImplementationOnce(async () => {
    await provider.redirectToAuthorization(authorization)
    return 'REDIRECT'
  })
  expect(await beginMcpOAuth(provider, endpoint)).toEqual({ status: 'redirect', url: authorization.href })
  expect(provider.takeRedirect()).toBeUndefined()
  vi.mocked(auth).mockResolvedValueOnce('AUTHORIZED')
  expect(await beginMcpOAuth(provider, endpoint)).toEqual({ status: 'authorized' })
})

it('retains the issuer supplied by the callback when redeeming a code', async () => {
  const { persistence } = store()
  const provider = createMcpOAuthProvider({ store: persistence, clientName: 'Fixture' })
  vi.mocked(auth).mockResolvedValue('AUTHORIZED')
  const serverUrl = 'https://mcp.example.test/mcp'
  const issuer = 'https://login.example.test'
  await completeMcpOAuth(provider, serverUrl, 'fixture-code', issuer)
  await completeMcpOAuth(provider, serverUrl, 'other-fixture-code')
  expect(vi.mocked(auth).mock.calls).toEqual([
    [provider, { serverUrl, authorizationCode: 'fixture-code', iss: issuer }],
    [provider, { serverUrl, authorizationCode: 'other-fixture-code' }],
  ])
})
