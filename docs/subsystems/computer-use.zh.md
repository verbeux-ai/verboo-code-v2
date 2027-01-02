# 计算机操作

[English](computer-use.md) | 中文

计算机操作让模型通过配置的提供方查看并控制本地桌面上的应用。Verboo Code 桌面版在 macOS、Windows 和 Linux 上自带一个提供方；其他组合没有提供方。

## 在 Verboo Code 桌面版中使用

消息框中的电脑按钮用于开启和关闭电脑控制。该开关是唯一的许可：开启期间，所有会话都可以使用整台电脑，任何应用都不再询问。按 Ctrl+Space 可在其他应用上方打开一个小条。它向会话发送消息，并可停止正在进行的工作。模型有自己的可见指针，旁边的小气泡用一句短句说明模型在做什么。需要用户完成某个步骤时，气泡会提出请求；屏幕出现变化后，工作自动继续。

| 所有者 | 职责 |
|---|---|
| [`dsh-computer-use`](../../packages/computer-use/computer-use/README.zh.md) | 每个组合只注册一个提供方 |
| [`dsh-verboo-computer-use`](../../packages/computer-use/verboo-computer-use/README.zh.md) | `desktop_computer_use` 工具及其记录的图片 |
| [桌面应用](../../apps/desktop/tauri/README.zh.md#computer-use) | 开关、系统权限、小条、气泡、图片、指针和键盘 |

由桌面应用决定请求能否执行。关闭电脑控制会停止正在执行的操作，并拒绝之后的所有操作；模型无法自行开启。Verboo Code 自身以及系统请求密码或权限的对话框由用户处理。Wayland 是例外：它不说明某个位置属于哪个程序，因此共享屏幕上的此类对话框会像其他窗口一样接收输入，而 Verboo Code 只隐藏自己的窗口。

在终端窗口中的输入会在[命令沙箱](sandbox.zh.md)之外执行命令，因为终端是用户的普通应用。如果会话必须留在沙箱内，请关闭电脑控制。

## 生命周期和桌面共享

提供方在停止工具和正在执行的操作期间保留注册。共享服务只注册名称，拒绝任何第二个提供方，不包含桌面操作方法。

提供方每次只执行一个操作。注册不会为某个 Session 预留桌面：调用方负责协调跨 Session 的完整观察、操作和验证流程。取消调用会松开按下的按键和按钮，但无法撤销应用已收到的输入。

## 结果和平台要求

工具使用常规执行流程和 Session 日志。每个操作都返回窗口或屏幕的图片，因此工具需要接受图像输入的模型。

| 系统 | 系统权限 | 目标 | 用户如何停止 |
|---|---|---|---|
| macOS | 辅助功能和屏幕录制 | 窗口和屏幕 | Esc、小条或开关 |
| Windows | 无 | 窗口和屏幕 | Esc、小条或开关 |
| 使用 X11 的 Linux | 无 | 窗口和屏幕 | Esc、小条或开关 |
| 使用 Wayland 的 Linux | 桌面的屏幕共享询问 | 仅屏幕 | 桌面的共享标志或开关 |

[提供方注册决策](../../.agents/notes/implemented/architecture/2026-09-12-computer-use-provider-registration.zh.md)和[桌面控制决策](../../.agents/notes/implemented/architecture/2027-01-01-desktop-computer-control.zh.md)记录了理由。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
