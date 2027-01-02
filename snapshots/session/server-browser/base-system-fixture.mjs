/** The real provider against a base system that has one page, one saved login, and one secret. */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { text } from 'node:stream/consumers'

export const name = 'server-browser-base-system-fixture'
export const inject = ['browserUse', 'agents', 'attachments', 'llm', 'fs', 'sandboxPolicy', 'workingDirectory']

const SECRET = 'fixture-pass-1'
const page = 'https://shop.example.invalid'
let signedIn = false

const answers = {
  attach: () => ({ status: 'attached', handle: 'tab-1', tabRef: 'tab-1' }),
  observe: () => signedIn
    ? { status: 'observed', observationRef: 'observation-2', url: `${page}/orders`, title: 'Orders', text: '3 orders wait for a label.' }
    : {
        status: 'observed', observationRef: 'observation-1', url: `${page}/login`, title: 'Sign in', needsHumanInput: true,
        savedLogins: [{ loginRef: 'login-1', title: 'Shop', username: 'ana@shop.example.invalid', hasCode: true }],
      },
}

async function answer(request) {
  const body = await text(request)
  if (request.url === '/v1/vault/hide') return body.replaceAll(SECRET, '••••••••')
  if (request.url.endsWith('/command')) return JSON.stringify(answers[JSON.parse(body).type]())
  if (request.url.endsWith('/sign-in')) {
    signedIn = JSON.parse(body).loginRef === 'login-1'
    return JSON.stringify({ status: 'filled', filled: ['username', 'password', 'code'], submitted: true })
  }
  return JSON.stringify({ status: 'unavailable' })
}

export async function apply(ctx) {
  const server = createServer((request, response) => {
    void answer(request).then(body => response.end(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  ctx.effect(() => () => {
    server.close()
    server.closeAllConnections()
  })
  const provider = await import('@deepseek-ai/dsh-browser-use-verboo-server')
  await ctx.plugin(provider, { origin: `http://127.0.0.1:${server.address().port}` })
}
