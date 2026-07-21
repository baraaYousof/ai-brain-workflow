---
id: template-feature-execution
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/feature-execution
---

# {{FEATURE_ID}}: execution record

> [!warning] Cooperative reports only
> Nonces and execution reports do not prove that code ran correctly. The helper never runs a command, starts an agent, or opens the production repository.

## Issued action nonces

```json brain-issued-nonces
{{NONCES_JSON}}
```

## Execution events

Attempt, repair, void, and migration events participate in the feature-wide evidence chain.

```json brain-execution-events
{{EVENTS_JSON}}
```
