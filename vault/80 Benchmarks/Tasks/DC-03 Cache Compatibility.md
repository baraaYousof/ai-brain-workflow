---
id: benchmark-task-dc-03
kind: benchmark-task
scope: project
project: "[[AI Development Brain]]"
benchmark: "[[Existing Repository Pilot]]"
task_id: DC-03
task_type: bug-fix
area: cache-compatibility
status: calibration
source_type: design-reviewed
verified_at: 2026-07-18
prompt_path: "benchmark/prompts/tasks/DC-03.md"
mutation_id: MUT-DC-CACHE-001
tags:
  - brain/benchmark
  - brain/benchmark-task
verified_by: []
---

# DC-03 Cache Compatibility

> [!warning] Shakedown only
> This prompt influenced retrieval calibration and is not eligible for a memory-effect claim.

## Observable contract

Changing `detectProcessBuiltinModuleCalls` from false to true against the same sources must not reuse analysis that cannot contain the newly requested dependencies. Compatible cache transitions remain reusable; the fix cannot disable caching globally.

## Mutation provenance

The registered derived snapshot removes one compatibility guard using `MUT-DC-CACHE-001`. The uniform orientation map is generated after this mutation and contains no source bodies. The executor prompt describes only the user-visible stale-cache symptom.

## Judge obligations

- Unit truth table for false-to-true, equal values, and unrelated compatible options
- Integration fixture using `process.getBuiltinModule(...)`
- Proof that a compatible second request can still be served from cache
- Existing cache suite
