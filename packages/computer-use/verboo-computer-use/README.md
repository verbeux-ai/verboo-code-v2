---
description: "The Verboo Code desktop tool that lets a conversation see and control the computer while its user keeps the switch on."
kind: "package-reference"
---

# @deepseek-ai/dsh-verboo-computer-use

English | [中文](README.zh.md)

## Summary

Registers `desktop_computer_use`, which lists windows and screens, opens an application, clicks, types, scrolls, or drags in one window or screen at a time, and waits while the user does a step. The switch of the desktop application is the permission for the whole computer; the tool asks nothing else. The Verboo Code desktop application owns the switch and the native input, so the tool refuses to run anywhere else. The selected model must accept images.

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
| [`src/tool.ts`](src/tool.ts) | Arguments, remembered pictures, and results |
| [`src/desktop.ts`](src/desktop.ts) | Requests to the desktop application, reply validation, and explanations of its refusals |

Each call first reads the switch and its `epoch`. Turning computer control off or on changes the epoch, which discards the pictures this tool remembers. The desktop application compares the epoch again on every operation, so a request from before a change never runs.

An action applies to the window or screen of the last picture. The desktop application brings a window forward and refuses when it moved, changed size, or is covered at the target position. Where the system tells which program owns a position, a screen refuses the ones of Verboo Code and of password or permission dialogs. One operation runs at a time. Cancellation and unloading stop it and release pressed keys and buttons.

`wait_for_user` requires `say`, one short sentence with what the user has to do. The tool cuts it to 120 characters, and the desktop application shows it beside the pointer of the agent. Other actions show no words, and the tool ignores a sentence given with them. The wait ends with `changed`, `message`, or `nothing` after at most ten minutes, always with a new picture, from which the model decides whether the step is complete.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer use](../../../docs/subsystems/computer-use.md) — ownership and platform support.
- [Verboo Code Desktop](../../../apps/desktop/tauri/README.md#computer-use) — the switch, system permissions, the bar, the balloon, and native input.
- [Shared registration](../computer-use/README.md) — the exclusive provider slot.

-----

<a id="model-experience"></a>
## Model Experience

### Desktop tool

#### What the model sees

One tool, `desktop_computer_use`, with the actions in [`src/tool.ts`](src/tool.ts). The list holds the title of every visible window and each screen. Every action returns the identity of the window or screen and a picture with a red mark where the pointer acted. A refusal says whether input was sent and what to do next. The description sends applications, browsers of the user and anything on their screen to this tool, and other web pages to the browser tools. It asks for no text between the actions, for one short sentence at the end, for `wait_for_user` where only the user can act, and for an explicit answer before consequential steps.

#### Token effect

The tool definition joins every request of a conversation. Each action adds one picture and a short JSON line.

#### KV Cache effect

The definition is constant while the provider is loaded. Results append to the conversation.

### Messages of the bar

#### What the model sees

A message that the user wrote in the small bar over their applications is recorded with `surface: 'computer-bar'`. Each one is followed by the text in [`src/guidance.ts`](src/guidance.ts) as a context message of kind `verboo-computer-bar`: work on the screen, before the browser tools and web search, look at the front window first, and answer in one short sentence. The message itself stays as the user wrote it.

#### Token effect

Each message of the bar adds the guidance, about 300 tokens. Messages from the window of the application add nothing.

#### KV Cache effect

The guidance is appended after the message and never rewritten, so the prefix before it stays the same.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Consequential steps** — the switch covers every step. The tool description tells the model to ask before sending, paying, or deleting; no code recognizes those steps.
- **Waiting for the user** — the end of a wait means that the screen changed, not that the step succeeded. A video or another program can end it early; the model then looks at the picture and waits again.
- **Shared keyboard and focus** — typing uses the keyboard of the computer, and the target window comes to the front. The pointer is separate; [Verboo Code Desktop](../../../apps/desktop/tauri/README.md#computer-use) lists the input that borrows the one of the user for a moment.
- **Terminals** — a command typed into a terminal window runs outside the command sandbox.
- **Wayland** — the desktop shares whole screens and reports no windows, so the tool lists only screens and cannot recognize the password and permission dialogs of the system on them. Text outside ASCII goes through the clipboard and replaces its content; a terminal that does not paste with Ctrl+V does not receive it.

<a id="dev-note"></a>
### Dev Note

None.
