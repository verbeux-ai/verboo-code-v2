---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-09-unsent-account-input

English | [中文](2026-12-09-unsent-account-input.zh.md)

## Summary

Records an optional list of user messages received before an account error prevented model dispatch.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Earlier records omit the field and project the same failed turn. Earlier readers can ignore the field and keep the failed turn with the same outcome and model history.

<a id="verification"></a>
## Verification

The agent-loop regression exercises renewal failure and sign-in refusal before a model request. It checks that the stored prompt stays out of the model history until the user submits it again.

<a id="dev-note"></a>
## Dev Note

None.
