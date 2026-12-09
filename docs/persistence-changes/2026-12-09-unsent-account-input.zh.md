---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-09-unsent-account-input

[English](2026-12-09-unsent-account-input.md) | 中文

## 概述

记录可选的用户消息列表。这些消息已收到，但账户错误阻止了模型请求。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-09-unsent-account-input
baseline: false
changes:
  - root: "event:turn/end"
    previous: "2026-09-16-session-format-v4"
    after: "3b5b196b92004a5909ac9735637618e8099f8e74468c53258b7893010dd6555f"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

早期记录可以省略该字段，失败轮次的投影保持一致。早期读取端可以忽略该字段，轮次结果与模型历史保持一致。

<a id="verification"></a>
## 验证

代理循环回归测试覆盖模型请求前的续期失败和登录拒绝，并验证保存的提示词在用户重新提交前不会进入模型历史。

<a id="dev-note"></a>
## 开发备注

无。
