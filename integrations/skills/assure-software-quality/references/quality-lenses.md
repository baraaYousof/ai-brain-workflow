# Selective quality lenses

Select a lens only when the requirement, changed surface, dependency graph, or failure history triggers it.

## Correctness and regression

Acceptance behavior, unit/integration/end-to-end coverage, boundaries, empty and malformed input, error handling, concurrency where applicable, reverse dependencies, compatibility, and unchanged behavior relied on by consumers.

## Security and privacy

Authentication, authorization, tenant boundaries, input handling, injection, secrets, sensitive logs, data minimization, retention, consent, abuse limits, dependency exposure, and safe failure. Escalate material findings.

## Interface and accessibility

Approved experience direction, all interaction states, keyboard operation, focus, semantics, contrast, zoom/text expansion, reduced motion, responsive behavior, content clarity, and visual regressions.

## Data, API, and migration

Schema and contract compatibility, validation, idempotency, transactions, ordering, partial failure, migration forward/backward behavior, backups, rollback, and old/new version coexistence.

## Performance and reliability

Relevant latency or resource budget, representative load, timeout, retry/backoff, cancellation, cache correctness, degradation, recovery, and repeatability. Do not run expensive load work without permission.

## Configuration and operations

Environment separation, safe defaults, secret injection, startup failure, health signals, logging, metrics, alerts, deployment order, rollback triggers, and operator instructions.

## Maintainability

Clear ownership, bounded change surface, existing conventions, extension points, invariants, known limits, removal of dead temporary code, documentation, and a usable maintenance handoff.
