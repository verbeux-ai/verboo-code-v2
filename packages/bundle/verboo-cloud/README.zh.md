---
description: "在客户自己的服务器上运行 Verboo Code 引擎，所有工具都在客户环境内执行。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-verboo-cloud

[English](README.md) | 中文

<a id="summary"></a>
## 概述

在客户自己的服务器上运行 Verboo Code 引擎，所有工具都在客户环境内执行。客户的电脑关闭后对话仍会继续运行，任何设备都能接着使用。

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

服务器上的监管进程在基础、Web 与 `verboo-app` 之后启动此 bundle。它不是桌面应用的配置。监管进程应以普通用户身份运行它，自己拥有配置与 `DSH_HOME`，并只让此进程写入它存放在那里的数据。它还提供：

| 变量 | 含义 |
|---|---|
| `VERBOO_ROUTER_BASE_URL` | 模型、已连接服务与 ChatGPT 账号的回环代理。它会加入此引擎从不持有的凭据。 |
| `VERBOO_PROJECTS` | 项目文件夹，在此处与客户环境中挂载到同一路径。 |
| `VERBOO_SCRATCH` | 双方共用的临时文件夹，在两侧路径相同。此进程必须能够删除客户环境在其中创建的内容。 |
| `VERBOO_HELPER`, `VERBOO_HELPER_HASH` | 远程辅助程序及其 SHA-256，在客户环境中可读。 |
| `VERBOO_PTC_BOOTSTRAP`, `VERBOO_PTC_BOOTSTRAP_HASH` | 程序化工具调用的引导文件及其 SHA-256。 |

SSH 主机 `vps` 必须能在无提示的情况下连接到客户环境。

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节</summary>

[补丁](cordis.patch.yml)用 SSH 提供方替换本地的文件、进程与沙箱提供方，因此命令与编辑都发生在客户环境中。引擎本身被视为由客户控制，不持有任何账号。

- 客户端只能调用为 `typert-gateway` 列出的端点，也就是桌面应用所用的端点。一项[测试](../../api/verboo-product/tests/cloud-endpoints.spec.ts)使两份列表保持一致。
- 此处没有任何东西能更改组合：设置、配置编辑器、插件管理、重新加载，以及所有在引擎内运行代码或程序的扩展都已关闭。配置目录可以是只读的。
- `verboo-account` 以机器模式运行：一个永久会话，其令牌只是占位符。
- 所有账号地址都指向模型代理，而该代理只响应模型请求。产品与分析请求到此为止。
- `openai-account` 向该代理询问它为哪个 ChatGPT 账号签署请求，且不提供登录或退出登录的途径。项目在服务器上工作期间，电脑把访问令牌借给服务器，引擎从不读取它。
- [Claude 路由](../../llm/llm-anthropic-console/README.zh.md)已关闭，因为它的登录属于用户的电脑，而它的程序会在客户环境中运行。使用 Claude 的对话在此处会要求选择其他模型，回到电脑后可以再次使用 Claude。
- 需要客户电脑的集成已禁用。[服务器浏览器插件](../../browser-use/browser-use-verboo-server/README.zh.md)取代电脑的浏览器，并加入服务器的保险库、自动化的网址，以及电脑借出的 MCP 服务器与技能。
- 桌面端 Host 是唯一的客户端。它转发已交出对话的调用，并[移动对话日志](../../api/session-controller/src/transfer.ts)与[项目文件](../../api/verboo-product/README.zh.md)。
- `VERBOO_SCRATCH` 存放工具会读回的输出，以及 git 在客户环境中生成的快照。`TMPDIR` 必须是该环境无法访问的位置：此进程会从中加载原生模块。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [产品 bundle](../verboo-app/README.zh.md) — 此层之下的一层。
- [SSH 连接](../../ssh/ssh/README.zh.md) — 辅助程序的传输与重连。

<a id="model-experience"></a>
## 模型体验

### 服务器组合

#### 模型看到什么

与产品 bundle 相同的预设和工具，但不包含客户电脑上的应用。浏览器是服务器的浏览器，并有[自己的工具](../../browser-use/browser-use-verboo-server/README.zh.md#model-experience)。Agent 可以使用账号已连接的服务，对话也可以继续使用电脑上的 ChatGPT 模型；连接账号或服务、套餐和服务器仍在应用中管理。`/projects` 等路径与所有命令都属于客户环境。

#### Token 影响

被禁用的扩展会移除其工具与提示词文本。服务器浏览器插件会加入自己的工具与提示词文本。

#### KV Cache 影响

每个发布版本的组合是固定的。电脑更改借出的 MCP 服务器或技能时，前缀会随之变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 对话移动时，其终端会结束。仍有命令、后台任务或轮次在运行时，应用会先询问。
- 移动之前各轮的文件改动，只在产生改动的一侧保留摘要。
- 电脑上的设置与界面插件在此不起作用，任何人都无法更改服务器上的这些内容。项目在此工作期间，电脑的 MCP 服务器与技能可以使用，但需要电脑上的程序、路径或地址的除外。
- 若日程指定的 agent preset 只在电脑上提供，则无法在此创建对话。
- 没有电脑时，ChatGPT 模型还可以使用数天，直到借出的访问令牌到期。只要应用打开，电脑就会借出新的令牌。
- 技能大于 16 MB、超过 2000 个文件，或会使总量超过 48 MB 时，留在电脑上。`.env` 等存放密钥的文件绝不会随技能离开电脑。
- 与客户环境的连接断开会结束引擎。监管进程会重新启动它，对话从存储中恢复。

<a id="dev-note"></a>
### 开发备注

无。
