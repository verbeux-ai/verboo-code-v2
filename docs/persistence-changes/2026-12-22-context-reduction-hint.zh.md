---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-22-context-reduction-hint

[English](2026-12-22-context-reduction-hint.md) | 中文

## 概述

在请求失败记录中增加可选的上下文缩减提示。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-context-reduction-hint
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "f12c458c87fde8de4ec3877fc82dc2c1426859e222ffbf1b25a684a1a6983e95"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "32bc538f1786bb04f05a858098bcc4eb139714efad604b63c52fa1ea69a948bf"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-09-14-image-offload"
    after: "9c664f91c23b383a8cce52f68632aa3d1d656bb41ffeb6969ce03bda43836b2c"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-12-16-verboo-output-recovery-notice"
    after: "63e1e937c38b19c34b2765c1d7daea599424b1d148b4c300fab9bcf7b1d6900f"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

缺少提示的日志保留原有的失败代码和行为。现有的格式 4 读取器会保留该扩展字段，并继续显示已记录的失败。实时压缩仅在处理请求时使用该提示。恢复失败的轮次不会重新发送其请求。

<a id="verification"></a>
## 验证

当前格式目录对带有和不带提示的终止失败记录执行往返校验。压缩循环测试验证试用请求因大小被拒后可在同一轮中恢复。

<a id="dev-note"></a>
## 开发备注

无。
