---
id: benchmark-existing-dependency-cruiser-v1
kind: benchmark
scope: project
project: "[[AI Development Brain]]"
status: calibration
confidence: 0.85
source_type: design-reviewed
verified_at: 2026-07-18
repository: "https://github.com/sverweij/dependency-cruiser.git"
commit: "26dffc05710bc7663315e4d70863dd46c009c48e"
orientation_lock_commit: "0d2cdee5bc18c3bcf17a4c19c04f5202fe58dfbd"
tags:
  - brain/benchmark
  - brain/project
related:
  - "[[Benchmark Protocol]]"
  - "[[Fable Review 2026-07-18]]"
  - "[[ADR-0006 External Deterministic Judge Authority]]"
---

# Existing Repository Pilot Shakedown

## Role

This is the retrieval and harness shakedown on an established codebase. dependency-cruiser was selected because it has a substantial modular Node.js codebase, generated schemas, public types, build rules, cache behavior, graph utilities, reporters, and a broad test suite. The pinned upstream snapshot is never advanced during this registration.

> [!danger] Not evidence eligible
> These four prompts were inspected while `lexical-graph-v2` was calibrated. They can exercise the harness and judges, but they cannot establish a causal memory effect. The evidence task set must be authored after the orientation implementation lock and must invalidate itself if that lock changes.

## Task set

- [[DC-01 NDJSON Reporter]] — cross-cutting reporter feature
- [[DC-02 JSON Indentation]] — reporter option, schema, and type feature
- [[DC-03 Cache Compatibility]] — seeded cache regression
- [[DC-04 Depth Limited Graph Traversal]] — existing graph-algorithm regression

The set contains two features and two bug fixes across reporting, schema/type plumbing, caching, and graph traversal. It remains one repository-specific pilot and cannot establish project agnosticism.

## Repetitions

The manifest retains a proposed three-by-two schedule so the runner can be exercised, but executing all 24 shakedown attempts is optional and cannot yield an evidence claim. The held-out manifest will independently register its schedule.

## Memory provenance

The orientation map is generated uniformly from the derived snapshot. It is not manually authored, cannot contain task-specific prose, and is frozen before attempts. Per-task context is selected only by the registered deterministic retrieval algorithm.

## Pending freeze items

- [x] Derived commit and mutation hash
- [x] Locked orientation implementation, map, retrieval config, and calibration packet hashes
- [x] Strict Codex JSONL adapter and hash-pinned executor-result schema scaffolding
- [x] Disposable Git worktree and hash-pinned unjudged attempt-evidence scaffolding
- [x] Byte-identical clean-worktree patch replay with an unjudged replay record
- [x] Hash-registered external judge plumbing with fresh per-check materialization and fail-closed verification
- Judges, anti-cheat probes, and reference commits
- Calibration-derived budgets
- Container image digest and model-API egress enforcement
- Model configuration and execution-date price schedule
- Separate held-out task prompts authored after the implementation lock
