---
id: template-feature-verification
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/feature-verification
---

# {{FEATURE_ID}}: test and review record

> [!warning] Reported evidence, not acceptance
> Validation and critic records are nonce-bound reports. They do not grant semantic acceptance, release authority, or deployment authority.

## Verification events

Plan review, test/validation, and completion-review events participate in the feature-wide evidence chain.

```json brain-verification-events
{{EVENTS_JSON}}
```
