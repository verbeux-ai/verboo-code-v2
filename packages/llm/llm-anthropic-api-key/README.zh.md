---
description: "Claude 提供方路由：使用用户自己的 Anthropic API 密钥计费的 Claude 模型，密钥通过验证后才存入操作系统凭据库。"
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-anthropic-api-key

[English](README.md) | 中文

## 概述

在 `ctx.llm` 上注册名为 Claude 的 `anthropic` 路由，使用用户在 Claude Console 创建的 API 密钥进行认证。本插件基于 [pi-ai 适配器](../llm-pi-ai/README.zh.md) 组合，由后者提供 Messages API 协议、对话记录投影和模型描述。本包负责从 Anthropic 读取的模型列表、密钥的验证与存储，并拒绝其他任何凭据。没有已存储的密钥时，路由不列出模型，也不发送请求。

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
- id: llm-anthropic-api-key
  name: '@deepseek-ai/dsh-llm-anthropic-api-key'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `baseURL` | `https://api.anthropic.com` | 不含 `/v1` 的 API 源地址；必须为 HTTPS，且不含凭据、查询或片段 |
| `allowLoopbackHttp` | `false` | 接受明文回环源地址，仅用于本地测试夹具 |
| `modelListTimeoutMs` | `10000` | 一次模型列表读取的期限，连接时也用它验证密钥 |
| `modelListRefreshIntervalMs` | `3600000` | 应用打开期间两次读取模型列表的间隔；至少一分钟 |
| `generationsPerLine` | `2` | 每个 Claude 模型系列提供的最新代数 |

密钥绝不是配置项。客户端通过 `llmAnthropicApiKey` 的三个 Remote 方法连接；任何方法都不返回密钥或其任何部分。

| 方法 | 结果 |
|---|---|
| `status()` | `{ connected }`：是否存有可用密钥，而非 Anthropic 是否仍接受它 |
| `connect(apiKey, signal)` | `{ connected: true }`，或 `{ connected: false, reason }` 且保留先前的密钥 |
| `disconnect()` | 无返回值；密钥从此电脑删除，在 Anthropic 吊销之前仍然有效 |

| `reason` | 原因 |
|---|---|
| `malformed` | 空白文本，或包含 HTTP 头无法携带的字符 |
| `subscription-token` | Claude 套餐令牌（`sk-ant-oat`），在发送任何请求前拒绝 |
| `rejected` | Anthropic 返回 401 或 403 |
| `unverified` | 无法连接 Anthropic、超时，或未返回模型列表 |
| `no-models` | 密钥所属工作区未列出本路由可以调用的模型 |
| `store-unavailable` | 凭据库被禁用，或无法保存密钥 |

### 模型列表

本路由提供 `GET /v1/models` 为密钥所属工作区列出的模型，按从新到旧排列，并使用 Anthropic 的名称。列表在连接密钥时、启动后选择器首次请求时以及按配置的间隔读取，因此 Anthropic 发布或停用的模型无需更新应用即可出现或消失。读取免费，且不执行推理。

只提供生命周期为 active 的模型，并且每个模型系列只提供最新的几代。默认保留两代，因为 Claude Opus 5.6 和 Claude Fable 5.2 要求保留数据 30 天：不满足该要求的组织会被它们拒绝，并可继续使用上一代。不属于任何系列的模型始终提供。尚未为密钥读取到列表时，本路由提供已安装的目录；读取失败后继续使用先前的列表。离开列表的已安装模型仍可调用，因此使用它的对话可以继续。

<a id="api-keys-only"></a>
### 仅限 API 密钥

Anthropic [不允许](https://code.claude.com/docs/en/legal-and-compliance)其他应用提供 Claude.ai 登录，或使用 Claude 套餐的凭据转发请求。因此本路由没有登录流程，在粘贴时以及每次请求前都拒绝套餐令牌，并且从不读取 `ANTHROPIC_API_KEY` 或其他环境凭据。Anthropic 按 token 向密钥所属账户收费。

<a id="understand-the-implementation"></a>
## 理解实现

`connect` 使用粘贴的密钥读取模型列表，仅当列表包含可提供的模型时才存储密钥。该记录是操作系统凭据库（macOS Keychain、Windows Credential Manager 或 Linux 上的 Secret Service）中的一个条目，其账户名是应用主目录的哈希。`DSH_DISABLE_OS_KEYRING=1` 使路由保持未连接状态。无法读取凭据库时，日志会报告该情况但不包含原因，并视为未连接。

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
- API 密钥不报告套餐或用量窗口，因此本路由不提供用量读数。

<a id="dev-note"></a>
### 开发备注

凭据库条目是构造函数参数，因此测试使用内存中的密钥和 fetch 替身驱动生产路由。[浏览器场景](../../../apps/web/tests/verboo-providers.e2e.ts)针对回环 API 连接密钥、在两轮对话中使用工具，然后断开连接。没有自动化测试调用 Anthropic。
