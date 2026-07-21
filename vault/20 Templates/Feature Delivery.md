---
id: template-feature-delivery
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/feature-delivery
---

# {{FEATURE_ID}}: {{FEATURE_NAME}} delivery

> [!warning] No execution authority
> This note stores a plan and cooperative reports. The helper never runs a command, starts an agent, accesses the project repository, transmits a review packet, or treats a reported result as independent evidence.

## Task plan

Plans are serial. Every acceptance scenario needs both task coverage and a predeclared check, and task dependencies must be acyclic.

```json brain-task-plan
{{PLAN_JSON}}
```

## Issued action nonces

The helper permits only one unconsumed nonce at a time. Nonces are one-use, plan-bound, purpose-bound cooperative safeguards—not security credentials.

```json brain-issued-nonces
{{NONCES_JSON}}
```

## Delivery events

Review, attempt, validation, and repair records are appended by the helper in one hash chain. Execution and validation fields are explicitly self-reported and include the helper nonce, repository commit, actor, and a bounded transcript tail.

```json brain-delivery-events
{{EVENTS_JSON}}
```
