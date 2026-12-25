/** Production Claude route with a credential-store entry that lives in memory. */
import {
  AnthropicApiKeyRoute, ApiKeyStore, Config,
} from '../../../../../packages/llm/llm-anthropic-api-key/lib/index.js'

export { Config }
export const inject = ['llm']

/** Mount the production route without reaching the system keyring. */
export function apply(ctx, config) {
  let value = null
  new AnthropicApiKeyRoute(ctx, config, new ApiKeyStore('claude-provider-e2e', {
    async getPassword() { return value },
    async setPassword(next) { value = next },
    async deletePassword() { value = null; return true },
  }))
}
