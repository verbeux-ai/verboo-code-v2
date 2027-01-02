---
description: "为 Verboo Server 的引擎提供其基础系统的浏览器、保险库、网址和借用工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-browser-use-verboo-server

[English](README.md) | 中文

## 概述

将客户 Verboo Server 上的引擎连接到该服务器的基础系统。对话获得一个用户可以观看并接管的浏览器、无需看到密钥即可使用的登录信息和 API 密钥，以及用户计算机上的 MCP 服务器和技能。其他系统调用自动化的网址时，自动化随即启动；基础系统也会得知哪些对话已结束或正在等待用户。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

[云端 bundle](../../bundle/verboo-cloud/README.zh.md)会挂载此插件。它需要同一引擎的 `@deepseek-ai/dsh-browser-use` 以及文件、沙箱和工作目录服务。没有网关、日程、MCP 管理器或技能注册表时，依赖它们的部分保持关闭。

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `origin` | 必填 | 基础系统的 HTTP 源。只接受 `127.0.0.1` 上的源，其他源会在加载时失败。 |

其他包从 `@deepseek-ai/dsh-browser-use-verboo-server/types` 读取两个类型：`ServerRequest` 表示对话需要用户做的事，`verboo-server/request` 事件将其带到窗口。首个作答的窗口即结束该请求。

-----

<a id="understand-the-implementation"></a>
## 了解实现

浏览器、保险库、网址以及借用 MCP 服务器的连接都归基础系统所有。此引擎属于客户，在基础系统看来不受信任：它只收到引用，从不收到密钥；对话可以使用什么，一律由基础系统决定。

- **浏览器。** 插件提供 `desktopSidebarBrowser`，因此[扩展包](../browser-use-verboo-extension/README.zh.md)的侧边栏工具以原有模式操作服务器上的页面。每个对话有自己的页面。
- **向用户提出的请求。** 请求同时发送到对话的每个窗口和基础系统，首个答复会结束两者。没有窗口能够显示时，每五秒重新提供一次。subagent不能提问，而是把需要的内容返回给启动它的对话。
- **文本中的密钥。** 基础系统将其保险库中的值替换为 `••••••••`。对于用户写下的内容和网络请求的正文，它在转发时替换，因此会话日志从不包含这些值。此插件将每个工具结果、计划打印或投递的每段文本发送给它，并在模型步骤之前再次发送每条消息。无法检查的结果会被扣留并报错，因为它会留在日志中。
- **网址。** 基础系统保留每个请求，直到此插件说明其自动化已收到，或不存在对应的自动化。自动化运行期间到达的请求随后一并投递。投递至少一次。
- **借用的 MCP 服务器和技能。** 插件跟随基础系统，把各计算机借出的内容注册到 MCP 管理器和技能注册表。计算机收回时，插件会移除对应内容。
- **通知。** 插件为用户的每个对话报告 `finished`、`failed`、`waiting` 或 `working`，不含对话中的任何文本。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [云端 bundle](../../bundle/verboo-cloud/README.zh.md)——挂载此插件的组合。
- [日程](../../schedule/schedule/README.zh.md)——通过网址启动的自动化。
- [产品 Host](../../api/verboo-product/README.zh.md)——计算机一侧：实时画面、保险库页面以及借出的内容。

-----

<a id="model-experience"></a>
## 模型体验

### 服务器的浏览器

#### 模型看到什么

侧边栏浏览器工具，以及 `sidebar_browser_ask_user`、`sidebar_browser_sign_in`、`sidebar_browser_answer_dialog`、`sidebar_browser_save_download` 和 `sidebar_browser_send_files`。一段提示词说明用户可以观看和接管、`localhost` 可访问项目中的程序，以及何时询问用户。观察结果在 `savedLogins` 中列出适合该页面的登录信息，每项带一个引用。页面内容是不受信任的数据。

#### Token 影响

工具模式和提示词段落包含在服务器对话的每个请求中。观察结果和截图是普通的工具结果。

#### KV Cache 影响

定义在一个发布版本内固定，因此前缀保持稳定。

### 保险库

#### 模型看到什么

`vault_ask_user`、`vault_list_keys` 和 `vault_write_key`，以及一段提示词，要求使用引用，且绝不在对话中索要密钥。对于 API 密钥，模型收到的是服务器上的一个地址，由服务器为每个请求添加密钥。消息和结果中的密钥显示为 `••••••••`。

#### Token 影响

三个工具模式和一段提示词。隐藏一个值可能改变包含它的文本的长度。

#### KV Cache 影响

每条消息只在进入日志之前检查一次，因此保险库之后的变化不会改写先前的文本。

### 计算机的 MCP 服务器和技能

#### 模型看到什么

与借出它们的计算机上相同的工具和技能，名称也相同。项目技能只出现在其项目中。

#### Token 影响

每个借用的 MCP 服务器增加其工具的模式，每个技能增加其名称和描述。

#### KV Cache 影响

计算机上的变化会改变服务器对话的工具或技能列表，前缀也随之改变。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- subagent有自己的页面，无人可以观看。
- 模型只观察页面的主框架。位于其他网站框架内的登录不会被填写。
- 工具运行期间流式输出的内容不会检查密钥，只检查会话保留的结果。
- 用户允许程序使用的密钥，以及以命令方式运行的 MCP 服务器的变量，都位于客户环境中，模型的命令可以读取。工具结果仍会隐藏这些值。
- 计划中保存的提示词保留用户写下的文本，只有投递的消息会隐藏密钥。来自计算机的会话历史保持原样。
- 如果页面以文本形式显示密钥，基础系统会拒绝对该页面截图。它无法识别图像内或其他网站框架内的密钥。
- 少于六个字符的密钥不会隐藏，因为它们也会匹配普通文本。

<a id="dev-note"></a>
### 开发备注

无。
