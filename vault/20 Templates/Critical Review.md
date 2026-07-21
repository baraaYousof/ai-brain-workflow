---
id: template-critical-review
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/planning
---

# {{PROJECT_TITLE}} critical review

> [!warning] Context, not acceptance
> The critic output is preserved verbatim and hashed. Structural checks verify recording and dispositions, not whether either is true or correct.

## Provenance

- Critic: `{{CRITIC_ID}}`
- Reviewed at: `{{REVIEWED_AT}}`
- Packet SHA-256: `{{PACKET_SHA256}}`
- Critic output SHA-256: `{{CRITIC_OUTPUT_SHA256}}`

## Verbatim critic output

<!-- brain:critic-output:start -->
{{CRITIC_OUTPUT_FENCE}}
<!-- brain:critic-output:end -->

## Dispositions

Every finding must have exactly one disposition. Critical and High dispositions require an explicit human decision.

<!-- brain:dispositions:start -->
```json
{{DISPOSITIONS_JSON}}
```
<!-- brain:dispositions:end -->
