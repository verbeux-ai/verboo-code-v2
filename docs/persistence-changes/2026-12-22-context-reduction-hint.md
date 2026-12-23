---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-22-context-reduction-hint

English | [中文](2026-12-22-context-reduction-hint.zh.md)

## Summary

Records an optional context reduction hint on a request failure.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Logs without the hint preserve the existing failure code and behavior. Existing format 4 readers preserve the extra payload field and continue to display the recorded failure. Live compaction uses the hint during request handling. Restoring a failed turn does not replay its request.

<a id="verification"></a>
## Verification

The current catalog round-trips a terminal failure with and without the hint. The compaction loop tests verify recovery in the same turn after a trial request-size refusal.

<a id="dev-note"></a>
## Dev Note

None.
