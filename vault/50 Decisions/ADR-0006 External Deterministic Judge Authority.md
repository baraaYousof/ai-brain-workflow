---
id: ADR-0006
kind: adr
scope: global
status: accepted
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
tags:
  - brain/decision
  - brain/benchmark
  - brain/runtime
  - brain/evaluation
related:
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[Benchmark Protocol]]"
  - "[[Runtime Architecture]]"
  - "[[Safety Contract]]"
---

# ADR-0006: External deterministic judge authority

## Context

An executor attempt and a byte-identical patch replay prove what the coding process emitted and that its patch can be materialized. Neither proves the requested behavior is correct. Acceptance therefore needs a controller-owned authority that was committed before the attempt, cannot be silently reduced after seeing output, and cannot be inferred from assistant prose or exit status alone.

The first judge slice is still running on the local host. Target code invoked by a judge can therefore reach host resources unless a later executor/judge isolation boundary prevents it. This slice must exercise the authority and evidence contracts without being mislabeled as held-out evidence.

## Decision

Implement a create-only external deterministic judge result with these rules:

1. Judge registration and scripts live at a full commit in a controller repository whose Git object database is disjoint from the target repository. The target must not resolve the judge commit before judging.
2. The canonical registration pins the task and target base commit, Node executable version and SHA-256, ordered script paths and hashes, arguments, timeouts, and stdout/stderr limits.
3. Every registered check receives its own fresh target worktree. The controller materializes the verified attempt through the same byte-identical patch primitive used by replay, then removes that worktree before recording the check.
4. Checks run serially without fail-fast. A nonzero exit, timeout, or bounded-output overflow is a valid task rejection. A spawn, stream, or other controller/process fault is an infrastructure error and leaves acceptance `null`.
5. The result records every registered check in committed order, pre-check patch evidence, bounded raw outputs, classifications, source revalidation, cleanup, isolation facts, and acceptance. Verification reloads the registration and scripts from the committed Git objects and rejects omission, duplication, reordering, artifact tampering, inconsistent classification, or acceptance drift.
6. Controller-private path containment and a create-exclusive controller lock are mandatory. Cleanup is retried a bounded number of times. Persistent cleanup failure produces no valid judge result and leaves the partial create-only evidence for investigation.
7. Result schema v1 is plumbing-only: `evidence_eligible` and `executor_read_barrier_enforced` are both fixed to `false`. Moving either to `true` requires a measured read-barrier probe and a revised contract. Local path containment, separate object databases, and an executor that has already exited are not a host read barrier.

The draft shakedown still has no registered task judges or reference implementations. This decision supplies the reusable judge path; it does not close the isolation or benchmark freeze gates in [[Benchmark Protocol]].

## Alternatives considered

- Treat executor completion or repository tests as acceptance:
  - Benefit: less controller code.
  - Cost: the evaluated agent controls or can misreport the authority.
- Run one shared worktree for all checks:
  - Benefit: faster setup.
  - Cost: check mutations create order dependence and hide non-reproducible results.
- Store judge assets in the target repository but omit them from the checkout:
  - Benefit: simpler repository management.
  - Cost: Git plumbing can still resolve committed judge objects.
- Classify timeout and output overflow as infrastructure failures:
  - Benefit: fewer negative task outcomes.
  - Cost: a patch could evade bounded checks and obtain an invalid rather than rejected result.
- Claim evidence eligibility from a caller-provided Boolean:
  - Benefit: future-looking interface with no additional mechanism.
  - Cost: an assertion would be confused with a proven isolation property.

## Consequences

- Acceptance has one explicit external authority after the executor and replay phases.
- Check coverage cannot be narrowed after output is observed without changing the precommitted registration.
- Fresh worktrees cost additional Git operations and wall time; real integration coverage is intentionally slower than mocked unit tests.
- Separate Git objects block one direct disclosure route but do not isolate the host or target code executed during judging.
- Failed or interrupted judge attempts are not overwritten. A new attempt ID is required after partial evidence exists.
- The manifest now hash-registers closed judge-registration and judge-result schemas while retaining all existing freeze blockers.

## Adversarial review

Before implementation, Claude Fable 5 reviewed this judge vertical in a fresh, non-persistent, tool-free mission and returned **REVISE**. Two High findings changed the plan: timeout/output overflow became valid rejection rather than infrastructure invalidation, and judge assets moved to a controller Git object database that the target cannot resolve. Medium findings drove shared patch materialization, a fresh worktree per check, bounded cleanup retries, controller locking, and serial no-fail-fast execution.

No post-implementation Fable mission was run in the same allowance window. Deterministic evidence instead covers acceptance, ordinary rejection, timeout, output overflow, infrastructure invalidation, exact registration coverage, artifact tampering, create-only reuse refusal, transient and persistent cleanup behavior, fresh-worktree independence, object-database reachability, and isolation-overclaim refusal. Advisor prose remains context only under [[Evaluation Contract]].

## Reversal conditions

Revise this contract when a disposable executor/judge boundary supplies deterministic read-barrier and egress probes, when a non-Node judge runtime is required, or when measured cost shows that an equally independent materialization strategy preserves authority with less overhead.
