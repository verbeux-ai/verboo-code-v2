# Computer use

English | [中文](computer-use.zh.md)

Computer use lets a model see and control applications on the local desktop through a configured provider. Verboo Code Desktop ships one on macOS, Windows, and Linux; other compositions have none.

## Use it in Verboo Code Desktop

The computer button in the message box turns computer control on and off. This switch is the only permission: while it is on, every conversation may use the whole computer, and no application asks again. Ctrl+Space opens a small bar over other applications. It sends messages to the conversation and stops its work. The model has its own visible pointer, and a small balloon beside it says in one short sentence what the model does. When a step belongs to the user, the balloon asks for it and the work continues by itself once the screen shows a change.

| Owner | Responsibility |
|---|---|
| [`dsh-computer-use`](../../packages/computer-use/computer-use/README.md) | One provider registration for each composition |
| [`dsh-verboo-computer-use`](../../packages/computer-use/verboo-computer-use/README.md) | The `desktop_computer_use` tool and its recorded pictures |
| [Desktop application](../../apps/desktop/tauri/README.md#computer-use) | The switch, system permissions, the bar, the balloon, pictures, pointer and keyboard |

The desktop application decides whether any request runs. Turning computer control off stops the running operation and refuses every later one; the model has no way to turn it on. Verboo Code itself and the dialogs in which the system asks for a password or a permission stay with the user. Wayland is the exception: it does not tell which program a position belongs to, so such a dialog on a shared screen receives input like any other window, and Verboo Code only hides its own windows.

Input in a terminal window runs commands outside the [command sandbox](sandbox.md), because the terminal is an ordinary application of the user. Turn computer control off when a conversation must stay inside the sandbox.

## Lifetime and desktop sharing

A provider retains its registration while it stops its tool and running operations. The shared service registers only a name, rejects any second provider, and has no desktop-operation methods.

The provider runs one operation at a time. A registration does not reserve the desktop for a Session: callers coordinate complete observe, act, and verify workflows across Sessions. A cancelled call releases pressed keys and buttons but cannot undo input that an application already received.

## Results and platform requirements

Tools use the normal execution pipeline and Session log. Every action returns a picture of the window or screen, so the tool requires a model that accepts images.

| System | Permission of the system | Targets | How the user stops it |
|---|---|---|---|
| macOS | Accessibility and Screen Recording | Windows and screens | Esc, the bar, or the switch |
| Windows | None | Windows and screens | Esc, the bar, or the switch |
| Linux with X11 | None | Windows and screens | Esc, the bar, or the switch |
| Linux with Wayland | The screen-sharing question of the desktop | Screens only | The sharing sign of the desktop, or the switch |

The [provider registration decision](../../.agents/notes/implemented/architecture/2026-09-12-computer-use-provider-registration.md) and the [desktop control decision](../../.agents/notes/implemented/architecture/2027-01-01-desktop-computer-control.md) record the rationale.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcomputeruse--computeruseregistry"></a>

### `ctx.computerUse` — `ComputerUseRegistry`

Owns one optional provider registration in the shared computer-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: ComputerUseProviderName): () => Promise<void>
```

Source: [`packages/computer-use/computer-use/src/index.ts`](../../packages/computer-use/computer-use/src/index.ts)

<a id="ctxdesktopcomputer--desktopcomputer"></a>

### `ctx.desktopComputer` — `DesktopComputer`

Private transport published by the desktop Host.

```ts cordis-catalog
/**
 * Run one native operation.
 * @param sessionId - conversation that the operation belongs to.
 * @param command - operation understood by the desktop application.
 * @param signal - cancellation; the desktop releases pressed buttons and keys.
 * @returns the operation's reply.
 */
request(sessionId: string, command: Record<string, JsonValue>, signal: AbortSignal): Promise<JsonValue>
```

Source: [`packages/computer-use/verboo-computer-use/src/desktop.ts`](../../packages/computer-use/verboo-computer-use/src/desktop.ts)
<!-- END GENERATED cordis-surface -->
