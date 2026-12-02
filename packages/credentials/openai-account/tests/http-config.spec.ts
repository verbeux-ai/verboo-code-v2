import { afterEach, expect, it, vi } from 'vitest'
import { deploymentOf } from '../src/config.ts'
import { AccountHttp, operation } from '../src/http.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const endpoint = 'https://auth.example.test/token'

it.each([
  ['token', 'is not an absolute URL'],
  ['http://127.0.0.1:1234/token', 'is not an allowed OAuth endpoint'],
  ['https://fixture:dummy@auth.example.test/token', 'is not an allowed OAuth endpoint'],
  ['https://auth.example.test/token?extra=true', 'is not an allowed OAuth endpoint'],
  ['https://auth.example.test/token#extra', 'is not an allowed OAuth endpoint'],
])('rejects an invalid token endpoint %s', (tokenUrl, detail) => {
  expect(() => deploymentOf({ tokenUrl })).toThrow(`tokenUrl ${detail}`)
})

it('allows an explicitly enabled loopback fixture and deduplicates its scopes', () => {
  expect(deploymentOf({
    tokenUrl: 'http://127.0.0.1:1234/token', allowLoopbackHttp: true,
    scopes: ['openid', 'offline_access', 'openid'],
  })).toMatchObject({
    tokenUrl: 'http://127.0.0.1:1234/token',
    authorizeUrl: 'https://auth.openai.com/oauth/authorize',
    scopes: ['openid', 'offline_access'],
  })
})

it.each([
  { scopes: [] }, { scopes: ['openid', 'offline_access', ' '] },
  { scopes: ['offline_access'] }, { scopes: ['openid'] },
])(
  'rejects incomplete OAuth scopes $scopes',
  ({ scopes }) => { expect(() => deploymentOf({ scopes })).toThrow('scopes must') },
)

it('requires a non-blank public client identifier', () => {
  expect(() => deploymentOf({ clientId: ' ' })).toThrow('clientId must not be blank')
})

it('accepts a successful revocation response without a body and forbids redirects', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetch)
  const result = await new AccountHttp(1000).json(endpoint, { method: 'POST' }, operation(new AbortController().signal))
  expect(result).toEqual({ status: 204, body: undefined })
  expect(fetch).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({ method: 'POST', redirect: 'error' }))
})

it('drops non-JSON provider text from the failure sent to the sign-in surface', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('private provider text')))
  const failure = new AccountHttp(1000).json(endpoint, {}, operation(new AbortController().signal))
  await expect(failure).rejects.toMatchObject({ code: 'invalid_response', message: '[OI] account: invalid_response' })
})

it.each([
  ['caller', 'request_cancelled'],
  ['deadline', 'request_timeout'],
] as const)('classifies an abort from the %s while the token response is being read', async (source, code) => {
  const caller = new AbortController()
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const response = new Response()
  const reading = Promise.withResolvers<undefined>()
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
    const signal = init?.signal
    vi.spyOn(response, 'text').mockImplementation(() => {
      reading.resolve(undefined)
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(new DOMException('body aborted', 'AbortError')) }, { once: true })
      })
    })
    return response
  }))
  const request = new AccountHttp(1000).json(endpoint, {}, operation(caller.signal))
  await reading.promise
  const controller = source === 'caller' ? caller : deadline
  controller.abort()
  await expect(request).rejects.toMatchObject({ code, message: `[OI] account: ${code}` })
})
