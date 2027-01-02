/** The HTTP connections that carry model requests to the Verboo router. */
import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'
import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import type { PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'

/** Connections owned by one model route. */
export interface InferenceConnection {
  /** Sends one model request over HTTP/1.1. */
  fetch: NonNullable<PiAiAdapterOptions['fetch']>
  /** Closes idle connections now and each busy one after its response ends. */
  close: () => Promise<void>
}

/**
 * Prepare HTTP/1.1 connections for one model route. The first request opens one.
 *
 * The router's ingress accepts 1 MiB on one HTTP/2 stream before it confirms receipt, so HTTP/2 sends
 * at most 1 MiB per round trip to the server. A request that repeats the conversation with its images
 * exceeds that, and an upload link faster than that pace waits. HTTP/1.1 has no per-stream limit.
 * @param environment - launch environment that names the user's proxy.
 * @returns the request function and the operation that closes its connections.
 */
export function inferenceConnection(environment: LaunchEnvironmentSnapshot): InferenceConnection {
  let dispatcher: ReturnType<typeof createRouteDispatcher> | undefined
  return {
    fetch: async (input, init) => {
      const { fetch } = await import('undici')
      dispatcher ??= createRouteDispatcher(environment, { allowH2: false })
      // undici declares its own types for the request and the response of Node's fetch. The model SDK passes an address, never a Request.
      // proxy-exempt: createRouteDispatcher applies the user's proxy policy.
      const request = [input, { ...init, dispatcher: await dispatcher }] as Parameters<typeof fetch>
      return await fetch(...request) as Response
    },
    close: async () => { await (await dispatcher)?.close() },
  }
}
