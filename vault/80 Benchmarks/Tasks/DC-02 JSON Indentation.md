---
id: benchmark-task-dc-02
kind: benchmark-task
scope: project
project: "[[AI Development Brain]]"
benchmark: "[[Existing Repository Pilot]]"
task_id: DC-02
task_type: feature
area: reporter-options-and-schema
status: calibration
source_type: design-reviewed
verified_at: 2026-07-18
prompt_path: "benchmark/prompts/tasks/DC-02.md"
tags:
  - brain/benchmark
  - brain/benchmark-task
verified_by: []
---

# DC-02 JSON Indentation

> [!warning] Shakedown only
> This prompt influenced retrieval calibration and is not eligible for a memory-effect claim.

## Observable contract

Add `reporterOptions.json.indent` as an integer from zero through eight. Omitted preserves two-space output, zero is compact, positive values use that many spaces, and output always ends with LF. Invalid configuration must fail normal schema validation.

## Judge obligations

- Boundary values zero and eight plus representative interior values
- Omitted-option backward compatibility
- Negative, fractional, string, and greater-than-eight rejection
- Runtime reporter option propagation
- Type and generated-schema checks
- Existing JSON reporter behavior
