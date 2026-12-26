/**
 * Storage of the API key as one entry of the operating-system credential
 * store. Nothing is written to a file, a settings document, or the shared
 * credentials service, whose local provider keeps values as readable text.
 *
 * @module @deepseek-ai/dsh-llm-anthropic-api-key/key-store
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'

/** The single record this package keeps. */
const record = z.object({ version: z.literal(1), apiKey: z.string().min(1) })

/** The credential-store entry this package reads and writes. */
export interface SecretEntry {
  getPassword(): Promise<string | null>
  setPassword(value: string): Promise<void>
  deletePassword(): Promise<boolean>
}

/** Credential-store service name; the account name isolates each installation. */
const KEYRING_SERVICE = 'Verboo Code Anthropic API key'

/** One installation's stored key. */
export class ApiKeyStore {
  private entry: Promise<SecretEntry> | undefined

  /**
   * @param home - application home, isolating independent installations.
   * @param entry - credential-store entry for fixtures; the operating-system store when omitted.
   */
  constructor(private readonly home: string, entry?: SecretEntry) {
    if (entry !== undefined) this.entry = Promise.resolve(entry)
  }

  private open(): Promise<SecretEntry> {
    return (this.entry ??= import('@napi-rs/keyring').then(({ AsyncEntry }) => new AsyncEntry(
      KEYRING_SERVICE,
      createHash('sha256').update(this.home).digest('hex'),
      // Linux reaches the keyring through Secret Service; other systems ignore the hint.
      { linux: { store: 'secret-service' } },
    )))
  }

  /**
   * Read the stored key.
   * @returns the key, or `undefined` when none is stored or the entry holds no usable record.
   * @throws when the credential store cannot be read.
   */
  async read(): Promise<string | undefined> {
    const raw = await (await this.open()).getPassword()
    if (raw === null) return undefined
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch (_error) {
      return undefined // An entry another program wrote holds no usable key.
    }
    return record.safeParse(value).data?.apiKey
  }

  /**
   * Replace the stored key.
   * @param apiKey - the verified key.
   * @throws when the credential store cannot be written.
   */
  async write(apiKey: string): Promise<void> {
    await (await this.open()).setPassword(JSON.stringify({ version: 1, apiKey }))
  }

  /**
   * Remove the stored key; removing an absent key succeeds.
   * @throws when a stored key could not be removed.
   */
  async remove(): Promise<void> {
    await (await this.open()).deletePassword()
  }
}
