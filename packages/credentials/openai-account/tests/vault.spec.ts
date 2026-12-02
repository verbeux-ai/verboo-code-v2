import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { GrantVault } from '../src/vault.ts'

const keyring = vi.hoisted(() => ({
  open: vi.fn(),
  keys: new Map<string, number[]>(),
}))
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    constructor(service: string, private readonly identity: string, options: unknown) {
      keyring.open(service, identity, options)
    }

    async getSecret(): Promise<number[] | null> {
      return keyring.keys.get(this.identity) ?? null
    }

    async setSecret(key: Uint8Array): Promise<void> {
      keyring.keys.set(this.identity, [...key])
    }
  },
}))

const issuer = 'https://issuer.example.test/oauth/token'
const service = 'Verboo Code [OI] Account'
const identity = (home: string) => createHash('sha256').update(`${issuer}\n${home}`).digest('hex')
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform)
  keyring.open.mockClear()
  keyring.keys.clear()
})

it.each([
  ['linux', { linux: { store: 'secret-service' } }],
  ['win32', undefined],
  ['darwin', undefined],
] as const)('opens the credential store with the correct settings on %s', async (platform, settings) => {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
  await new GrantVault(issuer, 'profile-home').prepare()
  expect(keyring.open).toHaveBeenCalledExactlyOnceWith(service, identity('profile-home'), settings)
})

it('reopens the encrypted grant under the same issuer and home', async () => {
  const privateGrant = { accessToken: 'fixture-access-token' }
  const writer = new GrantVault(issuer, 'profile-home')
  await writer.prepare()
  const saved = await writer.seal(privateGrant)
  expect(JSON.stringify(saved)).not.toContain(privateGrant.accessToken)

  const reader = new GrantVault(issuer, 'profile-home')
  expect(reader.owns(saved)).toBe(true)
  expect(reader.owns({ issuer })).toBe(false)
  await expect(reader.open(saved)).resolves.toEqual(privateGrant)
  const otherIssuer = new GrantVault('https://other.example.test/oauth/token', 'profile-home')
  expect(otherIssuer.owns(saved)).toBe(false)
  await expect(otherIssuer.open(saved)).rejects.toThrow('credential issuer mismatch')
  await expect(new GrantVault(issuer, 'other-home').open(saved)).rejects.toThrow('secure credential store unavailable')

  // A corrupted stored record remains unreadable to the correct installation.
  const damaged = Buffer.from(saved.ciphertext, 'base64')
  damaged[0] = damaged[0]! ^ 1
  await expect(reader.open({ ...saved, ciphertext: damaged.toString('base64') })).rejects.toThrow()
  await expect(reader.open(saved)).resolves.toEqual(privateGrant)
})

it('preserves an unusable key for diagnosis instead of rotating it and losing the grant', async () => {
  const ref = identity('profile-home')
  keyring.keys.set(ref, [42])
  const vault = new GrantVault(issuer, 'profile-home')
  await expect(vault.prepare()).rejects.toThrow('secure credential store unavailable')
  expect(keyring.keys.get(ref)).toEqual([42])
})
