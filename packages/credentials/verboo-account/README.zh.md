---
description: "通过 OAuth PKCE 登录 Verboo，并使用该账号获准访问的模型。刷新凭据以加密形式存储在 Host 中，加密密钥保留在操作系统凭据库。"
kind: "package-reference"
---

# @deepseek-ai/dsh-verboo-account

[English](README.md) | 中文

<a id="summary"></a>
## 概述

通过 OAuth PKCE 登录 Verboo，并使用该账号获准访问的模型。刷新凭据以加密形式存储在 Host 中，加密密钥保留在操作系统凭据库。

<a id="table-of-contents"></a>
## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

`verboo` 配置提供公开 API 地址、路由地址与 OAuth 客户端 ID。[Config](src/config.ts) 定义部署设置。生产客户端使用 `https://code.verboo.ai`、其 `/router/v1` 网关与已注册的公开客户端 `verboo-code-cli`。本地 HTTP 必须显式启用开发设置。每次推理请求都会发送生成的 `X-Request-Id`，并记录该 id 与路由；格式错误的工具调用诊断只记录故障类别和可用的提供方响应 id。账户路由会在分派工具前拒绝格式错误的调用，并默认对格式错误的模型响应重试一次；`malformedResponseRetries: 0` 会禁用这次额外请求。

推理请求收到 HTTP 401 时，账户路由会针对该请求使用的精确 token 强制刷新一次；只有登录身份未变时才会重放一次请求。再次收到 401 后会直接返回错误，不再刷新。HTTP 403 会报告为访问被拒绝，不会刷新或删除登录凭据。刷新超时或网络失败会保留已存储的授权记录，并停止模型请求，不会自动重放；这些失败会报告为 `ACCOUNT_REFRESH_FAILED`，而不是暴露原始账户错误。如果服务器拒绝刷新授权记录本身，则视为登录已被撤销：已存储的授权记录会被删除，路由会报告 `ACCOUNT_SIGN_IN_REQUIRED`，以便客户端让用户重新登录。

模型发现默认将经过验证的目录按当前登录缓存十分钟。显示名称由路由器提供。旧版目录响应中的已知路由使用内置的 Models.dev 名称。模型发现收到 HTTP 401 后，会用刷新后的令牌重试一次。取消某个对话轮次只会停止该轮次等待模型发现。遇到网络或网关的临时故障时，同一登录可在最多一个额外的目录周期内继续使用上次成功获取的目录。每次推理请求都由网关授权。访问被拒绝、更换登录或成功返回空目录时，会丢弃旧目录。

账户路由遵循 HTTP 429 和 5xx 上的 `x-should-retry: false`。结构化的 HTTP 503 `free_tokens_accounting_pending` 表示请求在推理前被拒绝，因此同一轮默认可重试两次。`trialAccountingFirstRetryMs` 和 `trialAccountingFinalRetryMs` 分别设置首次和第二次等待时长，默认为 2,000 ms 和 5,000 ms。桌面对话将 `trialAccountingResumeWindowMs` 设为 60,000 ms，可按限定的延迟串行重试最多七次。每次重试都以再次确认推理前拒绝为前提，且服务端要求的延迟须在等待窗口内。取消轮次或切换账号会停止恢复。对话首次进入等待会发出 `verboo-account/trial-retry-started` 事件，让 Host 记录最终结果。收到结构化的免费令牌余额不足或耗尽拒绝后，受影响的路由会在本次登录期间暂停。确认付费权限后会解除暂停。

桌面端启用 `trialConflictGuidance`，区分结构化 HTTP 409 中的图片不可用、模型或内容不符合试用规则，以及试用授权冲突。图片不可用、模型或内容限制以及授权冲突都会使当前登录的模型目录过期，并通知模型选择器刷新。目录为支持试用图片的路由提供每次请求的图片数量和最长边限制。适配器缩放请求副本，并在发送前将超额的最早图片替换为附件引用。拒绝时会保留原消息。桌面端的试用用量重试窗口结束后，模型选择器会刷新，若同一模型可通过有效的非试用套餐访问，则提供选择指引。恢复过程沿用原有路由和轮次。桌面端同时启用 `hideTrialForSubscribers`，在目录确认账号拥有有效套餐权限时隐藏仅供试用的路由。恢复的对话仍选用此类路由时，草稿保持可编辑，用户可以选择有效套餐中的模型。

在桌面端仅限试用的路线上，账户传输层仅将宿主提供的可选回合诊断 ID 随常规请求发送给 Verboo Router。每次发送仍使用独立的请求 ID。

