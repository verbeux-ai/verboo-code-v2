---
description: "Sign in to Verboo with OAuth PKCE and use the models authorized for that account. Refresh grants remain encrypted in Host storage; the encryption key stays in the operating system credential store."
kind: "package-reference"
---

# @deepseek-ai/dsh-verboo-account

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

Sign in to Verboo with OAuth PKCE and use the models authorized for that account. Refresh grants remain encrypted in Host storage; the encryption key stays in the operating system credential store.

<a id="table-of-contents"></a>
## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The `verboo` profile supplies the public API origin, router URL and OAuth client ID. [Config](src/config.ts) defines deployment settings. The production client uses `https://code.verboo.ai`, its `/router/v1` gateway and the registered public `verboo-code-cli` client. Loopback HTTP requires an explicit development setting. Each inference request sends a generated `X-Request-Id` and logs that id with its route; malformed tool-call diagnostics log only their category and available provider response id. The account route rejects malformed calls before dispatch and retries one malformed model request by default; `malformedResponseRetries: 0` disables that additional request.

When an inference request returns HTTP 401, the account route forces one refresh for the exact token used by the request and replays the request once if the login still matches. A repeated 401 is returned without another refresh. HTTP 403 is reported as an access denial and does not refresh or remove the login. Refresh timeouts and network failures preserve the stored grant, stop the model request without automatic replay, and are reported as `ACCOUNT_REFRESH_FAILED` instead of surfacing the raw account failure. When the server rejects the refresh grant itself, the login is revoked: the stored grant is removed and the route reports `ACCOUNT_SIGN_IN_REQUIRED` so the client returns the person to sign-in.

Model discovery caches the validated catalog for the current login for ten minutes by default. It uses the router's public display names. Older catalog responses use the shipped Models.dev names for known routes. Discovery retries once with a renewed token after HTTP 401. Cancelling a turn only stops that turn from waiting for discovery. On a transient network or gateway failure, the same login can use its last successful catalog for up to one additional catalog interval. The gateway authorizes each inference request. A denial, a new login or a successful empty response discards the previous catalog.

The account route honors `x-should-retry: false` on HTTP 408, 429 and 5xx. A structured HTTP 503 `free_tokens_accounting_pending` refusal permits two retries before inference in the same turn. `trialAccountingFirstRetryMs` and `trialAccountingFinalRetryMs` set the first and second delays, which default to 2,000 ms and 5,000 ms. Desktop conversations set `trialAccountingResumeWindowMs` to 60,000 ms and can make up to seven serial retries with bounded delays. Only another confirmed pre-inference refusal permits another retry, and a server retry delay must fit within the window. Canceling the turn or changing the account stops resumption. The first conversational wait emits `verboo-account/trial-retry-started` so the Host can classify the eventual turn outcome. A structured free-token balance or exhaustion refusal holds the affected route during the live login. Verified paid access releases that route.

Desktop enables `trialConflictGuidance` to distinguish structured HTTP 409 refusals for image availability, model or content eligibility, and trial authorization. Image availability, model or content, and authorization refusals expire the current login's model catalog and notify the picker to refresh. For eligible trial vision routes, the catalog supplies the per-request count and longest-side limits. The adapter resizes request copies and replaces the oldest excess image occurrences with attachment references before dispatch. A refusal keeps the original message. When the Desktop retry window ends with an accounting refusal, the picker refreshes and can offer the same model on an active plan. Recovery keeps the original route and turn. Desktop also enables `hideTrialForSubscribers` to hide routes marked trial-only when the catalog confirms active plan access. If a restored conversation still targets such a route, the draft stays editable while the user selects a model on the active plan.

For ordinary requests on Desktop trial-only routes, the account transport forwards the Host's optional turn diagnostic ID only to the Verboo Router. A new request ID still identifies each send.

The `verboo-credits` provider serves the same account with pay-as-you-go credits. It lists the models of `/api/me/token-wallet/token-models` with their list prices while the balance differs from zero, and nothing for an account without credits or a server without wallets. Its models stay separate from the plan's: neither route replaces the other during a conversation. The gateway accepts these requests only with a prepaid API key, so the first paid message creates one named "Verboo Code app". Listing models or reading the balance never creates a key. The key is encrypted like the login, expires after `creditsKeyLifetimeMs` (30 days by default, at most one year) and is replaced during the last tenth of that time. A key the gateway rejects with HTTP 401 is replaced once, and the message is sent again. Signing out deletes the key on the server before the login is revoked. When the server ends the login, the app discards the key's secret, and the next login on this installation removes the key.

On a server, where `machine` is set, the same provider sends paid messages to `/credits/v1` of the local proxy. The proxy alone holds the key, which lasts minutes and belongs to the owner of the server. The provider creates, stores and replaces no key there. While the account has no credits, it reads the balance again at each listing.

A refused paid message keeps its text and reports `VERBOO_CREDITS_BALANCE`, `VERBOO_CREDITS_TERMS`, `VERBOO_CREDITS_KEY_LIMIT`, `VERBOO_CREDITS_KEY_REJECTED` or `VERBOO_CREDITS_UNAVAILABLE`. A consumer that reads the balance emits `verboo-account/credits-availability` so the picker reloads when the credits start or stop being available.

<a id="understand-the-implementation"></a>
## Understand the implementation

With `outputRecovery` enabled, Desktop retries the interrupted model step on an included plan, even if the connection closed before the first response byte. It waits 1, 2, 4, 8, 16 and 24 seconds between attempts and respects a longer `Retry-After`. No retry starts 60 seconds or more after the first interruption. A response already in progress can finish. Each attempt keeps the login, model and turn, receives a fresh request ID and is metered separately. Failed attempts stay outside model history. The agent can call new tools using confirmed results. It rejects a repeated call ID or the same tool with identical arguments before executing the batch.

