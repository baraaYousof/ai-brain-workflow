---
id: ADR-0019
kind: adr
scope: global
status: accepted
date: 2026-07-21
decision_owner: user
review_status: claude-opus-4-8-reviewed-revise
tags:
  - brain/decision
  - brain/engineering
  - brain/feature-delivery
  - brain/maintenance
related:
  - "[[ADR-0008 Proposal-Only Project Shaping]]"
  - "[[ADR-0009 Proposal-only Feature Delivery Records]]"
  - "[[Runtime Architecture]]"
  - "[[Safety Contract]]"
---

# ADR-0019: Separate exact task records and engineering constitution

## Context

[[ADR-0009 Proposal-only Feature Delivery Records]] established strong source freezing, dense IDs, review gates, one-use nonces, hash chains, bounded repair, validation reports, and human handoff. Dogfooding exposed a production-quality defect in its presentation and project baseline: every full task, implementation step, check, nonce, and event accumulated in one `Delivery` note. The task definitions were precise, but retrieving one task required loading or repeatedly parsing a growing multi-purpose file. Tasks also had no exact backlinks to their specification and no project engineering constitution to cite. Project shaping did not require a technology stack, repository structure, module and naming rules, reviewer entrypoints, or maintenance conventions.

The defect is not solved by adding summaries. A summary would create a second, weaker task surface and hide ambiguity from both the executing agent and later reviewers. The required result is smaller exact context units with one canonical definition per concern.

Human software reviewers primarily inspect the production repository, not the Brain vault. The vault therefore remains exact AI governance memory, while its project constitution requires the production repository to explain its own stack, architecture, entrypoints, commands, tests, and extension points.

## Decision

Project shaping now creates and reviews `15 Engineering Constitution.md` between Architecture and Specification. Planning readiness requires a concrete technology stack; a machine-readable repository layout; required human reviewer files; source and test roots; explicit frontend and backend applicability; entrypoints; structure and test commands; and dense, never-reused `CONST-NNN` rules for architecture, documentation, errors and observability, maintenance, naming, security and configuration, and testing. A feature freezes the exact constitution snapshot and blocks on later drift.

Feature work uses separate exact records:

- `40 FEAT-NNN Contract.md` freezes the selected specification, constitution, task manifest, lifecycle, and the authoritative evidence head.
- each full immutable task is `42 FEAT-NNN TASK-NNN.md`; it contains the complete task payload and exact links to Specification, Constitution, Contract, and Implementation Plan. It contains no execution steps and no summary.
- `46 FEAT-NNN Implementation Plan.md` is created only after tasks and contains HOW: topological order, per-task steps, check assignments, and exact checks.
- `43 FEAT-NNN Execution.md` contains issued nonces and attempt, repair, void, or migration evidence.
- `44 FEAT-NNN Verification.md` contains plan review, declared test/validation, and completion-review evidence.
- `45 FEAT-NNN Maintenance.md` contains the final maintenance handoff record.

Task payload hashes use canonical extracted JSON with normalized Unicode and line endings, not raw Obsidian file bytes. The Contract carries an exact task manifest with count, note path, payload hash, and set digest. Checks distinguish a missing note, payload edit, extra note, and manifest mismatch. Task meanings are immutable after recording; changing meaning requires an explicit replacement feature rather than supersession ambiguity.

The plan hash binds the frozen pre-lifecycle Contract surface, canonical task payloads, implementation plan, and checks. Task order must be a topological linearization of the dependency graph. Every task cites at least one exact constitution rule. Intended paths must fall inside the frozen layout. Attempt reports include actual changed paths, which must remain inside both the task boundary and the constitution layout.

The feature evidence chain is globally sequenced across Execution and Verification records. A deterministic genesis hash anchors the chain, every event declares its authoritative record file, and the Contract stores the sole count and head. Deleting or truncating a tail therefore disagrees with the Contract head. Nonces expire after thirty minutes for live consumption; historical checks compare recorded issue, expiry, and consumption timestamps and never compare old records to the current clock.

The lifecycle is now:

