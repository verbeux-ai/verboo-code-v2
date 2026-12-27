/** The account of a Host on the user's own server, as the proxy beside it describes it. */
import { Context } from '@deepseek-ai/cordis'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Account from '../src/index.ts'

const machineAccountUrl = 'http://127.0.0.1:8077/chatgpt/account'

async function machine(answer: () => Response | Promise<Response>) {
  const home = await mkdtemp(join(tmpdir(), 'openai-account-machine-'))
  const ctx = new Context()
  const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer())
  onTestFinished(async () => {
    asked.mockRestore()
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  })
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yml'), watch: false })
  await ctx.plugin(Account, { machineAccountUrl, allowLoopbackHttp: true })
  return { ctx, asked, account: ctx.get('openaiAccount')! }
}

it('names the account the proxy has now, with a value that authorizes nothing', async () => {
  let signedIn = true
  const { ctx, asked, account } = await machine(() => Response.json(signedIn ? { signedIn, accountId: 'acc-1', planType: 'plus' } : { signedIn }))
  expect(await account.status()).toEqual({ signedIn: true, accountId: 'acc-1', planType: 'plus' })
  expect(asked.mock.calls[0]?.[0]).toBe(machineAccountUrl)
  const token = await account.accessToken()
  const [header, claims, signature] = (token ?? '').split('.')
  // The wire protocol decodes it with atob.
  expect([header, claims].map(part => JSON.parse(atob(part ?? '')) as unknown)).toEqual([
    { alg: 'none' }, { 'https://api.openai.com/auth': { chatgpt_account_id: 'acc-1' } },
  ])
  expect(signature).toBe('machine')
  signedIn = false
  expect([await account.status(), await account.accessToken()]).toEqual([{ signedIn: false }, undefined])
  // Nobody signs in there.
  expect(ctx.get('openaiAccountLogin')).toBeUndefined()
})

it('is signed out while the proxy does not name an account', async () => {
  const answers = [
    () => Response.json({ signedIn: true, accountId: 'acc-1' }, { status: 403 }), () => Response.json({ signedIn: true }), () => Response.json([]),
    () => new Response(''), () => new Response('<html>'), () => { throw new Error('refused') },
  ]
  const { account } = await machine(() => answers.shift()!())
  while (answers.length > 0) expect(await account.status()).toEqual({ signedIn: false })
})

it('knows the account without its plan, and refuses an address that could expose it', async () => {
  const { account } = await machine(() => Response.json({ signedIn: true, accountId: 'acc-1', planType: '' }))
  expect(await account.status()).toEqual({ signedIn: true, accountId: 'acc-1' })
  expect(() => Account.deploymentOf({ machineAccountUrl })).toThrow('machineAccountUrl')
})
