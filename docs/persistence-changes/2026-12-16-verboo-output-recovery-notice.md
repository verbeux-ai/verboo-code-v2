---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-16-verboo-output-recovery-notice

English | [中文](2026-12-16-verboo-output-recovery-notice.zh.md)

## Summary

Records a notice and its originating turn when the Desktop claims a live continuation after reaching the response limit.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Previous logs remain readable without this optional attribution. Older readers preserve the notice and treat its content as historical context. The pending continuation and its instructions are never written to the inbox or restored after restart. A live authorization is required before the adapter constructs a continuation request.

<a id="verification"></a>
## Verification

The focused Agent Loop and Verboo Account suites passed 230 cases. Recovery tests inspected the saved Session and confirmed the tool receipt and notice are present, with no replayable continuation request or prompt. Tests also cover cancellation, new human input and a stale claim.

<a id="dev-note"></a>
## Dev Note

None.
