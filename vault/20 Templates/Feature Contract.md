---
id: template-feature-contract
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/feature-delivery
---

# {{FEATURE_ID}}: {{FEATURE_NAME}} contract

> [!warning] Proposal and structural record only
> This contract cannot grant permission, prove semantic quality, accept a product outcome, or promote canonical memory. Source code, repository history, predeclared checks, and explicit human decisions remain authoritative.

## Source specification slice

Only the extracted feature and its mapped acceptance scenarios are frozen here. The helper also records the whole specification hash as advisory drift context.

```json brain-feature-source
{{SOURCE_JSON}}
```

## Frozen engineering constitution

Tasks resolve exact `CONST-NNN` clauses from this frozen snapshot, never from a later live edit.

```json brain-feature-constitution
{{CONSTITUTION_JSON}}
```

## Task manifest

The manifest enumerates every active full task note and binds canonical extracted payloads. Missing, extra, or edited task notes fail independently.

```json brain-feature-task-manifest
{{TASK_MANIFEST_JSON}}
```

## Scope classification

Every material flag must be considered explicitly. Any `true` value forces the deliberate route.

```json brain-feature-scope
{{SCOPE_JSON}}
```

```json brain-feature-route
{{ROUTE_JSON}}
```

## Count budgets

Token and elapsed-time observations may be recorded later, but they are advisory. Task, attempt, and repair counts are the enforced budgets.

```json brain-feature-budgets
{{BUDGETS_JSON}}
```

## Behavioral contract

```json brain-feature-contract
{{CONTRACT_JSON}}
```

## Code anchors

These anchors are format-checked only. The helper does not inspect the repository or claim that a path, symbol, or future graph node exists.

```json brain-feature-code-anchors
{{CODE_ANCHORS_JSON}}
```

## Project decision references

```json brain-feature-decision-refs
{{DECISION_REFS_JSON}}
```

## Assumptions

```json brain-feature-assumptions
{{ASSUMPTIONS_JSON}}
```

## Open feature questions

```json brain-feature-open-questions
{{OPEN_QUESTIONS_JSON}}
```

## Feature transitions

`feature_status` in frontmatter is the sole current-status authority. The helper appends a hash-chained transition for every status change and checks that the two agree.

```json brain-feature-transitions
{{TRANSITIONS_JSON}}
```

## Evidence anchor

The feature-wide evidence count and head cover execution, validation, plan review, completion review, and maintenance events stored in their phase records.

```json brain-feature-evidence-anchor
{{EVIDENCE_ANCHOR_JSON}}
```
