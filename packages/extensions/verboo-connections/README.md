---
description: "Let an Agent discover and execute tools using the signed-in user’s connected accounts. Connections are selected by opaque account ID, and every execution uses the discovered tool version."
kind: "package-reference"
---

# @deepseek-ai/dsh-verboo-connections

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

Let an Agent discover and execute tools using the signed-in user’s connected accounts. Connections are selected by opaque account ID, and every execution uses the discovered tool version.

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

The `verboo` profile mounts this extension. It attaches its [tool contribution](src/account-tools.ts) to each Agent through the existing lifecycle, including Agents already present when the plugin loads. With `accountTools: false`, Agents get only the [connection tools](src/tools.ts), and the Host needs no `ctx.verbooMcp`; the engine on a customer server uses this.

`connections_list` returns owned accounts and public services that require no credentials. Public service IDs use `public_<toolkit>`; the backend checks the toolkit’s no-auth declaration and discovered tool version for each execution. OAuth and user-supplied credentials remain in Composio’s hosted authorization flow.

`connections_search` is the entry point for integration work. It reads the account’s connections, asks the provider for the tools that match a capability, and registers each match in the calling Agent’s own tool registry as `connection__<toolkit>__<slug>`, with the provider’s own description and argument schema projected onto the enforced subset. The model calls those tools directly on its next step, so one request can search an inbox and then reply through the same conversation. Connected accounts are searched before public services; a public service does not make its connected account ambiguous. A service with several connected accounts is reported as ambiguous instead of being guessed: the Agent asks which account to use and searches again with that `connectionId`. Repeating a search replaces an older provider version instead of duplicating the tool, and a name already serving another account is never reused. The registry is disposed with its Agent scope, so a later conversation starts with only the base tools.

Searching for an exact service that still requires user authorization can return a structured connection suggestion. The Agent waits for the user to authorize the service in Connections before attempting it again.

A replacement is validated before the old registration is withdrawn. If the new provider schema is unavailable, the search reports the error and the previous version remains callable for that conversation. The Agent is also guided to inspect any provider dispatcher’s own help and nested action schemas before calling them.

Provider search results may be imperfect. The Agent is instructed to inspect each tool's description and argument schema and search again when the returned actions do not match the request.

The same contribution installs the [MCP server tools](src/mcp-tools.ts) over `ctx.verbooMcp`. `mcp_servers_list` reads the account’s own servers with the tools each exposes and what blocks one that cannot connect. `mcp_server_save` and `mcp_server_remove` change that set, and both ask the human through `ctx.approval` first: a stdio server runs a command on the Host, and a removal withdraws tools mid-conversation. With no composed answerer, or with a session that answers anything but `allowed-once`, the write is refused and reports why so the Agent stops rather than retrying.

The first-party [plan tools](src/plan-tools.ts) let a user check their subscriptions, review an exact server quote, confirm a plan change, cancel renewal, and check the original operation in the conversation. The approval names the target billing cycle, including when only the cycle changes. The Host binds each approval to the login that prepared it. A plan change uses its signed, expiring quote once. Cancellation checks the displayed period and current permission again before submission. The tools share the Plans page's canonical API, recovery records and Revenue Journey identity. Payment authorization, when required, continues from Plans.

The [`vps` tool](src/server-tools.ts) reads the status of the user's own servers, runs commands on one, copies a local project to it, and starts, stops, restarts or reinstalls it. It is declared only while the Host knows that the account has a server; that check answers from memory and never delays a step. Everything except reading and starting requires the user's confirmation in the app, and the prompt names the server and the command, files or consequence. A conversation with full access cannot show prompts: these actions then run directly, while reinstalling, which erases the server, is refused and left to the Servers page, and sending credentials is refused until the user can confirm. With several servers, the tool returns the list and asks for an exact ID. Buying and renewing stay on the website.

[Project selection](src/server-files.ts) for a copy follows `.gitignore` even without a repository or an installed git, and leaves out version history and dependency folders. Files that look like credentials, such as `.env` and private keys, stay behind and are named in the result; the user confirms their list before they are ever sent.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The Agent contribution is disposed with its owning fiber. The backend derives the actor from authenticated identity, verifies connection ownership and toolkit membership, and pins the tool version before executing once. Provider keys never become tool arguments. Ambiguous write failures instruct the Agent to inspect the service before retrying.

Each discovered tool validates its arguments against the projected schema before executing through the product API with the connection and version its own search resolved, so a later search cannot redirect an earlier call. Local schema references and unions of distinct JSON types are projected onto the enforced tool-schema subset: unsupported keywords and undeclared `required` keys are dropped rather than forwarded. A definition larger than `discoveryMaxSchemaBytes` first shortens annotations, then removes them; if its schema still exceeds the budget, the tool is not registered and discovery reports `schema_unavailable`. One search registers at most `discoveryMaxTools` tools across at most `discoveryMaxTargets` connections, so a broad query cannot flood the request with declarations.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Architecture](../../../docs/architecture.md) — shared Cordis engine.
- [Desktop runtime](../../../apps/desktop/tauri/README.md) — development and builds.

<a id="model-experience"></a>
## Model Experience

### Product integration

#### What the model sees

`connections_list` lists accounts and credential-free public services; `connections_search` turns a capability into callable tools. Each match becomes a `connection__<toolkit>__<slug>` declaration on the next request, carrying the provider’s name, description, and projected argument schema, and its result returns the provider’s JSON. `mcp_servers_list`, `mcp_server_save` and `mcp_server_remove` read and change the account’s own MCP servers. A save or removal reaches the model only after the human approves it; a refusal returns an actionable code instead of the change. A prompt section tells the model that connected services exist and that `connections_search` is how to reach them. Tool schemas and results are recorded by the existing tool pipeline. The plan tools return only display amounts, dates, action permissions, fixed statuses and opaque IDs. The transcript keeps the tool calls and the one-shot approval decision. Provider URLs, signed tokens and account credentials stay out of model requests and tool results.

#### Token effect

The stable schemas cover connection discovery, MCP server management and the five product plan actions. An account with servers adds the `vps` schema, so gaining the first server or losing the last one changes the declared tools once. Each search adds the declarations it registered — at most twelve, each bounded by its description and schema budgets — and those declarations stay for the rest of the conversation. Discovered results append to the transcript. Each enabled MCP server adds the tool schemas it advertises.

#### KV Cache effect

The base tools and prompt prefixes remain unchanged. A search that registers new tools changes the declaration prefix once, at the step that discovers them; every later request in the conversation reuses it until another search adds more. User submissions and tool results append to the existing Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- OAuth providers without managed authorization need a product auth config on the server. A provider action can commit before a network failure; writes are never retried automatically.
- Discovered tools are scoped to the conversation that searched for them, so a provider action the model needs later costs another search step.
- A provider tool whose compacted arguments exceed `discoveryMaxSchemaBytes` cannot be registered until its definition fits the configured budget.
- A copy to a server adds and replaces files but never deletes one, and nothing is copied back. Credentials are recognized by file name, so a password written in ordinary source code is not detected.
- An MCP server added from a conversation is stored for the Host, not for that conversation, and stays enabled until the user switches it off or removes it.

<a id="dev-note"></a>
### Dev Note

None.
