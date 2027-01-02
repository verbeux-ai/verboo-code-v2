---
description: "Run the Verboo Code engine on the customer's own server, with every tool acting inside the customer environment."
kind: "package-bundle"
---

# @deepseek-ai/dsh-verboo-cloud

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

Run the Verboo Code engine on the customer's own server, with every tool acting inside the customer environment. A conversation of the desktop application moves here and back without changing its identity, and keeps working here while the computer is off.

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

A supervisor on the server starts this bundle after base, Web and `verboo-app`. It is not a profile of the desktop application. The supervisor should run it as an ordinary user, own the profile and `DSH_HOME` itself, and leave this process write access only to the data it stores there. It also provides:

| Variable | Meaning |
|---|---|
| `VERBOO_ROUTER_BASE_URL` | Loopback proxy for models, connected services and the ChatGPT account. It adds the credentials that this engine never holds. |
| `VERBOO_PROJECTS` | Projects folder, mounted at the same path here and in the customer environment. |
| `VERBOO_SCRATCH` | Folder for temporary files that both sides use, at the same path in each. This process must be able to delete what the customer environment creates in it. |
| `VERBOO_HELPER`, `VERBOO_HELPER_HASH` | Remote helper and its SHA-256, readable in the customer environment. |
| `VERBOO_PTC_BOOTSTRAP`, `VERBOO_PTC_BOOTSTRAP_HASH` | Bootstrap for programmatic tool calls and its SHA-256. |

The SSH host `vps` must reach the customer environment without a prompt.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [patch](cordis.patch.yml) replaces the local file, process and sandbox providers with the SSH ones, so commands and edits happen in the customer environment. The engine itself is treated as customer-controlled and holds no account.

- Clients may call only the endpoints listed for `typert-gateway`, which are the ones the desktop application uses. A [test](../../api/verboo-product/tests/cloud-endpoints.spec.ts) keeps both lists equal.
- Nothing here can change the composition: settings, the configuration editor, plugin management, reloading, and every extension that runs code or a program inside the engine are off. The profile may be read-only.
- `verboo-account` runs in machine mode: a permanent session whose token is a placeholder.
- Every account address points at the model proxy, which answers only for models. Product and analytics requests end there.
- `openai-account` asks that proxy which ChatGPT account it signs for, and offers no way to sign in or out. The computer lends the access to the server while a project works there, and the engine never reads it.
- The [Claude route](../../llm/llm-anthropic-console/README.md) is off, because its sign-in belongs to the computer and its program would run in the customer environment. A conversation that uses Claude asks for another model here, and uses Claude again once it returns to the computer.
- Integrations that need the customer's computer are disabled. The [server browser plugin](../../browser-use/browser-use-verboo-server/README.md) takes the place of its browser, and adds the vault of the server, the web addresses of automations, and the MCP servers and skills that the computers lend.
- The desktop Host is the only client. It relays the calls of the conversations it gave away, and [moves their logs](../../api/session-controller/src/transfer.ts) and [project files](../../api/verboo-product/README.md).
- `VERBOO_SCRATCH` holds the output that tools read back and the snapshots that git takes in the customer environment. `TMPDIR` must stay out of reach of that environment: this process loads native modules from there.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Product bundle](../verboo-app/README.md) — the layer below this one.
- [SSH connection](../../ssh/ssh/README.md) — helper transport and reconnection.

<a id="model-experience"></a>
## Model Experience

### Server composition

#### What the model sees

The same presets and tools as the product bundle, without the applications of the customer's computer. The browser is the one of the server, with [tools of its own](../../browser-use/browser-use-verboo-server/README.md#model-experience). Agents use the services connected to the account, and conversations keep using the ChatGPT models of the computer; connecting an account or a service, the plan and the servers stay in the application. Paths such as `/projects` and every command belong to the customer environment.

#### Token effect

The disabled extensions remove their tools and prompt text. The server browser plugin adds its own.

#### KV Cache effect

The composition is fixed for a release. The prefix changes when a computer changes the MCP servers or skills that it lends.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Terminals end when their conversation moves. The application asks first when a command, a background job or a turn is still running.
- File changes of turns made before a move keep their summary only on the side that made them.
- The settings and interface plugins of the computer have no effect here, and nobody can change those of the server. Its MCP servers and skills work here while a project does, except those that need a program, a path or an address of the computer.
- A schedule that names an agent preset of the computer which is not offered here cannot create its conversation.
- ChatGPT models work for some days without the computer, until the access that it lent ends. The computer lends a new one whenever the application is open.
- A skill stays on the computer when it is larger than 16 MB, has more than 2000 files, or would take the total above 48 MB. Files that hold keys, such as `.env`, never leave with a skill.
- Losing the connection to the customer environment ends the engine. The supervisor starts it again and conversations resume from storage.

<a id="dev-note"></a>
### Dev Note

None.
