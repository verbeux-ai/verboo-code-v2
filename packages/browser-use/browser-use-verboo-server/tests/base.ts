/** A base system that answers as each test says. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { Context } from '@deepseek-ai/cordis'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { onTestFinished } from 'vitest'
import { BaseSystem } from '../src/server.ts'

/** One request that the base system received. */
export interface Received { readonly method: string; readonly path: string; readonly body: string }

/**
 * Start a base system and an engine context that end with the test.
 * @param answer - Status and optional JSON answer of each request.
 * @returns The context, the connection to the base system, and the requests it received.
 */
export async function base(answer: (received: Received) => readonly [number, JsonValue?] | Promise<readonly [number, JsonValue?]>) {
  const received: Received[] = []
  const http = createServer((request, response) => {
    void text(request).then(async (body) => {
      const one = { method: request.method ?? '', path: request.url ?? '', body }
      received.push(one)
      const [status, value] = await answer(one)
      response.writeHead(status).end(value === undefined ? undefined : JSON.stringify(value))
    })
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    http.closeAllConnections()
    await new Promise(resolve => http.close(resolve))
  })
  return { ctx, received, server: new BaseSystem(`http://127.0.0.1:${(http.address() as AddressInfo).port}`) }
}
