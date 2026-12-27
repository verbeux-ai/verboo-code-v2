/**
 * The [OI] account on a Host that runs on the user's own server, where nobody signs in.
 *
 * A proxy beside this Host signs the requests to the provider. This Host learns only which account that is.
 *
 * @module @deepseek-ai/dsh-openai-account/machine
 */
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import { AUTH_CLAIMS, SERVICE_KEY, asRecord, stringField } from './account.ts'
import { Config, deploymentOf } from './config.ts'
import { AccountHttp } from './http.ts'
import type { OpenAiAccountStatus } from './types.ts'

/** Sent where a token is expected, because the wire protocol reads the account out of it. The proxy replaces it. */
function placeholder(accountId: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64')
  return `${part({ alg: 'none' })}.${part({ [AUTH_CLAIMS]: { chatgpt_account_id: accountId } })}.machine`
}

/** The account that the proxy has now, read again for each request because it can change at any time. */
export class MachineOpenAiAccount extends Service {
  static Config = Config
  private readonly url: string
  private readonly http: AccountHttp

  /**
   * @param ctx - owning Cordis context.
   * @param config - deployment configuration with `machineAccountUrl`.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, SERVICE_KEY)
    const deployment = deploymentOf(config)
    this.url = deployment.machineAccountUrl as string
    this.http = new AccountHttp(deployment.requestTimeoutMs)
  }

  /**
   * Ask the proxy which account it has.
   * @returns the account, or a signed-out status when there is none or the proxy does not answer.
   */
  async status(): Promise<OpenAiAccountStatus> {
    try {
      const { status, body } = await this.http.json(this.url, {}, {})
      const account = asRecord(body)
      const accountId = account === undefined ? undefined : stringField(account, 'accountId')
      if (status !== 200 || account?.signedIn !== true || accountId === undefined) return { signedIn: false }
      const planType = stringField(account, 'planType')
      return { signedIn: true, accountId, ...planType === undefined ? {} : { planType } }
    } catch (_error) {
      // Without an answer there is no account to use, and the next request asks again.
      return { signedIn: false }
    }
  }

  /**
   * Produce what stands for a token until the proxy.
   * @returns a value that names the account and authorizes nothing, or `undefined` while the proxy has no account.
   */
  async accessToken(): Promise<string | undefined> {
    const { accountId } = await this.status()
    return accountId === undefined ? undefined : placeholder(accountId)
  }
}
