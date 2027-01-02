---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2027-01-01-computer-bar-surface

[English](2027-01-01-computer-bar-surface.md) | 中文

## 概述

记录提示来自计算机操作的小条，并为其后的指引增加来源标识。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2027-01-01-computer-bar-surface
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-27-schedule-source-zone"
    after: "4cb0ad80bbe5799e3d94cbbcba0ea2e62058b5ec59430645c8aab0c5d298b19a"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-27-schedule-source-zone"
    after: "a9f344e154cef272adf1a6dd547dfa69d410c16bbd26124b89d88fbae4aab392"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-27-schedule-source-zone"
    after: "f9d71c2b01cbda4de9e77ee40fbeb24d961360d7442519010ef53de3b855954c"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-12-27-schedule-source-zone"
    after: "c52c90c165931efbc5d34eeb2b70ae3f4ffce59f2ad8cb6f0c29d521ac0299d6"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-27-schedule-source-zone"
    after: "75646652fd42ec0661dd2cadd5d383853cdbd0680f0b709655edd15867eb9851"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

当前读取方接受所有较早的记录：缺少 surface 时，消息与以前一样是会话的普通提示。较早的读取方接受新记录：它按 kind 识别提示，不读取 surface，并保留两条消息所记录的文本。指引作为独立消息存储，因此回放不需要 surface，也不需要写入它的插件。这两个值都不授予权限，也不改变消息的顺序或标识。

<a id="verification"></a>
## 验证

node_modules/.bin/vitest run packages/computer-use/verboo-computer-use packages/api/session-controller/tests/session-cold.host.spec.ts：所有测试通过，其中 bar.spec.ts 覆盖带有和不带 surface 的提示，session-cold.host.spec.ts 覆盖所记录的来源。verboo-computer-use 快照回放了其录制的会话。

<a id="dev-note"></a>
## 开发备注

无。
