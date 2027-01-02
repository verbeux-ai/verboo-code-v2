---
description: "Give the engine of a Verboo Server the browser, the vault, the web addresses and the lent tools of its base system."
kind: "package-reference"
---

# @deepseek-ai/dsh-browser-use-verboo-server

English | [中文](README.zh.md)

## Summary

Connects the engine of a customer's Verboo Server to the base system of that server. Conversations get a browser that the user can watch and take over, sign-ins and API keys that they use without seeing a secret, and the MCP servers and skills of the user's computers. Automations start when another system calls their web address, and the base system learns which conversations finished or wait for the user.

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

The [cloud bundle](../../bundle/verboo-cloud/README.md) mounts this plugin. It needs `@deepseek-ai/dsh-browser-use` and the file, sandbox and working-directory services of the same engine. Without a gateway, schedules, an MCP manager or a skill registry, the parts that use them stay off.

| Field | Default | Effect |
| --- | --- | --- |
| `origin` | required | HTTP origin of the base system. Only an origin on `127.0.0.1` is accepted, and another one fails at load. |

Other packages read two types from `@deepseek-ai/dsh-browser-use-verboo-server/types`: `ServerRequest`, which is what a conversation needs from the user, and the `verboo-server/request` event that carries it to a window. The first window that answers settles the request.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The base system owns the browser, the vault, the addresses and the connections of the lent MCP servers. This engine belongs to the customer and is treated as untrusted there: it receives references, never a secret, and every decision about what a conversation may use is made by the base system.

- **Browser.** The plugin provides `desktopSidebarBrowser`, so the sidebar tools of [the extension package](../browser-use-verboo-extension/README.md) act on the pages of the server with their usual schemas. Each conversation has its own pages.
- **Requests to the user.** A request goes to every window of the conversation and to the base system at once, and the first answer ends both. While no window can show it, it is offered again every five seconds. A subagent cannot ask, and returns what it needs to the conversation that started it.
- **Secrets in text.** The base system replaces the values of its vault by `••••••••`. It does so in what the user writes and in the body of a web request while it forwards them, so the session log never has them. This plugin sends it every tool result, every text that a schedule prints or delivers, and each message again before the model step. A result that could not be checked is withheld with an error, because it would stay in the log.
- **Web addresses.** The base system keeps each request until this plugin says that its automation got it or that there is none. Requests that arrive while the automation runs are delivered together afterwards. Delivery is at least once.
- **Lent MCP servers and skills.** The plugin follows the base system and registers what the computers lend with the MCP manager and the skill registry. It removes a contribution when its computer takes it back.
- **Notices.** The plugin reports `finished`, `failed`, `waiting` or `working` for each conversation of the user, without any text of it.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Cloud bundle](../../bundle/verboo-cloud/README.md) — the composition that mounts this plugin.
- [Schedules](../../schedule/schedule/README.md) — automations that start by a web address.
- [Product Host](../../api/verboo-product/README.md) — the computer's side: the live view, the vault page and what it lends.

-----

<a id="model-experience"></a>
## Model Experience

### Browser of the server

#### What the model sees

The sidebar browser tools, and `sidebar_browser_ask_user`, `sidebar_browser_sign_in`, `sidebar_browser_answer_dialog`, `sidebar_browser_save_download` and `sidebar_browser_send_files`. A prompt section explains that the user can watch and take over, that `localhost` reaches the programs of the project, and when to ask the user. An observation lists in `savedLogins` the sign-ins that fit the page, each with a reference. Page content is untrusted data.

#### Token effect

The tool schemas and the prompt section are in every request of a conversation on the server. Observations and screenshots are ordinary tool results.

#### KV Cache effect

The definitions are fixed for a release, so the prefix stays stable.

### Vault

#### What the model sees

`vault_ask_user`, `vault_list_keys` and `vault_write_key`, and a prompt section that tells it to use references and never to ask for a secret in the conversation. For a key it receives an address of the server that adds the key to each request. Secrets in messages and results appear as `••••••••`.

#### Token effect

Three tool schemas and one prompt section. Hiding a value can change the length of the text that contains it.

#### KV Cache effect

Each message is checked once, before it enters the log, so a later change in the vault does not rewrite earlier text.

### MCP servers and skills of the computers

#### What the model sees

The same tools and skills as on the computer that lends them, under the same names. A project skill appears only in its project.

#### Token effect

Each lent MCP server adds the schemas of its tools, and each skill adds its name and description.

#### KV Cache effect

A change on a computer changes the tools or the skill list of the conversations on the server, and with them the prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A subagent has pages of its own, and nobody can watch them.
- The model observes only the main frame of a page. A sign-in inside a frame of another site is not filled.
- Output that a tool streams while it runs is not checked for secrets. Only the result that the session keeps is.
- A key that the user allowed for programs, and the variables of an MCP server that runs as a command, are in the customer environment, where a command of the model can read them. Tool results still hide the values.
- The saved prompt of a schedule keeps the text that the user wrote, and only its deliveries hide secrets. The history of a conversation that came from a computer stays as it was written there.
- The base system refuses a screenshot of a page that has a secret as text. It does not find one inside an image or a frame of another site.
- Secrets shorter than six characters are not hidden, because they also match ordinary text.

<a id="dev-note"></a>
### Dev Note

None.
