---
description: "The Claude provider route: Claude models billed to the user's own Anthropic API key, which is verified before it is stored in the operating-system credential store."
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-anthropic-api-key

English | [中文](README.zh.md)

## Summary

Register the `anthropic` route on `ctx.llm` under the name Claude, authenticated by an API key the user creates in the Claude Console. The plugin composes over the [pi-ai adapter](../llm-pi-ai/README.md), which supplies the Messages API protocol, the transcript projection, and the model descriptors. This package owns the model list, which it reads from Anthropic, the verification and storage of the key, and the refusal of every other credential. Without a stored key the route lists no model and sends no request.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

```yaml
- id: llm-anthropic-api-key
  name: '@deepseek-ai/dsh-llm-anthropic-api-key'
```

| Field | Default | Meaning |
|---|---|---|
| `baseURL` | `https://api.anthropic.com` | API origin without `/v1`; must be HTTPS and carry no credentials, query, or fragment |
| `allowLoopbackHttp` | `false` | Accept a cleartext loopback origin, for local fixtures only |
| `modelListTimeoutMs` | `10000` | Deadline of one model-list read, which also verifies a key while connecting |
| `modelListRefreshIntervalMs` | `3600000` | Time between model-list reads while the application is open; at least one minute |
| `generationsPerLine` | `2` | Newest generations offered of each Claude model line |

The key is never configuration. A client connects through three Remote methods on `llmAnthropicApiKey`; none of them returns the key or any part of it.

| Method | Result |
|---|---|
| `status()` | `{ connected }`: whether a usable key is stored, not whether Anthropic still accepts it |
| `connect(apiKey, signal)` | `{ connected: true }`, or `{ connected: false, reason }` with the previous key untouched |
| `disconnect()` | Nothing; the key is removed from this computer and stays valid at Anthropic until it is revoked there |

| `reason` | Cause |
|---|---|
| `malformed` | Blank text or characters no HTTP header can carry |
| `subscription-token` | A Claude plan token (`sk-ant-oat`), refused before any request |
| `rejected` | Anthropic answered 401 or 403 |
| `unverified` | Anthropic was unreachable, timed out, or did not return a model list |
| `no-models` | The key's workspace lists no model this route can call |
| `store-unavailable` | The credential store is disabled or could not keep the key |

### Model list

The route offers the models that `GET /v1/models` lists for the key's workspace, newest first and under Anthropic's names. The list is read when a key is connected, when a selector first asks for it after a start, and at the configured interval, so a model Anthropic releases or retires appears or disappears without an application update. A read is free and runs no inference.

Only models whose lifecycle is active are offered, and of each model line only the newest generations. Two stay by default because Claude Opus 5.6 and Claude Fable 5.2 require 30-day data retention: an organization without it is refused by them and continues with the generation before. A model outside every line is always offered. While no list was read for the key, the route offers the installed catalog; after a failed read the previous list stays in use. An installed model that leaves the list stays callable, so a conversation that uses it continues.

<a id="api-keys-only"></a>
### API keys only

Anthropic [does not permit](https://code.claude.com/docs/en/legal-and-compliance) other applications to offer Claude.ai sign-in or to route requests through the credentials of a Claude plan. This route therefore has no sign-in flow, refuses a plan token when it is pasted and again before every request, and never reads `ANTHROPIC_API_KEY` or another ambient credential. Anthropic bills usage by token to the account that owns the key.

<a id="understand-the-implementation"></a>
## Understand the implementation

`connect` reads the model list with the pasted key and stores the key only when the list holds a model to offer. The record is one entry of the operating-system credential store (macOS Keychain, Windows Credential Manager, or Secret Service on Linux), whose account name is a hash of the application home. `DSH_DISABLE_OS_KEYRING=1` leaves the route disconnected. A store that cannot be read is reported in the log without its cause and treated as disconnected.

An installed catalog entry supplies the request fields of the model it names, and the list supplies its name, limits, and image support. A listed model without an entry takes its request fields from [its newest listed relative](src/models.ts): the same line first, then any line. Its reasoning efforts and whether thinking can be turned off always come from the list. Its price is stated as zero, because the list holds no prices. pi-ai asks the API to drop thinking whose history changed instead of refusing the request, so compaction and image offload keep working on models that enforce that check. Requests start from `medium` effort.

<a id="further-exploration"></a>
## Further Exploration

[LLM streaming](../../../docs/subsystems/llm-streaming.md) · [pi-ai adapter](../llm-pi-ai/README.md) · [ChatGPT route](../llm-openai-account/README.md)

<a id="model-experience"></a>
## Model Experience

None, as this route adds no model-visible text of its own and the shared pi-ai transport serializes every request.

#### KV Cache effect

Nothing here changes the request prefix: the plugin adds no prompt section, tool, or message. A switch between Claude models starts a new prefix because Anthropic keys its cache per model.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The list does not say whether the organization's data retention admits a model, so a model Anthropic will refuse for that reason is still offered.
- A new model that needs request fields its relative does not use fails with Anthropic's explanation until the installed catalog describes it.
- A safety refusal ends the request with the provider's explanation. Server-side fallback to another model is not enabled, because it would answer from a model, and at a price, the user did not choose.
- An API key reports no plan or usage window, so the route offers no usage reading.

<a id="dev-note"></a>
### Dev Note

The credential-store entry is a constructor argument, so tests drive the production route with a key kept in memory and a fetch double. The [browser scenario](../../../apps/web/tests/verboo-providers.e2e.ts) connects a key, uses a tool across two turns, and disconnects against a loopback API. No automated test calls Anthropic.
