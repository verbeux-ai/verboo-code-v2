---
description: "The Claude provider route: Claude models billed by token to the user's Claude Console organization, through a browser sign-in that Anthropic's ant program performs and keeps."
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-anthropic-console

English | [中文](README.zh.md)

## Summary

Register the `anthropic` route on `ctx.llm` under the name Claude, authenticated by the user's Claude Console account. The user approves the sign-in in the browser and handles no key. Anthropic's command-line program, `ant`, performs the sign-in, stores it, renews it, and revokes it. The plugin composes over the [pi-ai adapter](../llm-pi-ai/README.md), which supplies the Messages API protocol, the transcript projection, and the model descriptors. This package owns the model list, which it reads from Anthropic, and the use of `ant`. Without a sign-in the route lists no model and sends no request.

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
- id: llm-anthropic-console
  name: '@deepseek-ai/dsh-llm-anthropic-console'
```

| Field | Default | Meaning |
|---|---|---|
| `baseURL` | `https://api.anthropic.com` | API origin without `/v1`; must be HTTPS and carry no credentials, query, or fragment |
| `allowLoopbackHttp` | `false` | Accept a cleartext loopback origin, for local fixtures only |
| `executable` | `ant` | Anthropic's program: a name looked up on `PATH`, then in the directories its installers use, or an absolute path |
| `commandTimeoutMs` | `30000` | Deadline of one `ant` command that needs no person, and of the page a sign-in starts with |
| `signInTimeoutMs` | `300000` | Time to approve a sign-in in the browser |
| `modelListTimeoutMs` | `10000` | Deadline of one model-list read, which also verifies a new sign-in |
| `modelListRefreshIntervalMs` | `3600000` | Time between model-list reads while the application is open; at least one minute |
| `generationsPerLine` | `2` | Newest generations offered of each Claude model line |

The sign-in is never configuration. A client connects through three Remote methods on `llmAnthropicConsole`; none of them returns a token or any part of one.

| Method | Result |
|---|---|
| `status()` | `{ connected, installed, installCommand? }`: whether a sign-in is stored, not whether Anthropic still accepts it, and whether `ant` was found |
| `signIn(signal)` | A stream: `{ phase: 'approve', url }` with the page the client opens, then `{ phase: 'connected' }` or `{ phase: 'failed', reason }`. Ending the stream ends the attempt |
| `signOut()` | Nothing; `ant` revokes the sign-in at Anthropic when it is reachable and deletes it from this computer |

| `reason` | Cause |
|---|---|
| `not-installed` | `ant` was not found |
| `not-completed` | The browser step was refused, abandoned, or timed out; a previous sign-in stays |
| `rejected` | Anthropic answered 401 or 403 to the new sign-in, which is removed again |
| `no-models` | The chosen workspace lists no model this route can call; the sign-in is removed again |

### Model list

The route offers the models that `GET /v1/models` lists for the workspace chosen during the sign-in, newest first and under Anthropic's names. The list is read after a sign-in, when a selector first asks for it after a start, and at the configured interval, so a model Anthropic releases or retires appears or disappears without an application update. A read is free and runs no inference.

Only models whose lifecycle is active are offered, and of each model line only the newest generations. Two stay by default because Claude Opus 5.6 and Claude Fable 5.2 require 30-day data retention: an organization without it is refused by them and continues with the generation before. A model outside every line is always offered. While no list was read for the sign-in, the route offers the installed catalog; after a failed read the previous list stays in use. An installed model that leaves the list stays callable, so a conversation that uses it continues.

<a id="console-sign-in"></a>
### Console sign-in, not a Claude plan

The user signs in to the [Claude Console](https://platform.claude.com) and chooses an organization, which Anthropic bills by token. A Claude Free, Pro, Max, Team, or Enterprise plan is not used: Anthropic [does not permit](https://code.claude.com/docs/en/legal-and-compliance) other applications to offer Claude.ai sign-in or to route requests through the credentials of a plan.

The user installs `ant` with [Anthropic's instructions](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart). This package never installs it: `status()` returns the one-line installer for macOS and Linux, and Windows has none.

`ant` keeps the sign-in as a file that only the user's account can read, in `anthropic-console` inside the application home, not in the operating-system credential store. A sign-in the user made for the terminal lives in another directory and is neither used nor changed, and no `ANTHROPIC_*` variable of the environment reaches `ant` or a request.

<a id="understand-the-implementation"></a>
## Understand the implementation

`signIn` starts `ant auth login` without letting it open a browser, because a browser started by `ant` would end with it on systems that stop a whole process group. The client opens the page instead, and the browser returns to a loopback address where `ant` waits. The sign-in counts as connected once the model list holds a model to offer, or when the list cannot be reached. Before each request `ant auth print-credentials` supplies the access token, which it renews when it is about to expire; concurrent requests share one read. When Anthropic refuses the token, the request ends by naming where to sign in again.

A Console token starts with `sk-ant-oat`, the prefix of a Claude plan token. pi-ai answers that prefix in an API key by presenting itself as Claude Code, so this route never passes the token as a key: it reaches the request only as the `Authorization` header. The [version line](src/ant.ts) tells Anthropic's `ant` apart from Apache Ant.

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
- A Console sign-in reports no plan or usage window, so the route offers no usage reading.
- Signing in again keeps the organization of the stored sign-in, because `ant` binds it to its profile. To have another organization billed, disconnect first.
- `ant` is a separate download, and neither an update nor a change in its commands is under this package's control.
- Removing `ant` while signed in leaves the sign-in file in the application home; disconnecting needs `ant` to revoke and delete it.
- When Apache Ant comes first on `PATH`, only the install directories are searched next; an `ant` in any other place needs `executable`.
- Anthropic [intends](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/authentication) the `ant` sign-in for local development and scripting on the user's own machine, and does not say whether another application may start it.
- Claude works only on the user's computer. The [server composition](../../bundle/verboo-cloud/README.md) turns this route off.

<a id="dev-note"></a>
### Dev Note

Unit tests drive the production route over a [subprocess double](tests/fake-ant.ts) and a fetch double, so they run on every platform without `ant`. The [browser scenario](../../../apps/web/tests/verboo-providers.e2e.ts) installs a [script that stands in for `ant`](../../../apps/web/tests/fixtures/claude-provider/ant.mjs), refuses and approves the sign-in, uses a tool across two turns, and disconnects against a loopback API. No automated test calls Anthropic or runs the real `ant`.
