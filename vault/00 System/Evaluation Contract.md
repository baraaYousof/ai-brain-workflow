---
id: system-evaluation-contract
kind: contract
scope: global
status: active
confidence: 0.85
source_type: user-confirmed
verified_at: 2026-07-18
tags:
  - brain/system
  - brain/contract
  - brain/evaluation
aliases:
  - Brain Benchmark Contract
---

# Evaluation Contract

The brain is evaluated from recorded executions, never from persuasive explanations.

## Primary optimization rule

Minimize tokens and time per accepted task while maintaining the required quality and safety floors. The primary endpoint is binary task acceptance. Other metrics are reported separately rather than collapsed into a gameable score.

## Required run metrics

- Acceptance checks passed and applicable checks total
- Input, cached-input, output, and reasoning tokens
- Tokens per accepted task
- Wall-clock time to verified completion
- First-pass validation result
- Repair iterations and rework ratio
- Escaped regressions or defects
- Human interventions
- Retrieved memories and memories actually used
- Governance tokens versus execution tokens
- Swarm coordination cost when applicable

## Quality target

- **Combined accuracy and code-quality target:** at least 49 of 50 independently judged tasks are accepted in a named frozen certification suite. A task is accepted only when all required correctness checks and binary code-quality gates pass.
- **Diagnostic rates:** correctness checks and quality gates are also reported separately, with raw numerators and denominators.
- **Hard floor:** zero unresolved critical correctness, security, privacy, or data-loss defects.

The 98% target is not a general claim about all software. It can be claimed only for a named, frozen benchmark with raw per-task evidence. A smaller directional pilot reports paired outcome grids and raw counts; it cannot imply statistical generality or a 98% result.

## Benchmark registration gate

Before production cognitive-runtime implementation or a memory-effect claim, register:

1. A greenfield pilot and an existing-repository pilot.
2. Representative tasks for both pilots.
3. Acceptance checks written before agent execution.
4. Binary acceptance, quality, scope, and critical-failure rules.
5. Fixed time and token budgets.
6. Memory-on and memory-off conditions.
7. Rules for retries, contamination prevention, and human intervention.

## Core hypothesis

Task-blind project knowledge should measurably improve correctness, speed, or token cost on related work. At least one reproducible paired memory-on/memory-off pilot must demonstrate directional causal value before persistent memory is called successful.

## Fast-path fitness

Track fast-path success, reroute rate, governance overhead, and failures that should have been classified as deliberate. Initial overhead ceilings will be fixed during benchmark registration rather than selected to fit observed results.

## Evidence pack

A credible release includes benchmark definitions, raw results, token events, Git history, vault diffs, validation output, known limitations, and clean-environment reproduction steps.
