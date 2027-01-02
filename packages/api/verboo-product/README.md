---
description: "Read the signed-in user’s plans and connections, open a trusted commercial handoff, and authorize external services. All API calls resolve the current Host-held Verboo grant."
kind: "package-reference"
---

# @deepseek-ai/dsh-api-verboo-product

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

Read the signed-in user’s plans and connections, open a trusted commercial handoff, and authorize external services. All API calls resolve the current Host-held Verboo grant.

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

The `verboo` profile mounts this service beside the account provider. Its [Config](src/index.ts) accepts the public API origin, router URL and explicit development loopback setting. Composio project credentials belong only to the central backend.

Stamina reads return the primary percentage and next-request TPS only for server-enrolled plans. An empty list hides the feature; HTTP404 also supports older deployments without this endpoint. Other failures remain failures, and account replacement invalidates pending reads. Budgets, costs and tariffs never enter this projection. Plans and subscriptions preserve optional server routing slugs so the Client can join a model route to its group ID; older API projections may omit them.

The Plans checkout holds the signed card quote in the Host and durably saves the account-scoped request, attempt IDs and exact short-lived authorization before confirmation. Recovery reads the server’s canonical attempt, including an earlier checkout reused by the server. Subscription management displays server-authorized actions, signed plan-change previews, cancellation progress, and invoice links.

The subscription catalog excludes prepaid token products. Subscription and usage reads preserve the full renewal amount and its monthly, quarterly, or yearly interval. For an eligible individual acquisition, the Host verifies the campaign, amounts, cycle, expiry, and card payment method against the server quote before holding it for confirmation. A mismatched offer requires a fresh review. Plan changes use the server's separate recurring offers and the exact target interval, including a change of cycle on the same plan. Plan cards use optional server-provided usage limits, request limits and model names; missing or invalid optional metadata does not block checkout.

Account settings read and update the authenticated profile, including ranking visibility and password. Before a write, the Host rechecks the displayed account and fences the request to the same session. Passwords are never included in diagnostics, and an incorrect current password does not revoke the account grant.

Authenticated historical usage reads expose subscription and per-plan totals for the requested period and a year of daily activity. The Analytics subscription read does not depend on the marketplace catalog. The Client receives only the counts and token fields needed by the Analytics page; account replacement invalidates pending responses. A Host-only authenticated stream exposes server-measured or estimated account generation speed and the number of requests in progress, without forwarding tickets or credentials.

`getCredits` returns the pay-as-you-go balance, the balance right after the newest credit and the top-up choices of `creditTopupPresetsUsd` and `creditTopupSuggestedUsd`. The ledger is read only when the balance rose since the last read. `startCreditTopup` creates a Stripe Checkout payment through the account server, which owns the accepted amounts. Repeating a pending amount returns the same payment page, including after a lost response. `getCreditTopup` reports whether it was paid. A balance read and a confirmed payment publish whether the account's paid models are available.

Connections requests opt into the complete provider catalog with `catalog=all` and accept up to 10,000 toolkit records, including authorization method and server configuration requirements. A record may carry a brand mark as an absolute `logo` URL, which the Connections page shows beside the service name; a blank, null, or absent value means the page keeps its own placeholder, and the catalog read fails on any other value. Older APIs may omit this metadata. Agent listing returns only owned accounts and public services (`public_<slug>`), keeping the full discovery catalog out of model input. The backend revalidates public services as requiring no credentials before tool search or execution. Catalog reads use `connectionListTimeoutMs`, defaulting to 40 seconds; provider searches and executions have separate `connectionSearchTimeoutMs` and `connectionExecutionTimeoutMs` deadlines, defaulting to 120 and 75 seconds respectively. Execution is never retried; a timeout leaves its outcome unconfirmed.

Trial commerce reads server-decided attention and exposes display-only offers to the Client. The optional token balance arrives as soon as the token trial is active and reports confirmed quota separately from the accounting hold. Trial status includes the current login’s inference holds and releases a hold when a subscription confirms paid access to the same group. Signed conversion and checkout authorizations remain in the Host's bounded, expiring quote cache. Every request captures its owning account, and confirmation rechecks that identity before submitting the exact offer. A quote, card setup, plan transfer and payment confirmation remain distinct operations. The server’s `X-Verboo-Quote-Rejected` marker releases a rejected authorization for a fresh quote only when no charge started; an unconfirmed write retains its original recovery identity. New Pix checkouts use a separately signed BRL quote; pending purchases resume their original attempt. Payment URLs are restricted to the supported Stripe destinations. Commercial endpoints remain owner-only in shared sessions; this data is not exposed to the model or its context cache.

An Agent search may supply one exact catalog slug. The Host returns that service’s display name for an authorization offer if the catalog enables account authorization and the user has no connected or pending account for the service.

Server reads return the account's own servers with one status, address, plan resources and paid period. The provider behind a server never enters this projection. Power and reinstall commands are fenced to the login that sent them, and the backend verifies ownership; reinstalling also requires the exact server name. `renameServer` changes only the name that the account sees. `getServerUsage` runs one short command in the environment of the customer over the connection that `runOnServer` uses, and returns the processor share of the last second, memory without file cache, and disk. The first two count what the cloud mode runs in that environment, such as the copy of the files, but not the program that manages the server. The customer controls that environment, so its answer is validated and never trusted for a decision. `hasServers` answers from the last read of the same login and refreshes in the background after a minute. Purchases and renewals open the official servers page.

Host-only calls run a command on a server or copy files to it. Each call gets a single-use ticket from the account API and connects directly to the server over TLS 1.3. The server signs its own certificate, so the Host compares the certificate hash with the one from the account API before sending anything. These calls never retry: a connection lost after sending leaves the outcome unknown, and failures return fixed codes without the address or ticket.

