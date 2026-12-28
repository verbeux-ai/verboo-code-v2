---
description: "[OI] ChatGPT 账户登录、加密授权存储，以及登录时已携带的订阅方案信息。"
kind: "package-reference"
---

# [DSH] [OI] 账户

[English](README.md) | 中文

## 概述

负责一次 [OI] ChatGPT 订阅登录：带 PKCE 的浏览器授权码流程、密钥保存在操作系统凭据库中的加密授权、其后的刷新轮换，以及 ID 令牌已声明的方案信息。

## 目录

- [为何存在此包](#why-this-package-exists)
- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="why-this-package-exists"></a>

## 为何存在此包

已付费订阅 ChatGPT 的读者应当能使用这些模型，而无需按令牌再付一次。订阅没有公开 API，因此登录复刻 Codex 客户端所执行的流程：带 PKCE 的授权码、可轮换的刷新授权，以及声明方案与其付费窗口终点的 ID 令牌。将该流程收敛在一个包内，意味着产品其余部分只依赖一个令牌和少量方案信息，而不是获取它们的方式。

<a id="use-this-package"></a>

## 使用此包

```yaml
- id: openai-account
  name: '@deepseek-ai/dsh-openai-account'
- id: openai-account-login
  name: '@deepseek-ai/dsh-openai-account/remote'
```

`ctx.openaiAccount` 是服务；`openaiAccountLogin` Remote 界面是登录对话框所访问的对象。二者在存储会话之前均处于休眠状态，因此未登录的构建行为与从前完全一致。

如果 Host 旁有代为签署请求的代理，则把 `machineAccountUrl` 设为该代理描述其账号的地址，并且不挂载 Remote 界面。代理持有账号时，该 Host 的服务报告已登录；它给出的令牌只标明账号，不授予任何权限。`allowLoopbackHttp` 允许使用本机上的明文地址。

<a id="understand-the-implementation"></a>

## 理解实现

`begin()` 构建授权 URL 并返回回调所需的 PKCE verifier。`complete(code)` 交换授权码并在返回前持久化授权。`accessToken()` 根据访问令牌自身的过期时间续期，并接受可选的取消信号。同一 Host 的并发调用共享一次续期。使用同一账户目录的 Host 通过授权文件锁串行执行令牌交换和退出登录。即使调用方在续期中取消请求，Host 仍会保存新授权，再返回令牌。

`lend()` 把当前访问令牌连同账号与到期时间交给用户的另一台机器，不包含刷新授权。它从不续期；只有在无人登录时返回 `null`，无法判断时返回 `undefined`。`renewEarly()` 为寿命已过半的访问令牌续期，使借出的副本在本 Host 关闭期间仍然有效。`openai-account/stored` 事件表示登录或续期存储了新的访问令牌；`openai-account/signed-out` 表示已不再有访问令牌。

提供方明确拒绝刷新授权时，Host 清除会话。结果未知的失败保留现有授权。Host 无法提供令牌时，`accessToken()` 返回 `undefined`。状态表示是否存有授权。授权以 AES-256-GCM 封存，密钥保存在操作系统凭据库，授权与令牌端点绑定，并以仅属主可访问的权限原子替换。错误使用固定代码，省略提供方响应体。

方案信息取自 ID 令牌载荷：`chatgpt_plan_type`、`chatgpt_account_id` 与 `chatgpt_subscription_active_until`。本构建无法解码的载荷报告无信息，而不是让本已成功的登录失败，因为方案是展示数据，而令牌才是路由所需的。

<a id="dev-note"></a>

### 开发备注

授权保险库与 Verboo 账户一致：认证加密、密钥存于凭据库、issuer 绑定，磁盘上无明文。


<a id="model-experience"></a>

## 模型体验

无。本包不产生模型可见文本，只存储凭据并向展示界面提供方案信息。

#### KV Cache effect

无。本包不为任何请求添加前缀，也不更改消息内容，因此不影响路由发送的可缓存前缀。


<a id="known-limitations-and-deferred-work"></a>

## 已知限制与后续工作

- 端点与客户端标识复刻 Codex 客户端，而非公开 API。提供方变更会在无通知下破坏登录，这正是该流程单独成包的原因。
- 回调不在本地提供：对话框要求粘贴提供方页面留在地址栏中的代码。监听器需要本构建未开放的端口。
- 每个安装一个会话。多账户需要按身份区分的记录，当前没有消费者要求。
