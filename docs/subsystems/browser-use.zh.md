# 浏览器操作

[English](browser-use.md) | 中文

浏览器操作让模型通过配置的后端检查与操作网页。DSH 拥有任务循环；提供方提供浏览器操作，并在一个实时 Session 的多个轮次之间保留浏览器状态。

## 选择提供方

在同一组合中挂载 [`dsh-browser-use`](../../packages/browser-use/browser-use/README.zh.md) 和一个提供方。MCP 与 Stagehand 提供方是实验性公共 npm 包，需要显式激活。Verboo 产品 bundle 会自动挂载 Chrome 扩展提供方，云端 bundle 则以服务器的浏览器取而代之。

| 提供方 | 集成方式 |
|---|---|
| [Playwright MCP](../../packages/experimental/browser-use-playwright-mcp/README.zh.md) | Playwright 的浏览器控制 MCP 工具 |
| [Chrome DevTools MCP](../../packages/experimental/browser-use-chrome-devtools-mcp/README.zh.md) | 通过 MCP 进行 Chrome DevTools 检查与控制 |
| [Stagehand](../../packages/experimental/browser-use-stagehand-native/README.zh.md) | 原生浏览器操作，支持 AI（人工智能）辅助的动作、观测与提取 |
| [Verboo Chrome 扩展](../../packages/browser-use/browser-use-verboo-extension/README.zh.md) | 通过 Native Messaging 和本地 IPC 连接现有 Chrome 配置文件 |
| [Verboo Server](../../packages/browser-use/browser-use-verboo-server/README.zh.md) | 客户服务器上的浏览器，可在桌面应用中观看和控制 |

共享服务只注册名称，并拒绝任何第二次提供方注册，包括同名实例。它不包含通用浏览器操作方法、浏览器资源或模型控制的选择器。Profile 或 preset 中的提供方配置为此次激活选择启动或附加模式。

## Session 所有权

启动的浏览器属于使用它的确切实时 Agent 与 Session。跨轮次的调用复用该浏览器。Session 运行时释放时关闭其启动的资源；重新加载或 fork Session 时创建全新浏览器状态。浏览器 profile 和登录状态不会从 Session 日志恢复。

附加的浏览器仍归外部所有。提供方在该提供方实例内将浏览器保留给一个 Session，保留现有浏览器状态，并拒绝另一个 Session 同时附加。清理会断开连接并保持外部浏览器运行。独立 DSH 进程与其他客户端不受此保留约束。

提供方关闭时先停止接收工具调用，并等待自有工作与资源清理完成，再释放共享提供方注册。取消无法撤销已交付的浏览器操作。

## Verboo Chrome 扩展

Verboo 提供方操作用户现有的 Chrome 配置文件，包括其当前登录状态。工具注册在每个会话的 Agent 作用域中。每个新浏览器任务都会在后台创建标签页分组；只有该任务创建的标签页会加入分组，任务结束后分组仍会保留。现有标签页可以被查看，但不会被移动。不同任务使用不同分组，可以同时运行。

Chrome 历史记录搜索范围为过去 30 天。下载使用 Chrome 当前配置的下载文件夹。页面观测仅在确认出现登录、MFA 或 CAPTCHA 挑战时才会把标签页置前，并等待用户完成处理。多个挑战按请求时间排队。如果任务启动结果未知，只要扩展 session 仍然可用，`browser_task_recover` 就会恢复同一个任务 ID；扩展或浏览器重启后，持久标记会阻止重复创建，并要求 Agent 停下来检查。

Verboo 提供方可检查所有标签页和分组，在后台打开任务标签页，在原标签页中导航，观测并操作页面控件，搜索历史记录和下载记录，并将文件下载到 Chrome 当前配置的文件夹。任务成功完成后，Agent 会询问是否保存可复用的网站 skill；只有用户明确同意并确认每次的保存位置后才会写入。

Native Messaging 主机通过仅限回环地址的 TCP 套接字与 Host 连接，并使用每用户随机令牌。扩展向现有 Host 会话发送命令；不会创建另一个会话或 Agent。

Chrome Manifest V3 源码与 Web Store 打包流程由独立的 [verboo-code-browser-extension 仓库](https://github.com/verbeux-ai/verboo-code-browser-extension)维护；本仓库保留桌面主机与会话提供方。

## Verboo Server 浏览器

客户服务器的基础系统在独立容器中运行浏览器，与引擎以及执行命令的环境分开。每个对话有自己的页面，登录状态在对话之间保留，直到用户清除某个网站。用户在浏览器标签页中观看同一页面并可接管；期间由基础系统而非引擎阻止 AI。已保存的登录信息由基础系统输入，它只告诉引擎页面是否接受。

## MCP 初始化

MCP 提供方为其加载后创建的每个活动 Agent 初始化一个客户端。现有的串行 `agent/created` 事件等待连接和发现结束后，创建或恢复才完成，排队输入才开始运行。客户端跨轮次归 Session 所有。启动失败或取消会拒绝创建或恢复，并触发客户端清理。

如果附加连接已被占用，本次激活不使用浏览器，但继续运行，后续轮次不会重试。连接释放后，新创建或恢复的激活可以获取它。加载或重新加载提供方不会接管已经活动的 Session；[共享运行时](../../packages/experimental/browser-use-runtime/README.zh.md)拥有这些初始化规则。

## 工具与记录结果

提供方工具使用常规 DSH 执行管线与 Session 日志。提供方拥有自己的工具 schema、结果渲染、图像支持、配置和上游限制；共享服务不添加模型可见内容。Stagehand 的 AI 辅助操作使用其显式配置的原生模型，DSH 保留任务循环。DSH 模型路由、凭据复用、底层推理请求/响应捕获，以及与 Session 用量计量的集成均属暂缓工作；返回的 SDK 数据和元数据仍作为普通工具结果记录。

浏览器 MCP 连接还提供[资源和服务器指令](mcp.zh.md)。发往浏览器服务器的资源调用使用其 Session 队列，并拒绝其他 Session 的请求；服务器指令只会组装到所属 Session 的提示词中。

[决策记录](../../.agents/notes/implemented/architecture/2026-09-12-browser-use-provider-registration.zh.md)解释只注册名称的服务与按 Session 管理的所有权。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [Agent](core.zh.md) · [Scoped](scope.zh.md)

Source: [`packages/browser-use/browser-use-verboo-server/src/types.ts`](../../packages/browser-use/browser-use-verboo-server/src/types.ts)
<!-- END GENERATED cordis-surface -->
