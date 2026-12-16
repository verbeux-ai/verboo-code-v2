---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-16-verboo-output-recovery-notice

[English](2026-12-16-verboo-output-recovery-notice.md) | 中文

## 概述

桌面端达到回复上限后，在接管实时续写时记录一条通知及其来源轮次。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-verboo-output-recovery-notice
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "67e009953b1287745bfc01270b7cc3bc881ee6fd5fd41640a237070e8dfd76cd"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "88b9b00dabed7890c15dca800a491538657d3dc479bc173d99904453c4d80f93"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "0f7aa3bf55fea5e05680308129f3a16d4b4eb8d459319508c60f306e73f2ff42"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-12-09-unsent-account-input"
    after: "30ecd082e9259a0eb794f7f1cda5d4e6cbc69e7e275b124b3b5da21c6f8f750c"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-27-subagent-settlement-attribution"
    after: "6f13da267c5e9efa8df2678e05833be97376e5e7c9dafd17bd79d9d66e687bd3"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧日志没有这项可选归因，仍可读取。旧版读取器保留通知，并将其内容视为历史上下文。待处理的续写及其指令不会写入收件箱，也不会在重启后恢复。适配器仅在获得实时授权后构造续写请求。

<a id="verification"></a>
## 验证

Agent Loop 和 Verboo Account 的专项套件通过了 230 个用例。恢复测试检查了保存的会话，确认工具回执和通知均已记录，且不存在可重放的续写请求或提示。测试还覆盖取消、新用户输入和失效的接管。

<a id="dev-note"></a>
## 开发备注

无。