`Specification -> Tasks -> Implementation Plan -> Plan Review when deliberate -> Execution -> Test/Validation -> in-review -> Completion Review -> Maintenance -> Human Handoff`

No handoff is legal directly from delivery. Completion review uses a fresh nonce bound to the current contract, task-set digest, plan hash, and tested evidence head. A non-stop review with every finding disposed is required. Critical and High findings remain human-only dispositions. Reaching an irreducible stop-ship state may be declared `escalated` only by a human.

Task context retrieval is exact and deterministic: the complete selected task, exact mapped acceptance scenarios, exact cited constitution rules, exact plan slice, exact checks, and all relevant bounded evidence. If that exact packet exceeds the limit, the helper refuses and requires decomposition; it never truncates or summarizes the task.

Legacy combined Delivery notes remain immutable. Automatic migration is deliberately limited to intact proposed or blocked records with no issued nonce or delivery event. It validates old chains, writes deterministic new records, retains and hashes the legacy note, appends one migration-lineage event, and commits by updating the Contract layout version last. In-flight or completed histories are refused rather than reserialized or granted invented completion-review evidence.

## Independent critique and dispositions

One fresh, tool-free Claude Code 2.1.216 session using exact model `claude-opus-4-8` reviewed the design on 2026-07-21. It returned **REVISE**. No second critic session was used.

The Critical findings were resolved as follows:

- C1 task-set hashing: adopted a canonical payload manifest; raw note bytes and glob-only enumeration are rejected.
- C2 revision binding: adopted the stricter boundary that full task meanings are immutable after recording; implementation-plan revisions remain nonce/history-bound.
- C3 split-ledger integrity: selected one global chain with genesis, sequence, declared record file, and a single Contract head.
- C4 expiry: live nonce expiry is separated from historical timestamp verification.
- C5 migration ambiguity: rejected hash-preservation claims and live-history rewriting; migration is lineage-recorded, legacy-retaining, contract-last, idempotent for matching targets, and refused for history-bearing work.

The High findings were also resolved: packet selection is deterministic and fail-loud on overflow; there is no active-task supersession state; plan order must satisfy dependencies; changed paths are checked; route classification is helper-derived; completion-review nonces become stale when a bound surface changes; and a human escalation state exists. Medium corrections freeze constitution text, renumber the plan away from legacy `41`, require exact link syntax, and state explicitly what maintenance did not verify.

## Consequences

- Agents retrieve one full task without loading unrelated task definitions or losing place in a 100-line aggregate.
- Tasks remain precise; no human-summary shadow record can weaken assignment quality.
- Specification states product behavior, tasks state bounded required outcomes, and the implementation plan states execution order and method.
- Tests, completion review, and maintenance are first-class later phases rather than fields mixed into planning.
- Project-specific clean-code expectations become structurally required before feature planning.
- A human reviewer can begin in the production repository without understanding Obsidian or the private vault.
- Immutable task meaning makes correction explicit but may require abandoning and replacing a proposal after a source or task-definition change.
- Completed legacy features remain readable historical records until a dedicated history-preserving migration can prove the new completion-review semantics without inventing evidence.

## Verification

- Project-shaping tests cover constitution creation, review-packet inclusion, required categories, stack/layout fields, N/A reasons, and planning-ready failure.
- Feature tests cover separate full task notes, task-before-plan ordering, exact backlinks, canonical task manifests, missing/edit detection, topological order, constitution/path enforcement, actual changed paths, structure and maintainability checks, plan review, completion review, maintenance, expiry, chain truncation, packet overflow, and no summary fallback.
- Migration tests cover legacy integrity, foreign collision refusal, retained legacy bytes, idempotency, tampering, and continued planning after a safe proposed-state migration.
- Full vault, skill, benchmark, unit, clean-clone, and privacy validation remains mandatory before publication.

## Reversal conditions

Revise this decision if held-out delivery evidence shows immutable task definitions cause more replacement churn than context they save, exact task packets routinely exceed the limit despite proper decomposition, the production constitution duplicates rather than drives reviewer-facing files, or a separately audited migration can preserve history-bearing legacy features without reserialization or invented evidence.
