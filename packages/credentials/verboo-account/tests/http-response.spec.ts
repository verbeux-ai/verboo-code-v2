import { afterEach, describe, expect, it, vi } from 'vitest'
import { deploymentOf } from '../src/config.ts'
import { VerbooHttp } from '../src/http.ts'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('response body diagnostics', () => {
  const http = new VerbooHttp(deploymentOf({}))

  it('preserves caller cancellation after response headers', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => new Response(new ReadableStream({
      start(body) {
        init.signal?.addEventListener('abort', () => { body.error(new Error('aborted')) }, { once: true })
      },
    })))
    const pending = http.request('https://code.verboo.ai/test', { method: 'POST', signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'request_cancelled' })
  })

  it('distinguishes malformed JSON from an interrupted body', async () => {
    vi.stubGlobal('fetch', async () => new Response('{'))
    await expect(http.request('https://code.verboo.ai/test')).rejects.toMatchObject({ code: 'contract_error' })
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      start(body) { body.error(new Error('connection reset')) },
    })))
    await expect(http.request('https://code.verboo.ai/test')).rejects.toMatchObject({ code: 'network_error' })
  })

  it('reports a timeout when the response body outlives the request budget', async () => {
    const budget = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(budget.signal)
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => new Response(new ReadableStream({
      start(body) {
        init.signal?.addEventListener('abort', () => { body.error(new Error('deadline')) }, { once: true })
      },
    })))
    const read = http.request('https://code.verboo.ai/test')
    budget.abort()
    await expect(read).rejects.toMatchObject({ code: 'request_timeout' })
  })
})

describe('safe read retry waits', () => {
  const http = new VerbooHttp(deploymentOf({}))
  const endpoint = 'https://code.verboo.ai/test'

  it('honors an HTTP date while keeping the same correlation across attempts', async () => {
    const retryAt = new Date('2026-11-05T12:00:00Z')
    vi.spyOn(Date, 'now').mockReturnValue(retryAt.getTime() - 5)
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('retry', { status: 503, headers: { 'retry-after': retryAt.toUTCString() } }))
      .mockResolvedValueOnce(new Response('{"ready":true}'))
    vi.stubGlobal('fetch', fetch)

    await expect(http.request(endpoint, { method: 'GET' })).resolves.toEqual({ ready: true })
    expect(fetch).toHaveBeenCalledTimes(2)
    const first = new Headers(fetch.mock.calls[0]?.[1]?.headers)
    const second = new Headers(fetch.mock.calls[1]?.[1]?.headers)
    for (const name of ['X-Verboo-Journey-Id', 'X-Verboo-Operation-Id', 'X-Request-Id']) {
      expect(first.get(name)).toBeTruthy()
      expect(second.get(name)).toBe(first.get(name))
    }
  })

  it('classifies an exhausted budget as a timeout even during Retry-After', async () => {
    const fetch = vi.fn(async () => new Response('busy', { status: 429, headers: { 'retry-after': '99999999999' } }))
    vi.stubGlobal('fetch', fetch)

    await expect(http.request(endpoint, { method: 'GET' }, undefined, false, 30))
      .rejects.toMatchObject({ code: 'request_timeout' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('recovers one failed connection and does not start a new one after the read budget runs out', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new TypeError('Fixture connection reset'))
      .mockResolvedValueOnce(new Response('{"available":true}'))
    vi.stubGlobal('fetch', fetch)
    await expect(http.request(endpoint)).resolves.toEqual({ available: true })
    expect(fetch).toHaveBeenCalledTimes(2)

    const budget = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(budget.signal)
    fetch.mockClear().mockImplementationOnce(() => {
      budget.abort()
      return Promise.reject(new Error('Fixture request deadline'))
    })
    await expect(http.request(endpoint)).rejects.toMatchObject({ code: 'request_timeout' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each(['0', '3'])('does not send another read after caller cancellation with Retry-After %s', async (seconds) => {
    const controller = new AbortController()
    const body = new ReadableStream({ cancel() { controller.abort() } })
    const fetch = vi.fn(async () => new Response(body, {
      status: 429, headers: { 'retry-after': seconds },
    }))
    vi.stubGlobal('fetch', fetch)

    await expect(http.request(endpoint, { method: 'HEAD', signal: controller.signal }))
      .rejects.toMatchObject({ code: 'request_cancelled' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each([
    ['x-verboo-lifecycle-not-started', 'lifecycle_not_started'],
    ['x-verboo-checkout-not-started', 'checkout_not_started'],
  ])('preserves the server guarantee that %s did not start', async (header, code) => {
    const fetch = vi.fn(async () => new Response('private-provider-response', {
      status: 409, headers: { [header]: 'true' },
    }))
    vi.stubGlobal('fetch', fetch)

    await expect(http.request(endpoint, { method: 'POST' }))
      .rejects.toMatchObject({ code, status: 409, message: `Verboo Code: ${code}` })
    expect(fetch).toHaveBeenCalledOnce()
  })
})
