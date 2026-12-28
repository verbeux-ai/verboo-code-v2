---
description: "Claude 提供方路由：按 token 向用户的 Claude Console 组织计费的 Claude 模型，通过浏览器登录，由 Anthropic 的 ant 程序执行并保存登录。"
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-anthropic-console

[English](README.md) | 中文

## 概述

在 `ctx.llm` 上注册名为 Claude 的 `anthropic` 路由，使用用户的 Claude Console 账号进行认证。用户在浏览器中批准登录，无需处理任何密钥。Anthropic 的命令行程序 `ant` 负责执行、存储、续期和吊销登录。本插件基于 [pi-ai 适配器](../llm-pi-ai/README.zh.md) 组合，由后者提供 Messages API 协议、对话记录投影和模型描述。本包负责从 Anthropic 读取的模型列表，以及对 `ant` 的使用。没有登录时，路由不列出模型，也不发送请求。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```yaml
- id: llm-anthropic-console
  name: '@deepseek-ai/dsh-llm-anthropic-console'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `baseURL` | `https://api.anthropic.com` | 不含 `/v1` 的 API 源地址；必须为 HTTPS，且不含凭据、查询或片段 |
| `allowLoopbackHttp` | `false` | 接受明文回环源地址，仅用于本地测试夹具 |
| `executable` | `ant` | Anthropic 的程序：先在 `PATH` 中、再在其安装程序使用的目录中查找的名称，或绝对路径 |
| `commandTimeoutMs` | `30000` | 一次无需人工操作的 `ant` 命令的期限，也是登录给出页面的期限 |
| `signInTimeoutMs` | `300000` | 在浏览器中批准登录的时间 |
| `modelListTimeoutMs` | `10000` | 一次模型列表读取的期限，也用它验证新的登录 |
| `modelListRefreshIntervalMs` | `3600000` | 应用打开期间两次读取模型列表的间隔；至少一分钟 |
| `generationsPerLine` | `2` | 每个 Claude 模型系列提供的最新代数 |

登录绝不是配置项。客户端通过 `llmAnthropicConsole` 的三个 Remote 方法连接；任何方法都不返回令牌或其任何部分。

| 方法 | 结果 |
|---|---|
| `status()` | `{ connected, installed, installCommand? }`：是否存有登录（而非 Anthropic 是否仍接受它），以及是否找到 `ant` |
| `signIn(signal)` | 一个流：先是 `{ phase: 'approve', url }`，其中包含由客户端打开的页面，然后是 `{ phase: 'connected' }` 或 `{ phase: 'failed', reason }`。结束该流会结束此次尝试 |
| `signOut()` | 无返回值；可以连接 Anthropic 时，`ant` 会在那里吊销登录，并将其从此电脑删除 |

| `reason` | 原因 |
|---|---|
| `not-installed` | 未找到 `ant` |
| `not-completed` | 浏览器步骤被拒绝、放弃或超时；先前的登录保留 |
| `rejected` | Anthropic 对新登录返回 401 或 403，该登录随即删除 |
| `no-models` | 所选工作区未列出本路由可以调用的模型，该登录随即删除 |

### 模型列表

本路由提供 `GET /v1/models` 为登录时所选工作区列出的模型，按从新到旧排列，并使用 Anthropic 的名称。列表在登录后、启动后选择器首次请求时以及按配置的间隔读取，因此 Anthropic 发布或停用的模型无需更新应用即可出现或消失。读取免费，且不执行推理。

只提供生命周期为 active 的模型，并且每个模型系列只提供最新的几代。默认保留两代，因为 Claude Opus 5.6 和 Claude Fable 5.2 要求保留数据 30 天：不满足该要求的组织会被它们拒绝，并可继续使用上一代。不属于任何系列的模型始终提供。尚未为登录读取到列表时，本路由提供已安装的目录；读取失败后继续使用先前的列表。离开列表的已安装模型仍可调用，因此使用它的对话可以继续。

<a id="console-sign-in"></a>
### Console 登录，而非 Claude 套餐

