---
id: benchmark-task-dc-01
kind: benchmark-task
scope: project
project: "[[AI Development Brain]]"
benchmark: "[[Existing Repository Pilot]]"
task_id: DC-01
task_type: feature
area: reporting
status: calibration
source_type: design-reviewed
verified_at: 2026-07-18
prompt_path: "benchmark/prompts/tasks/DC-01.md"
tags:
  - brain/benchmark
  - brain/benchmark-task
verified_by: []
---

# DC-01 NDJSON Reporter

> [!warning] Shakedown only
> This prompt influenced retrieval calibration and is not eligible for a memory-effect claim.

## Observable contract

Add a built-in `ndjson` reporter that emits compact module records in input order followed by one summary record. Every record, including the last, ends with one LF. Empty module input still emits the summary, JSON escaping remains valid, and exit code is zero.

## Expected change surface

The agent is not given a file list. The behavioral contract requires the public formatter, built-in validation, public types, source schemas, generated artifacts, and focused tests to remain coherent.

## Judge obligations

- Randomized module counts and payload strings
- Empty module collection
- Exact record shape, order, LF bytes, JSON parsing, and exit code
- Public output-type acceptance and generated schema/type consistency
- Existing reporter and repository checks
