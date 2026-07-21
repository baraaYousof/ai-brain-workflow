---
id: template-architecture-draft
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/planning
---

# {{PROJECT_TITLE}} architecture draft

> [!warning] Proposal only
> This document is a reviewable hypothesis. Source code, tests, explicit human decisions, and later evidence remain authoritative.

## Context and goals

{{FIELD:CONTEXT_AND_GOALS}}

## Quality attributes

{{FIELD:QUALITY_ATTRIBUTES}}

## System boundary

{{FIELD:SYSTEM_BOUNDARY}}

## Components and responsibilities

{{FIELD:COMPONENTS}}

## Data flow

{{FIELD:DATA_FLOW}}

## Control flow

{{FIELD:CONTROL_FLOW}}

## Interfaces and contracts

{{FIELD:INTERFACES}}

## Security and privacy

{{FIELD:SECURITY_PRIVACY}}

## Failure and recovery

{{FIELD:FAILURE_RECOVERY}}

## Alternatives and trade-offs

{{FIELD:ALTERNATIVES}}

## Architecture decisions

Use unique IDs and record who owns each disposition.

```json brain-decisions
{{FIELD:ARCHITECTURE_DECISIONS_JSON}}
```

## Verification strategy

{{FIELD:VERIFICATION_STRATEGY}}

## Rollback and evolution

{{FIELD:ROLLBACK_EVOLUTION}}

## Assumptions and open risks

{{FIELD:ARCHITECTURE_RISKS}}
