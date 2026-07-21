---
id: review-fable-benchmark-runtime-2026-07-18
kind: review
scope: project
project: "[[AI Development Brain]]"
status: resolved
confidence: 0.75
source_type: model-critique
verified_at: 2026-07-18
model: claude-fable-5
tags:
  - brain/benchmark
  - brain/review
related:
  - "[[Benchmark Protocol]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
---

# Fable Review 2026-07-18

> [!note] Role
> Claude Fable 5 is an adversarial second opinion. This review shaped the design but does not verify implementation or benchmark results.

## Verdict received

The concrete pilot was **no-go as specified**. Four fatal issues were identified: possible memory leakage around the seeded cache defect, task-author curation leakage, unspecified human retrieval selection, and a false no-network claim for a hosted model.

## Accepted and implemented in the design

- Generate memory uniformly from the already-derived snapshot; do not hand-author or hand-curate task surfaces.
- Use a frozen, deterministic, logged retrieval algorithm with no human per-task slice selection.
- Keep precommitted judges outside the executor mount and materialize them only after execution.
- Permit only model-API egress and stop claiming a hosted execution is network-free.
- Report per-task paired outcome grids and raw counts; make no pooled inferential claim from 12 versus 12.
- Report tokens per attempt beside acceptance and treat tokens per accepted task as descriptive.
- Report raw memory cost and amortization sensitivity at 1, 12, and 100 uses.
- Interleave runs tightly and record hosted-model version signals.
- Build the minimal harness before the extended cognitive runtime.

## Modified

- The original fourth option-style feature was replaced with a graph traversal regression. The final set is two features and two bugs across three subsystems.
- Counterbalancing remains in the schedule only as protection against time-correlated model drift, not as a carryover control.
- The seeded cache task remains, but the map is built from the defected derived snapshot and stores no code bodies or manually selected fault region.

## Rejected

- The critique's recommendation to abandon the production runtime beyond the pilot is not adopted. The extended runtime remains the product goal, but [[ADR-0004 Benchmark Harness Before Cognitive Runtime]] moves its implementation behind causal evidence.
- No Fable judgment is accepted as proof that a task, sandbox, or judge works. Deterministic checks remain authoritative.

## Resolved go conditions

The written protocol resolves the design-level fatal issues. A real-repository retrieval dry run then revealed that the registered prompts influenced ranking calibration; they were explicitly downgraded to shakedown-only and the calibrated implementation was hash-locked. Evidence execution remains no-go until new held-out prompts plus hashes, judges, isolation probes, budgets, environment, and model settings satisfy [[Benchmark Protocol#Freeze gate]].

## Second gate — Codex adapter slice

Fable reviewed the concrete JSONL collector, process runner, Codex adapter, output schema, tests, manifest, and runtime architecture before the adapter commit. Its verdict was **conditional go for a local scaffolding commit only** and no-go for evidence claims.

Accepted findings and resulting changes:

- A timeout can cut a JSONL record in half; timeout now remains the primary classification instead of becoming a malformed-protocol result.
- The collector now preserves every raw usage field, records unknown categories and semantic anomalies, and retains optional failed-turn usage.
- Events after a terminal turn cannot rewrite the final agent message; failed turns must obey the same start sequence as completed turns.
- The process-tree terminator handles asynchronous `taskkill` failure and has a bounded forced fallback.
- Raw JSONL is captured byte-for-byte in a create-only file with its SHA-256.
- The native Codex version and binary hash are preflighted; configured real paths must remain under declared roots.
- The executor-result schema is hash-pinned and independently validated, while external judges remain the only acceptance authority.
- Documentation now states explicitly that environment minimization, `workspace-write`, and a desired egress policy do not provide isolation.

The isolation, judge worktree, and egress controls remain intentionally unresolved freeze blockers. Deterministic tests—not this critique—are the implementation evidence.

## Final adapter gate

After implementation and 24 passing unit tests, Fable re-read the complete uncommitted adapter slice and returned **GO for a local scaffolding commit, not evidence execution**. It marked every prior Critical/High finding closed and found no new commit-blocking defect. The recommended next slice is single-attempt evidence assembly: provision a disposable worktree from the pinned snapshot, capture its uninterpreted Git diff, and hash a bundle containing invocation, raw-event hash, timing, usage, and diff before adding the external judge worktree.

## Attempt-evidence gate

The first critic invocation exceeded its command deadline and produced no verdict, so it was not treated as approval. A second read-only Fable pass completed against the unchanged diff after 29 passing tests and returned **GO for a local scaffolding commit** with no Critical/High defect. It confirmed bounded async settlement, base-relative capture of executor commits plus untracked files, containment before destructive worktree cleanup, canonical prototype-safe JSON, artifact re-hashing, registered schema integrity, and the explicit unjudged boundary. Its next recommendation is patch replay into a separate clean controller worktree before any judge logic is added.

## Patch-replay gate

After the replay integration exercised committed, untracked text, and NUL-containing binary changes, Fable returned **GO for a local scaffolding commit** with no Critical/High defect. It confirmed cleanup-before-record semantics, base-relative byte-identical replay, artifact containment, schema/manual-verifier alignment, and honest non-judgment language. Its suggested manifest-stability hardening was adopted: pre- and post-apply bundle verification must return the same attempt-manifest hash. Failed create-only replay artifacts deliberately invalidate the attempt ID rather than being overwritten.
