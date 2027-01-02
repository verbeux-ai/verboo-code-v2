/** The HTTP connections that carry model requests to the Verboo router. */
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'
import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import type { PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'
import { refusalBody } from './account-transport.ts'

/** Smaller bodies already fit in the first packets of a connection. */
const MIN_COMPRESSED_BYTES = 32 * 1024
/** The router's limit, which counts the body before compression. It refuses a larger one, compressed or not. */
const MAX_BODY_BYTES = 8 * 1024 * 1024
/**
 * Image limits of a route to the router, in base64 bytes. They leave 3 MiB of {@link MAX_BODY_BYTES} for
 * text and tools. One overflow removes half of the images, oldest first, because each removal ends the
 * reuse of the provider's prompt cache at the first image that changed.
 */
export const REQUEST_IMAGE_LIMITS = {
  maxRequestImageBytes: 5 * 1024 * 1024,
  imageOffloadByteQuantum: 2.5 * 1024 * 1024,
}
/** Shrinks a request with screenshots to about 40% in some 25 ms. Higher levels take longer and save little more. */
const ZSTD_LEVEL = 3

/** Connections owned by one model route. */
export interface InferenceConnection {
  /** Sends one model request over HTTP/1.1. */
  fetch: NonNullable<PiAiAdapterOptions['fetch']>
  /** Closes idle connections now and each busy one after its response ends. */
  close: () => Promise<void>
}

/** How one model route compresses its requests. */
export interface RequestCompression {
  /** Send bodies with `Content-Encoding: zstd`. The router must accept that encoding. */
  enabled: boolean
  /** Called once when the router refuses a compressed body. Later requests of the route go uncompressed. */
  onRefused: () => void
}

/**
 * Compress one request body outside the main thread.
 * @param body - the body as the model SDK wrote it.
 * @returns the zstd bytes, or `undefined` when the body must go uncompressed.
 */
async function compressed(body: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const bytes = Buffer.from(body)
  if (bytes.length < MIN_COMPRESSED_BYTES || bytes.length > MAX_BODY_BYTES) return undefined
  try {
    return await promisify(zlib.zstdCompress)(bytes, { params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } })
  } catch (_error) {
    // This Node has no zstd or could not compress the body. The request is still valid as written.
    return undefined
  }
}

/** Whether the router answered that it cannot read a compressed body. It answers so before running the model. */
async function refusedCompression(response: Response): Promise<boolean> {
  return response.status === 415
    || (response.status === 400 && (await refusalBody(response))?.includes('invalid json body') === true)
}

/**
 * Prepare HTTP/1.1 connections for one model route. The first request opens one.
 *
 * The router's ingress accepts 1 MiB on one HTTP/2 stream before it confirms receipt, so HTTP/2 sends
 * at most 1 MiB per round trip to the server. A request that repeats the conversation with its images
 * exceeds that, and an upload link faster than that pace waits. HTTP/1.1 has no per-stream limit.
 * @param environment - launch environment that names the user's proxy.
 * @param compression - whether bodies are compressed, and who learns of a refusal.
 * @returns the request function and the operation that closes its connections.
 */
export function inferenceConnection(environment: LaunchEnvironmentSnapshot, compression: RequestCompression): InferenceConnection {
  let dispatcher: ReturnType<typeof createRouteDispatcher> | undefined
  let compress = compression.enabled
  return {
    fetch: async (input, init) => {
      const { fetch } = await import('undici')
      const connections = await (dispatcher ??= createRouteDispatcher(environment, { allowH2: false }))
      const send = async (options: RequestInit | undefined): Promise<Response> => {
        // undici declares its own types for the request and the response of Node's fetch. The model SDK passes an address, never a Request.
        // proxy-exempt: createRouteDispatcher applies the user's proxy policy.
        const request = [input, { ...options, dispatcher: connections }] as Parameters<typeof fetch>
        return await fetch(...request) as Response
      }
      const body = compress && typeof init?.body === 'string' ? await compressed(init.body) : undefined
      if (body === undefined) return await send(init)
      const headers = new Headers(init?.headers)
      headers.set('Content-Encoding', 'zstd')
      headers.delete('Content-Length')
      const response = await send({ ...init, headers, body })
      if (!await refusedCompression(response)) return response
      void response.body?.cancel()
      if (compress) compression.onRefused()
      compress = false
      return await send(init)
    },
    close: async () => { await (await dispatcher)?.close() },
  }
}