A project can also work on one of these servers. `switchCloud` makes a project work there or on this computer again, one side at a time, and its conversations keep their identity. The open conversation moves with it. The page only ever talks to this Host: it relays the calls of a conversation that is away to the [engine](../../bundle/verboo-cloud/README.md) over the same verified TLS connection, joins what that engine announces with its own events, and copies the log back while it grows. The copy opens the conversation at once, before the server gives the rest, stands for it while the server does not answer, and continues it here at any time. The log of a conversation never ends before its opening because a server was lost or the conversation changed side: the relay asks the side that has it then. Other conversations of the project follow before their next message. One that was never there is sent without asking first what the server has of it, and the list of the server is read again only after the message, so the user waits for neither. A message or another call that starts work waits up to half a minute for a server that may answer again, and meanwhile the Host replaces a silent connection and tries a lost one every second. Only a message is sent again when its connection is lost before the answer: the engine accepts each `requestId` once, and may have done any other call already. A server that is off or refuses the account fails at once. All of them return after the project, one at a time and first the one that is used, because the server may be off later. The server session stays in the memory of the Host.

The [files program](../../../native/README.md) named by `cloudFilesProgram` keeps the two folders of a project the same, whichever side works. A switch first makes them equal and carries the Git commits. Files with keys and passwords stay behind until the user decides (`allowCloudSecrets`), a file that both sides changed waits for a choice (`resolveCloudConflict`), and a side that comes back without the folder, or with it empty, erases nothing on the other (`restoreCloudFiles`). The first copy can take long, so it does not depend on the page: it goes on after a lost connection, a reload or a restart, `watchCloud` tells that the project is going there, and the page repeats the request. The Host remembers the conversation that was open. Only `abandonCloud` ends it, which keeps what the server already has for the next request. `watchCloud` also streams where each project works. Without the program the feature reports itself as unavailable and nothing else changes.

[Schedules](../../schedule/schedule/README.md) go with the project of the conversation or folder that they name, so they are delivered while this computer is off. The page keeps one list and the relay sends each change to the side that has the task. A task leaves one side before the other one stores it, and the `cloud_schedules` domain keeps it in between, so an interruption loses nothing and one side delivers each occurrence. A conversation that starts on the server, as the one of a scheduled task, appears here in its project like any other and has the permissions of a new conversation when it comes back.

The [ChatGPT account](../../credentials/openai-account/README.md) of this computer goes along. The server keeps a copy of the current access, never what renews it, from before a project goes there until its last project and conversation are back, or the user signs out. A new access replaces the copy, and a server that was away gets it when it answers. The `cloud_accounts` domain records each copy until its access ends, so that one left behind is deleted after a restart. Only a sign-out or a server without work deletes a copy; an account that this computer cannot read at the moment leaves it.

A conversation on a server also uses what belongs to that server. `watchServerBrowser` streams its page to one window and takes the mouse, keyboard and commands of the user back over the same call; a lost connection is opened again with a growing wait. A file goes to the page through an authenticated route of this Host, and `saveServerBrowserDownload` brings one to the Downloads folder; neither becomes part of the project. The vault calls read names, sites and uses, and only ever send secrets: nothing returns a stored one. `answerVaultRequest` answers a request of a conversation with a new item.

`watchCloud` also tells what conversations did while no window was open, until `seenInCloud` marks it as read. The web address of a schedule is created at the account server, which keeps only its hash, and the engine of the project receives the requests. While a project works on a server, this Host lends it the [MCP servers](../verboo-mcp/README.md) and the skills of the user, sends each change, and takes both back with the last project. The `cloud_tools` domain records each loan until the server confirmed its removal, or for thirty days without an answer.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

Each request captures the installation session and rejects a response after account replacement. Remote exposes only display data, short-lived authorization links and public billing URLs. Agent execution stays Host-only and delegates ownership checks to the central backend. An unconfirmed provider write must be inspected before repeating it.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Architecture](../../../docs/architecture.md) — shared Cordis engine.
- [Desktop runtime](../../../apps/desktop/tauri/README.md) — development and builds.

<a id="model-experience"></a>
## Model Experience

### Product integration

#### What the model sees

`VerbooProduct` registers no prompt or tool schema. The connections extension owns the model-visible tools and recorded results.

#### Token effect

None directly; downstream tools own returned result tokens.

#### KV Cache effect

Stable tools and prompt prefixes remain unchanged; user submissions and tool results append to the existing Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Files erased on one side are erased on the other, however many they are. Only a folder that is missing or empty when the two sides meet again waits for the user.
- A project works on one server. The tools of this computer are not available to a conversation that is away.
- A lent MCP server or skill stays on a server that does not answer until it answers again. When two computers lend the same MCP name, the last change wins.
- Requests to the web address of a paused schedule, or of one whose project is on this computer, are accepted and discarded.
- A schedule can be delivered twice when its project came back without its server: both sides have it until the server answers and forgets its own. A schedule that had not created its conversation yet reserves another one, so each side may create one, and later deliveries continue in the one from this computer.
- An agent lists and changes only the schedules of the side where its conversation works. The page shows all of them.
- While the engine of a server is older than this feature, the schedules of its projects wait here without being delivered.
- The copy of the ChatGPT account works for some days after this computer was last open, until its access ends. A sign-out reaches a server that does not answer when it answers again.
- A new branch of a conversation that worked on a server receives the permissions of this computer right after it is created. If the app stops between those two steps, the branch keeps what was allowed on the server.
- Catalog and subscription loading require both central API projections. Payment and entitlement decisions remain on the Verboo website and backend.

<a id="dev-note"></a>
### Dev Note

None.
