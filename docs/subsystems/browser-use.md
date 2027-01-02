# Browser use

English | [中文](browser-use.zh.md)

Browser use lets a model inspect and operate web pages through a configured backend. DSH owns the task loop; the provider supplies browser operations and keeps browser state across turns of one live Session.

## Choose a provider

Mount [`dsh-browser-use`](../../packages/browser-use/browser-use/README.md) and one provider in the same composition. The MCP and Stagehand providers are experimental public npm packages and require explicit activation. The Verboo product bundle mounts its Chrome extension provider automatically, and the cloud bundle replaces it with the browser of the server.

| Provider | Integration |
|---|---|
| [Playwright MCP](../../packages/experimental/browser-use-playwright-mcp/README.md) | Playwright's browser-control MCP tools |
| [Chrome DevTools MCP](../../packages/experimental/browser-use-chrome-devtools-mcp/README.md) | Chrome DevTools inspection and control through MCP |
| [Stagehand](../../packages/experimental/browser-use-stagehand-native/README.md) | Native browser operations with AI-assisted actions, observation, and extraction |
| [Verboo Chrome extension](../../packages/browser-use/browser-use-verboo-extension/README.md) | Existing Chrome profile connected through Native Messaging and local IPC |
| [Verboo Server](../../packages/browser-use/browser-use-verboo-server/README.md) | Browser of a customer server, watched and controlled from the desktop app |

The shared service registers only a name and rejects any second provider, including another instance with the same name. It has no common browser-operation methods, browser resources, or model-controlled selector. Provider configuration in a profile or preset selects launch or attachment for that activation.

## Session ownership

A launched browser belongs to the exact live Agent and Session that uses it. Calls across turns reuse that browser. Disposing the Session runtime closes its launched resources; reloading or forking a Session starts fresh browser state. Browser profiles and login state are not restored from the Session log.

An attached browser remains externally owned. The provider reserves it for one Session within that provider instance, preserves its existing browser state, and rejects simultaneous attachment by another Session. Teardown disconnects and leaves the external browser running. Separate DSH processes and other clients remain outside this reservation.

Provider shutdown stops tool admission and waits for owned work and resource cleanup before releasing the shared provider registration. Cancellation cannot undo a browser action already delivered.

## Verboo Chrome extension

The Verboo provider controls the user's existing Chrome profile, including its active login state. Tools are registered in each conversation's Agent scope. Every new browser task opens a background tab group; only tabs created by that task join the group, and finishing the task keeps the group open. Existing tabs can be inspected without being moved. Separate tasks use separate groups and can run concurrently.

Chrome history searches are limited to the previous 30 days. Downloads use Chrome's configured download folder. Page observation brings a tab forward only for a verified login, MFA, or CAPTCHA challenge, then waits for the user to complete it. The extension queues simultaneous challenges by age. If a task start has an unknown outcome, `browser_task_recover` resumes the same task ID while the extension's session is available; after an extension or browser restart, a durable marker prevents duplicate creation and asks the agent to stop for inspection.

The Verboo provider can inspect all tabs and groups, open background task tabs, navigate existing tabs in place, observe and operate page controls, search history and downloads, and start downloads in Chrome's configured folder. After a successful task, the agent asks whether to save a reusable site skill and asks for its destination before writing it.

The Native Messaging host connects to the Host through a loopback-only TCP socket with a random per-user token. The extension sends commands to the existing Host conversation; it does not create another conversation or Agent.

The Chrome Manifest V3 source and its Web Store package workflow are maintained in the standalone [verboo-code-browser-extension repository](https://github.com/verbeux-ai/verboo-code-browser-extension); this repository keeps the desktop host and conversation provider.

## Verboo Server browser

The base system of a customer server runs the browser in a container of its own, apart from the engine and from the environment where commands run. Each conversation has its own pages, and sign-ins stay between conversations until the user clears a site. The user watches the same pages in the Browser tab and can take control; the base system, not the engine, holds the AI back meanwhile. Saved sign-ins are typed by the base system, which tells the engine only whether the page accepted them.

## MCP initialization

An MCP provider initializes one client for each live Agent created after the provider loads. The existing serial `agent/created` event awaits connection and discovery before creation or resume completes and queued input runs. The client remains with the Session across turns. Startup failure or cancellation rejects creation or resume and triggers client cleanup.

If an attachment is busy, that activation continues without the browser and does not retry on later turns. After release, a newly created or resumed activation can acquire it. Loading or reloading the provider does not adopt already active Sessions; the [shared runtime](../../packages/experimental/browser-use-runtime/README.md) owns these initialization rules.

## Tools and recorded results

Provider tools use the normal DSH execution pipeline and Session log. The providers own their tool schemas, result rendering, image support, configuration, and upstream limitations; the shared service adds no model-visible content. Stagehand's AI-assisted operations use its explicitly configured native model while DSH retains the task loop. DSH model routing, credential reuse, underlying inference request/response capture, and integration into Session usage accounting are deferred; returned SDK data and metadata remain ordinary logged tool results.

Browser MCP connections also expose [resources and server instructions](mcp.md). Resource calls addressed to a browser server use its Session queue and reject other Sessions; server instructions are assembled only for its owning Session.

The [decision record](../../.agents/notes/implemented/architecture/2026-09-12-browser-use-provider-registration.md) explains the registration-only service and per-Session ownership.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbrowseruse--browseruseregistry"></a>

### `ctx.browserUse` — `BrowserUseRegistry`

Owns one optional provider registration in the shared browser-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: BrowserUseProviderName): () => Promise<void>
```

Source: [`packages/browser-use/browser-use/src/index.ts`](../../packages/browser-use/browser-use/src/index.ts)

<a id="verboo-server-events"></a>

### `verboo-server/*` events

<a id="verboo-serverrequest--waterfall"></a>

#### `verboo-server/request` — waterfall

Show a request of a conversation on a server to the user. Return what the user did, or call `next()` to leave the request to another listener. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`).

```ts cordis-catalog
/**
 * Show a request of a conversation on a server to the user. Return what
 * the user did, or call `next()` to leave the request to another listener.
 * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`).
 * @param event - request, the conversation that waits, and its lifetime.
 * @mode waterfall
 */
'verboo-server/request'( this: Scoped<Agent>, event: ServerRequestEvent, next: () => Promise<ServerRequestOutcome | null>, ): Promise<ServerRequestOutcome | null>
```

Types: [Agent](core.md) · [Scoped](scope.md)

Source: [`packages/browser-use/browser-use-verboo-server/src/types.ts`](../../packages/browser-use/browser-use-verboo-server/src/types.ts)
<!-- END GENERATED cordis-surface -->
