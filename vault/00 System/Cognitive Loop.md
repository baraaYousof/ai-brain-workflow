---
id: system-cognitive-loop
kind: contract
scope: global
status: active
confidence: 0.9
source_type: design-reviewed
verified_at: 2026-07-18
tags:
  - brain/system
  - brain/contract
aliases:
  - Cognitive Operations Model
---

# Cognitive Loop

The runtime uses two routes: a low-ceremony fast path for bounded routine work and a deliberate path for ambiguity or risk. Routing is revisited after minimal retrieval because novelty and blast radius cannot be judged reliably from the request alone.

## Core operations

1. **Capture** — preserve the original request and intent.
2. **Cheap triage** — estimate initial risk and ceremony from surface signals.
3. **Preflight retrieval** — load minimal repository, test, permission, and memory metadata.
4. **Route or reroute** — select fast or deliberate processing.
5. **Frame** — create a micro-contract or full Task Contract.
6. **Establish verification** — prove that acceptance evidence can be collected; create a harness when necessary.
7. **Reason and plan** — resolve decision-changing uncertainty and create an evidence-aware task graph.
8. **Adversarial review** — challenge material plans before execution.
9. **Execute** — perform bounded work through controlled tools or agents.
10. **Verify and repair** — test, diagnose, repair, replan, reframe, or stop within budgets.
11. **Accept and integrate** — package evidence and prepare controlled integration.
12. **Consolidate** — submit evidence-backed memory proposals.
13. **Invalidate and maintain** — detect stale knowledge, conflicts, debt, and architectural drift.

## Fast path

```text
CAPTURED -> TRIAGED -> PREFLIGHT -> MICRO_FRAMED -> VERIFICATION_READY
-> EXECUTING -> VERIFYING -> ACCEPTED -> CONSOLIDATED -> DONE
```

The fast path requires familiar, reversible, low-risk, locally contained work with deterministic verification. A micro-contract may be one outcome sentence and one verification command.

## Deliberate path

```text
CAPTURED -> TRIAGED -> PREFLIGHT -> FULLY_FRAMED -> VERIFICATION_READY
-> REASONING -> PLANNED -> ADVERSARIALLY_REVIEWED -> EXECUTING
-> VERIFYING -> ACCEPTED -> CONSOLIDATED -> DONE
```

The deliberate path is mandatory for architecture, public contracts, security, privacy, migrations, dependencies, cross-component changes, uncertain requirements, or a failed fast path.

## Recovery and interruption

- `WAITING_FOR_USER` stores the exact resume state.
- `REPAIRING_IMPLEMENTATION` returns to execution.
- `REPLANNING` is used when the approach was wrong.
- `REFRAMING` is used when requirements or acceptance evidence were wrong.
- `BUDGET_EXHAUSTED` preserves evidence and requests a decision.
- `FAILED` is a verified terminal failure.
- `CANCELLED` is an intentional terminal stop.

Fast repair is initially capped at two attempts and deliberate repair at three. Repeated failure fingerprints or reintroduced failures trigger oscillation detection.

## Instrumentation

Every transition records state, timestamps, token usage, tool and agent usage, outcome, repair count, human intervention, retrieval utilization, and governance overhead. See [[Evaluation Contract]].

## Material-plan review trigger

Adversarial review is required when a plan changes architecture, public interfaces, schemas, dependencies, permissions, security/privacy behavior, migrations, more than one component, or any irreversible state. A failed fast path also forces review before slow-path execution.
