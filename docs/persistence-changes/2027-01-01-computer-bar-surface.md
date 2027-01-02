---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2027-01-01-computer-bar-surface

English | [中文](2027-01-01-computer-bar-surface.zh.md)

## Summary

Records that a prompt came from the bar of computer control, and adds the attribution of the guidance that follows it.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

A current reader accepts every earlier record: the surface is absent and the message is an ordinary prompt of the conversation, as before. An earlier reader accepts a new record: it recognizes the prompt by its kind, reads no surface, and keeps the recorded text of both messages. The guidance is stored as its own message, so replay does not need the surface or the plugin that wrote it. Neither value grants permission or changes the order or identity of a message.

<a id="verification"></a>
## Verification

node_modules/.bin/vitest run packages/computer-use/verboo-computer-use packages/api/session-controller/tests/session-cold.host.spec.ts: all tests passed, with bar.spec.ts for prompts with and without the surface and session-cold.host.spec.ts for the recorded source. The verboo-computer-use snapshot replayed its recorded Session.

<a id="dev-note"></a>
## Dev Note

None.
