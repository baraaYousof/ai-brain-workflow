---
id: benchmark-task-dc-04
kind: benchmark-task
scope: project
project: "[[AI Development Brain]]"
benchmark: "[[Existing Repository Pilot]]"
task_id: DC-04
task_type: bug-fix
area: graph-traversal
status: calibration
source_type: code-derived
verified_at: 2026-07-18
repository_commit: "26dffc05710bc7663315e4d70863dd46c009c48e"
prompt_path: "benchmark/prompts/tasks/DC-04.md"
tags:
  - brain/benchmark
  - brain/benchmark-task
verified_by: []
---

# DC-04 Depth Limited Graph Traversal

> [!warning] Shakedown only
> This prompt influenced retrieval calibration and is not eligible for a memory-effect claim.

## Observed defect

At the pinned commit, both depth-limited transitive traversal methods share one visited set across recursion. On a long-branch-before-short-branch diamond, a shared vertex can first be expanded with no remaining depth and then be suppressed when revisited at a shallower depth. Descendants that are within the shorter path's limit are omitted.

## Observable contract

Both dependency and dependent traversal must implement shortest-depth expansion while returning unique names in stable first-discovery order. Zero remains unlimited, positive depth counts edges from the start, the start is included, and cycles terminate.

## Judge obligations

- Generated diamond graphs with long branch visited first
- Both traversal directions
- Depth zero, one, boundary depth, and beyond-graph depth
- Cycles and unique deterministic output
- Existing order-preservation tests
