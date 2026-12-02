import { createHash } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import { GrantVault } from '../src/vault.ts'

const keyring = vi.hoisted(() => ({
  open: vi.fn(),
  values: new Map<string, number[]>(),
}))

vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    constructor(service: string, private readonly account: string, options: unknown) {
      keyring.open(service, account, options)
    }
    async getSecret(): Promise<number[] | null> { return keyring.values.get(this.account) ?? null }
    async setSecret(key: Uint8Array): Promise<void> { keyring.values.set(this.account, [...key]) }
  },
}))

beforeEach(() => {
  keyring.open.mockClear()
  keyring.values.clear()
})

it('reuses the secure entry within an installation and isolates other installations', async () => {
  const issuer = 'https://accounts.example.test'
  const first = new GrantVault(issuer, 'first-home')
  await first.prepare()
  const sealed = await first.seal({ fixture: 'synthetic grant' })
  expect(keyring.open).toHaveBeenCalledExactlyOnceWith(
    'Verboo Code Desktop',
    createHash('sha256').update(`${issuer}\nfirst-home`).digest('hex'),
    { linux: { store: 'secret-service' } },
  )
  const reopened = new GrantVault(issuer, 'first-home')
  await expect(reopened.open(sealed)).resolves.toEqual({ fixture: 'synthetic grant' })
  const other = new GrantVault(issuer, 'second-home')
  await expect(other.open(sealed)).rejects.toThrow('secure credential store unavailable')
  await other.prepare()
  await expect(other.open(sealed)).rejects.toThrow()
  expect(keyring.values.size).toBe(2)
})

it('reports an invalid secure-store key without overwriting it', async () => {
  const issuer = 'https://accounts.example.test'
  const account = createHash('sha256').update(`${issuer}\nbad-home`).digest('hex')
  keyring.values.set(account, [42])
  const vault = new GrantVault(issuer, 'bad-home')
  await expect(vault.prepare()).rejects.toThrow('secure credential store unavailable')
  expect(keyring.values.get(account)).toEqual([42])
})
