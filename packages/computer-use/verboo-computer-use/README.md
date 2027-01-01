---
description: "The Verboo Code desktop tool that lets a conversation see and control the applications its user allows."
kind: "package-reference"
---

# @deepseek-ai/dsh-verboo-computer-use

English | [中文](README.zh.md)

## Summary

Registers `desktop_computer_use`, which lists windows, opens an application, and clicks, types, scrolls, or drags in one window at a time. Each application needs the user's permission once; the permission lasts for that conversation until the user turns computer control off. The Verboo Code desktop application owns the switch and the native input, so the tool refuses to run anywhere else. The selected model must accept images.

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

The desktop application mounts the provider beside the shared registration service:

```yaml
- name: '@deepseek-ai/dsh-computer-use'
- name: '@deepseek-ai/dsh-verboo-computer-use'
```

The package has no configuration. It reads `ctx.desktopComputer` on each call because the desktop Host provides that transport after the profile loads. Without the transport, the tool reports that computer control is only available in the desktop application.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| Source | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Provider registration, tool registration, and teardown |
| [`src/tool.ts`](src/tool.ts) | Arguments, permission for each application, and results |
| [`src/desktop.ts`](src/desktop.ts) | Requests to the desktop application, reply validation, and explanations of its refusals |

Each call first reads the switch and its `epoch`. Turning computer control off or on changes the epoch, which discards the permissions and pictures this tool remembers. The desktop application compares the epoch again on every operation, so a remembered permission cannot outlive the switch.

An action applies to the window of the last picture. The desktop application brings that window forward and refuses when it moved, changed size, or is covered at the target position. One operation runs at a time. Cancellation and unloading stop it and release pressed keys and buttons.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer use](../../../docs/subsystems/computer-use.md) — ownership and platform support.
- [Verboo Code Desktop](../../../apps/desktop/tauri/README.md#computer-use) — the switch, macOS permissions, the bar, and native input.
- [Shared registration](../computer-use/README.md) — the exclusive provider slot.

-----

<a id="model-experience"></a>
## Model Experience

### Desktop tool

#### What the model sees

One tool, `desktop_computer_use`, with the actions in [`src/tool.ts`](src/tool.ts). Window titles appear only after permission for their application. Every action returns the window's identity and a picture with a red mark where the pointer acted. A refusal says whether input was sent and what to do next.

#### Token effect

The tool definition joins every request of a conversation. Each action adds one picture and a short JSON line.

#### KV Cache effect

The definition is constant while the provider is loaded. Results append to the conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Steps inside an allowed application** — the permission covers the application. The tool description tells the model to ask before sending, paying, or deleting; no code recognizes those steps.
- **Shared pointer and keyboard** — input uses the user's own pointer and keyboard, and the target window comes to the front.
- **Blocked applications** — terminals, system settings, password managers, and other assistants are never controlled.
- **Linux** — the desktop application has no native input there and does not offer the switch.

<a id="dev-note"></a>
### Dev Note

None.