用户登录 [Claude Console](https://platform.claude.com) 并选择一个组织，Anthropic 按 token 向该组织收费。不使用 Claude Free、Pro、Max、Team 或 Enterprise 套餐：Anthropic [不允许](https://code.claude.com/docs/en/legal-and-compliance)其他应用提供 Claude.ai 登录，或使用套餐的凭据转发请求。

用户按照 [Anthropic 的说明](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)安装 `ant`。本包从不安装它：`status()` 返回适用于 macOS 和 Linux 的单行安装命令，Windows 没有这样的命令。

`ant` 将登录保存为只有该用户账户可以读取的文件，位于应用主目录的 `anthropic-console` 中，而不在操作系统凭据库中。用户为终端创建的登录位于另一个目录，既不会被使用，也不会被更改；环境中的任何 `ANTHROPIC_*` 变量都不会到达 `ant` 或请求。

<a id="understand-the-implementation"></a>
## 理解实现

`signIn` 启动 `ant auth login`，但不让它打开浏览器，因为在会停止整个进程组的系统上，由 `ant` 启动的浏览器会随它一起结束。页面改由客户端打开，浏览器随后返回 `ant` 正在等待的回环地址。当模型列表包含可提供的模型，或无法读取列表时，登录视为已连接。每次请求前，`ant auth print-credentials` 提供访问令牌，并在令牌即将过期时续期；并发请求共享一次读取。当 Anthropic 拒绝令牌时，请求会结束并说明在哪里重新登录。

Console 令牌以 `sk-ant-oat` 开头，与 Claude 套餐令牌的前缀相同。pi-ai 在 API 密钥中遇到该前缀时会把自己标识为 Claude Code，因此本路由从不将令牌作为密钥传递：它只以 `Authorization` 头的形式到达请求。[版本行](src/ant.ts)用于区分 Anthropic 的 `ant` 与 Apache Ant。

已安装目录的条目提供其所指模型的请求字段，列表则提供名称、限额和图像支持。列表中没有对应条目的模型，从[列表中最新的相关模型](src/models.ts)取得请求字段：优先同一系列，其次任意系列。它的推理强度以及能否关闭思考始终来自列表。它的价格标为零，因为列表不含价格。当思考内容对应的历史发生变化时，pi-ai 会要求 API 丢弃该思考内容，而不是拒绝请求，因此压缩和图像卸载在强制执行该检查的模型上仍可工作。请求默认使用 `medium` 推理强度。

<a id="further-exploration"></a>
## 延伸阅读

[LLM 流式传输](../../../docs/subsystems/llm-streaming.zh.md) · [pi-ai 适配器](../llm-pi-ai/README.zh.md) · [ChatGPT 路由](../llm-openai-account/README.zh.md)

<a id="model-experience"></a>
## 模型体验

无。本路由不添加任何模型可见文本，每个请求都由共享的 pi-ai 传输序列化。

#### KV Cache 影响

本包不改变请求前缀：插件不添加提示词段落、工具或消息。在 Claude 模型之间切换会开始新的前缀，因为 Anthropic 按模型区分缓存。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 列表没有说明组织的数据保留设置是否允许某个模型，因此会因该原因被 Anthropic 拒绝的模型仍会提供。
- 如果新模型需要其相关模型不使用的请求字段，请求会以 Anthropic 的说明失败，直到已安装的目录描述该模型。
- 安全拒绝会以提供方的说明结束请求。未启用服务器端回退到其他模型，因为那会使用用户没有选择的模型和价格作答。
- Console 登录不报告套餐或用量窗口，因此本路由不提供用量读数。
- 重新登录会保留已存登录的组织，因为 `ant` 将其绑定到配置文件。要改由其他组织付费，请先断开连接。
- `ant` 需要单独下载，它的更新及其命令的变化都不受本包控制。
- 在已登录时删除 `ant`，会将登录文件留在应用主目录中；断开连接需要 `ant` 来吊销并删除它。
- 当 Apache Ant 在 `PATH` 中排在前面时，接下来只查找安装目录；位于其他位置的 `ant` 需要设置 `executable`。
- Anthropic [将](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/authentication) `ant` 登录用于用户自己电脑上的本地开发和脚本，且没有说明其他应用是否可以启动它。
- Claude 仅在用户的电脑上可用。[服务器组合](../../bundle/verboo-cloud/README.zh.md)会关闭此路由。

<a id="dev-note"></a>
### 开发备注

单元测试使用[子进程替身](tests/fake-ant.ts)和 fetch 替身驱动生产路由，因此无需 `ant` 即可在所有平台上运行。[浏览器场景](../../../apps/web/tests/verboo-providers.e2e.ts)会安装[代替 `ant` 的脚本](../../../apps/web/tests/fixtures/claude-provider/ant.mjs)，拒绝并批准登录，在两轮对话中使用工具，然后针对回环 API 断开连接。没有自动化测试调用 Anthropic 或运行真正的 `ant`。
