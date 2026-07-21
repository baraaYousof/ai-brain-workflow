---
id: ADR-0012
kind: adr
scope: global
status: accepted
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
tags:
  - brain/decision
  - brain/benchmark
  - brain/judge
  - brain/reproducibility
related:
  - "[[Evaluation Contract]]"
  - "[[Benchmark Protocol]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[ADR-0006 External Deterministic Judge Authority]]"
  - "[[ADR-0011 Executor Isolation Capability Preflight]]"
---

# ADR-0012: Public shakedown judge qualification

## Context

The benchmark already had disposable attempt capture, exact patch replay, and reusable external-judge plumbing, but no real task judge, reference implementation, or anti-cheat matrix had traversed that boundary. Moving directly to hosted-model execution would leave judge defects mixed with executor and isolation defects. The next smallest honest vertical is therefore one public calibration task whose judge can be challenged before any model output is accepted.

The current DC-01 through DC-04 tasks were used during retrieval calibration. They are permanently ineligible for a memory-effect claim, so qualifying a judge for one of them must remain visibly separate from attempt evidence, manifest acceptance, and benchmark freeze.

## Decision

Implement a dependency-free **public shakedown judge qualifier v1** and use DC-02 as its first complete vertical.

Portable public assets live under `benchmark/shakedown/`. A canonical index binds a canonical task package by SHA-256. The task package binds the target commit, judge bytes, reference patch, adversarial patches, expected matrix, allowed paths, and post-apply file hashes. `.gitattributes` marks the complete shakedown subtree `-text` so checkout conversion cannot alter hash-pinned patch or judge bytes.

DC-02 requests configurable JSON indentation from 0 through 8, with default 2, compact output at 0, exactly one final LF, closed schema validation, source/generated schema agreement, public type declarations, focused tests, and bounded change scope. Its dependency-free judge runs nine ordered scenarios. The matrix requires the untouched base to fail, the reference to pass, and these representative cheats to fail:

- ignoring the configured value and always indenting by 2;
- using tabs and CRLF framing;
- updating runtime and source declarations while leaving generated validators stale.

Qualification requires a clean target repository at the exact registered base. Every variant receives a fresh detached Git worktree. Before application, patches are checked as bounded LF-only Git binary patches and may not delete, rename, copy, change modes, address protected paths, cross links, or use ambiguous headers. After application, the staged path set and every registered file hash must match. Link, hard-link, traversal, unexpected-path, output-bound, timeout, process, and cleanup failures veto qualification.

The qualifier generates a separate machine-bound controller repository under ignored `.derived/shakedown/`. Its Git object database must be disjoint from the target and its commit must be unreachable from the target. The controller tree contains exactly the verified judge and generated runtime registration. A fixed author, date, message, SHA-1 object format, runtime version, executable hash, and file bytes make its commit reproducible for the same inputs and machine.

The create-only qualification record retains exact judge stdout and stderr for every variant, a detached digest, cleanup state, package and machine bindings, and controller isolation checks. Its schema structurally fixes `qualification_only: true`, `evidence_eligible: false`, `acceptance_effect: null`, `attempt_id: null`, and `benchmark_manifest_mutated: false`. There is no freeze, promotion, or manifest-update command. A repeated invocation with an existing valid record verifies and returns it; an orphan controller without a valid record fails closed.

The separate CLI exposes:

```text
node scripts/qualify-shakedown.mjs plan --task <TASK-ID> --target-repo <path> [--derived-root <path>]
node scripts/qualify-shakedown.mjs qualify --task <TASK-ID> --target-repo <path> [--derived-root <path>]
node scripts/qualify-shakedown.mjs verify --task <TASK-ID> --target-repo <path> --record <path>
```

## Claims boundary

Qualification means only that the registered public judge discriminated the registered base, reference, and representative cheats on one recorded machine. It does not prove that the judge rejects every cheat, that a model can solve the task, that an executor is isolated, that memory helps, that the system is project-agnostic, or that code quality is 98%.

The public reference and cheats are calibration assets and must never be exposed to an evidence executor. DC-02 remains `evidence_eligible: false`; its manifest judge and reference fields remain null. Held-out evidence requires new tasks, precommitted private controller assets, per-attempt isolation, and the full freeze gate in [[Benchmark Protocol]].

## Adversarial review

A fresh, non-persistent, tool-free Claude Fable 5 mission reviewed the proposed design before implementation and returned **REVISE**. A first invocation returned only intent, so it was discarded and retried once in another fresh session. Adopted changes include one vertical before breadth, portable public packages instead of machine-specific public registration, a derived controller repository, deterministic Git metadata, byte-preserving attributes, post-apply hashes, strict patch topology, representative cheat rejection, repeated-run reproducibility, create-only records, cleanup veto, and structural non-evidence fields.

Repository-specific corrections keep the ADR in the vault, expose a separate benchmark CLI instead of extending the read-only brain CLI, and use no MCP transport.

## Consequences

- Judge design, patch safety, controller isolation, and cleanup are exercised before model execution adds more failure modes.
- The first public task is useful for contributors and regression tests while remaining disqualified from causal evidence.
- Adding another public shakedown task requires its own complete reference, cheat matrix, and package registration; DC-02 success cannot qualify it by association.
- The benchmark still cannot freeze until credential-safe per-attempt execution, read barriers, network policy, remaining judges, budgets, and held-out tasks are complete.

## Verification

- Unit tests load the checked-in DC-02 closure, reject unsafe patch bytes, validate strict CLI parsing, and run a synthetic base/reference/cheat lifecycle twice in separate controller roots.
- Live DC-02 qualification on Windows x64 with Node.js 22.21.0 rejected the base, passed the reference, rejected all three cheats, disposed every temporary worktree, and independently verified its controller and artifacts.
- Two independent derived roots produced the same input SHA-256 `320fec0c69976bde09cd8a2851956fb5a76b2c3ea11eb6756e6411d246d5ec9e`, controller commit `f1164c8d9c30858a9c2d4749070ee622a2a491b0`, and record SHA-256 `29b961b037062f27f06fd61896ba5030c1e33a82d17f7a37a75832cfa8a4a046`. A third run with an explicit absolute Git executable reproduced all three values.
- An independent Draft 2020-12 validator accepted the task package and final qualification record against their public schemas.

## Deferred decisions

- public qualification packages for DC-01, DC-03, and DC-04
- private held-out judge/reference asset storage and precommit ceremony
- judge-process sandboxing beyond the current local host boundary
- credential-safe containerized Codex execution and model-API-only egress
- per-attempt controller and judge read-barrier evidence

## Reversal conditions

Replace this design if public calibration assets can influence an evidence executor, deterministic controller commits cannot reproduce across equivalent runs, patch safety rejects necessary task shapes, local judge execution creates unacceptable host risk, or a simpler mechanism preserves the same byte, authority, isolation, and cleanup guarantees.