`verboo-credits` 提供方使用同一账户的按量计费余额。余额不为零时，它列出 `/api/me/token-wallet/token-models` 中的模型及其标价；账户没有余额或服务器不支持钱包时，列表为空。这些模型与方案内的模型相互独立：对话过程中，两条路由不会互相替换。网关只接受使用预付费 API 密钥的请求，因此首条付费消息会创建名为 “Verboo Code app” 的密钥。列出模型或读取余额不会创建密钥。密钥与登录凭据采用相同的加密方式，在 `creditsKeyLifetimeMs` 后过期（默认 30 天，最长一年），并在有效期的最后十分之一内更换。网关以 HTTP 401 拒绝密钥时，会更换一次密钥并重新发送消息。退出登录时，先在服务器上删除密钥，再撤销登录。服务器终止登录时，应用会丢弃密钥的机密内容，此安装的下一次登录会移除该密钥。

付费消息被拒绝时会保留原文，并报告 `VERBOO_CREDITS_BALANCE`、`VERBOO_CREDITS_TERMS`、`VERBOO_CREDITS_KEY_LIMIT`、`VERBOO_CREDITS_KEY_REJECTED` 或 `VERBOO_CREDITS_UNAVAILABLE`。读取余额的使用方会发出 `verboo-account/credits-availability`，使选择器在余额变为可用或不可用时重新加载。

<a id="understand-the-implementation"></a>
## 了解实现

当确认输出截断且账号获准时，桌面版可以启用 outputRecovery 自动继续。第一次直接使用当前历史续答。如果续答产生了新文本后再次达到上限，桌面版会带着原始任务、有限上下文和可见回答的末尾进行一次紧凑的收尾。额外输入和输出计入用量，并可能影响缓存复用。outputRecoveryTokens 每次请求最多为 8,192，并遵守模型和调用方的上限。启用 outputRecoveryRead 时，一次新的读取和最终回答各使用至多一半额度。如果之前只有已确认的读取操作且目标路径已经完整确定，可对同一路径重新生成一次未完成的文件写入或编辑操作，仍须经过现有工具权限检查。最终回答必须等待这次操作的结果。无法确认目标时，只能生成补丁建议。同步文件工具（read、edit 和 write）、Bash 或 PowerShell 执行后，桌面版要求每次调用都有成功结果，并在发送纯文本续答前持久保存会话。对于 Shell 命令，当前执行器必须确认前台进程未被中断且退出状态为零。Shell 命令之后如果有工具调用被截断，便停止自动续答。紧凑请求保留系统指令、原始任务、已确认结果的有限摘录以及回答末尾。遇到委派、外部工具、失败或缺失的结果、归属不明、新用户输入或恢复的队列项时，停止这种自动恢复。工具执行后的续答必须产生可见文本才算收到回答。

<details>
<summary>实现细节</summary>

账号凭据在持久化前加密，绝不通过 Remote 返回。公开的凭据修订号标识一次登录，在令牌刷新期间保持不变，从而保留已验证的用户资料与 Client 状态。替换登录或凭据遭拒会使该身份失效；迟到的用户资料响应不会跨登录使用。刷新与退出操作捕获所属安装会话。模型发现保留服务器的完整模型 ID，并委托已有 pi-ai 适配器执行推理。新的原生登录观察使用 Revenue Journey v1；排队的观察在收到精确持久化回执前保留原始版本与字节。

在客户服务器上，`machine: true` 用该服务器的访问权限代替登录。引擎把请求发送到环回代理，由代理添加凭据，因此本包既不存储也看不到凭据。账号始终处于已登录状态，拒绝登录和退出操作，模型来自同一目录。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [架构](../../../docs/architecture.zh.md) — 共享的 Cordis 引擎。
- [桌面运行](../../../apps/desktop/tauri/README.zh.md) — 开发与构建。

<a id="model-experience"></a>
## 模型体验

### 产品集成

#### 模型看到什么

所选 `deepseek-account` 模型通过 pi-ai 接收现有对话和工具请求。身份认证不增加提示词段落。`verboo-credits` 模型接收相同的请求。付费桌面版在确认工具操作后续答时，将原始任务与已确认的结果摘录放入一条用户消息。

#### Token 影响

身份认证和本地响应校验不增加输入 token。通过 agent loop 重试格式错误的响应会再次发送模型请求，可能消耗额外的输入和输出 token；直接调用 LLM 流仍只尝试一次。模型选择决定提供方的分词器与上下文限制。 续答再次计入输入用量，各步骤合计最多增加 8,192 个输出 token。

#### KV Cache 影响

稳定的工具与提示词前缀保持不变；用户提交和工具结果追加到现有会话。 使用更短的续答请求并减少工具定义可能改变前缀复用率。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 操作系统凭据库必须可用。撤销失败会被报告，但不会恢复本地凭据；服务器会话在撤销成功前仍未确认。
- 账户服务器的付费模型列表未提供 `vision`、`reasoning` 和 `maxOutputTokens` 时，`verboo-credits` 模型仅支持文本输入、默认推理强度和备用输出上限。
- 退出登录时未能删除的余额密钥会保留在服务器上，直到此安装的下一次登录或密钥过期。

<a id="dev-note"></a>
### 开发备注

无。
