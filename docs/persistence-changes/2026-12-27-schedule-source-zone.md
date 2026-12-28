---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-27-schedule-source-zone

English | [中文](2026-12-27-schedule-source-zone.zh.md)

## Summary

Adds an optional clientTimeZone to the source of a message that a scheduled task delivers, and with it to every event that carries such a source. It names the zone of the computer that the task came from when another Host delivers it.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

A current reader accepts every earlier record: the field is absent and the step reports no request zone, as before. An earlier reader accepts a new record: it recognizes the source by its kind, reads no other member of it, and uses its configured zone. No text, order or identity of a message depends on the field.

<a id="verification"></a>
## Verification

npx vitest run packages/schedule packages/context/time-context: all tests passed, with handover.spec.ts for the deliveries that report a zone and request-zone.spec.ts for steps with, without and with several zones.

<a id="dev-note"></a>
## Dev Note

None.
