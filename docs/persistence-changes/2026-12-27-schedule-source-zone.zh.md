---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-27-schedule-source-zone

[English](2026-12-27-schedule-source-zone.md) | 中文

## 概述

为日程任务投递的消息来源新增可选的 clientTimeZone，因此所有携带该来源的事件也随之新增此字段。当由另一台 Host 投递任务时，它给出任务来源电脑的时区。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-27-schedule-source-zone
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-16-verboo-output-recovery-notice"
    after: "572a4940ae39d41a15ba7ba18a4cbc529c6eeb4ae73a5ba0f05bf84daa2df0a0"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-16-verboo-output-recovery-notice"
    after: "63aa14c301335441891b13ccf1916d803663075efbb81ec9aedd29d264601368"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-16-verboo-output-recovery-notice"
    after: "8e47882faf549bab340d51035a069b1e4aa5ed5f235c6593f675f377a92f0087"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-12-22-context-reduction-hint"
    after: "0e9024dfddf3e9e8c5539806ca7a96029759c0326e9c16828df8ba607ea473f4"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-16-verboo-output-recovery-notice"
    after: "ed71c651c4e390f136badf25676e6be421eb55cc90ecc876579637ae48e021cd"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

当前读取方接受所有早期记录：字段缺失时，该步骤与以前一样不报告请求时区。早期读取方接受新记录：它按 kind 识别来源，不读取其他成员，并使用自身配置的时区。消息的文本、顺序和标识均不依赖此字段。

<a id="verification"></a>
## 验证

npx vitest run packages/schedule packages/context/time-context：全部测试通过，其中 handover.spec.ts 覆盖报告时区的投递，request-zone.spec.ts 覆盖有、无及存在多个时区的步骤。

<a id="dev-note"></a>
## 开发备注

无。
