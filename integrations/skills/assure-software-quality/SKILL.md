---
name: assure-software-quality
description: Select and apply only the software-quality checks relevant to a feature, repair, product slice, or release, covering correctness, regression, security, privacy, UI, accessibility, data, migration, performance, configuration, observability, documentation, and maintainability. Use when defining checks, validating reported work, reviewing quality gaps, or preparing evidence; this skill never accepts or deploys a product.
---

# Assure Software Quality

Turn requirements and risks into executable checks and honest evidence gaps. Passing checks support a claim; they do not grant acceptance, merge, release, or canonical-memory authority.

## Select a bounded scope

Reuse the current `brain` orientation. If this skill was activated directly, run `brain` once for read-only orientation and return here without asking it to choose another route. Identify the exact feature, task, changed paths, acceptance scenarios, and material scope flags. Establish code-graph freshness, inspect reverse dependencies, and verify source claims directly. Read [references/quality-lenses.md](references/quality-lenses.md), but load only lenses triggered by the change or release scope.

Every selected check must name:

- the requirement or risk it covers
- the command or human observation that can establish it
- the expected result
- the environment and fixtures
- whether it is blocking or advisory
- the limitation it cannot establish

Reuse existing repository checks before inventing new infrastructure. For feature delivery, record checks through `deliver-software-feature`; do not create a parallel validation ledger. Run commands outside the helper under the repository's permission boundary, then record exact observed results with the issued nonce.

## Protect verification integrity

Read the original user request and acceptance scenarios before concluding. Inspect the changed behavior, the strongest relevant edge case, and consumers of the changed surface. A surprising result reopens investigation or planning; do not push through it. Do not repeat an identical failed repair. Report skipped checks, flaky results, unavailable environments, and rank-limited evidence explicitly.

Use independent review where risk justifies its cost, but send raw artifacts and bounded context rather than the intended answer. An agent review is advice. Source, command output, repository history, and external judges retain their declared evidence authority.

## Return

Report `pass`, `fail`, `blocked`, or `not-run` per check, with exact evidence provenance. Separate feature-level reported validation from whole-product release readiness and from the Brain's benchmark quality target. Never turn partial evidence into a percentage claim.