Cancellation, a changed login or model, queued input, missing or failed tool results and unconfirmed trial accounting stop recovery. Trial routes allow one retry per turn after a text, reasoning or tool delta followed by a transport failure. This retry shares the trial's reasoning recovery allowance and can return only text after confirmed tool work.

Desktop can enable automatic follow-ups after a confirmed output cut with an active account grant (outputRecovery). Direct text recovery uses the current history. If that continuation produces new text and reaches the cap, Desktop makes one compact final pass with the original task, bounded context, and the visible response tail. The extra input and output count toward usage and may affect cache reuse. outputRecoveryTokens is limited to 8,192 per request and respects the model and caller caps. With outputRecoveryRead enabled, one fresh read and its final answer each receive up to half this allowance. An incomplete file edit or write can be regenerated once for the same fully identified path when only confirmed reads preceded it. Unidentified operations can only produce a patch proposal. After synchronous file tools (read, edit, and write), Desktop requires a successful result for every call and checkpoints the session before dispatching a text-only continuation. The compact request preserves system instructions, the original task, bounded excerpts of confirmed results, and the response tail. Shell, delegations, external tools, failed or missing results, uncertain ownership, new human input, and restored queue items stop this recovery.

After a regenerated file operation succeeds, Desktop checkpoints its receipt before continuing the outstanding task with the ordinary tool permissions. The request includes bounded task context, the confirmed operation, and subsequent results. Desktop rejects a replay of the confirmed call and can make one extra model request if no answer arrives or the model proposes the same operation before showing an answer. That request uses the same allowance and disables thinking when the model supports it. The recovery preserves recorded results and reports failure if the final attempt fails.

<details>
<summary>Implementation internals</summary>

Account grants are encrypted before persistence and never returned over Remote. The public credential revision identifies the login and remains stable through token refresh, retaining the verified profile and Client state. A replacement login or rejected grant invalidates that identity; late profile responses never cross logins. Refresh and logout capture the owning installation session. Model discovery preserves exact server IDs and delegates inference to the existing pi-ai adapter. New native login observations use Revenue Journey v1; queued observations retain their original version and bytes until an exact persistence receipt arrives.

Model requests of both providers use HTTP/1.1 connections owned by their route ([inference-connection.ts](src/inference-connection.ts)), through the user's proxy when one is configured. The router's ingress accepts 1 MiB on one HTTP/2 stream before it confirms receipt, which limits HTTP/2 to 1 MiB per round trip to the server; requests with images exceed that and wait on upload links faster than that pace. On slower links both protocols take the same time. Account, catalog and wallet requests stay on the process-wide `fetch`. An unused connection closes after about four seconds; the plugin closes its connections when it unloads.

`compressRequests` sends these requests with zstd and `Content-Encoding: zstd`. It is off by default because the router must accept that encoding; the `verboo` and Desktop profiles enable it, and `VERBOO_COMPRESS_REQUESTS=0` turns it off there. Bodies under 32 KiB, bodies over the router's 8 MiB limit, which counts bytes before compression, and bodies that Node cannot compress go unchanged. When the router answers HTTP 415, or HTTP 400 with `invalid json body`, the route sends the same request once more without compression and stops compressing until the app restarts.

The router's limit is smaller than the default image budget of the adapter, so a conversation with many screenshots would end in HTTP 413. Both routes therefore keep at most 5 MiB of base64 images, which leaves 3 MiB for text and tools. Above that, the oldest images become text in steps of 2.5 MiB ([`compaction-image-offload`](../../compaction/compaction-image-offload/README.md)), and the conversation continues.

On a customer server, `machine: true` replaces the login with the access of that server. The engine sends its requests to a loopback proxy that adds the credential, so none is stored or visible to this package. The account is always signed in, sign-in and sign-out are refused, and models come from the same catalog.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Architecture](../../../docs/architecture.md) — shared Cordis engine.
- [Desktop runtime](../../../apps/desktop/tauri/README.md) — development and builds.

<a id="model-experience"></a>
## Model Experience

### Product integration

#### What the model sees

The selected `deepseek-account` model receives the existing conversation and tool request through pi-ai; authentication adds no prompt section. A `verboo-credits` model receives the same request. A paid Desktop continuation after file operations sends the original task and confirmed result excerpts in one user message. After regenerating a confirmed file operation, later steps add the new tool calls and results.

#### Token effect

Authentication and local response validation add no input tokens. A malformed response retried through the agent loop sends the model request again and may consume additional input and output tokens; direct LLM streams remain single-attempt. Model choice determines the provider tokenizer and context limits. Each recovery request counts input again and can use up to 8,192 output tokens. A continuation after a regenerated file change can retry twice when it produces no usable output or proposes the same confirmed change before any visible output. The first retry reduces reasoning when supported. The second asks for the smallest remaining step and preserves the tool permissions, original grant and saved result. The allowance applies to the continuation as a whole. Cancellations, accounting refusals and uncertain tool effects end this repair path.

#### KV Cache effect

Stable tools and prompt prefixes remain unchanged; user submissions and tool results append to the existing Session. A shorter continuation with fewer tool definitions can change prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The operating system credential store must be available. Revocation failures are reported without restoring the local grant; the server session remains unconfirmed until the revocation succeeds.
- Account servers that omit `vision`, `reasoning` and `maxOutputTokens` from the paid model list limit `verboo-credits` models to text input, their default effort and the fallback output limit.
- A credits key that could not be deleted at sign-out remains on the server until the next login on this installation or its expiry.

<a id="dev-note"></a>
### Dev Note

None.
