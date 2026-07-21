---
id: ADR-0004
kind: adr
scope: global
status: accepted
date: 2026-07-18
decision_owner: user-and-architect
tags:
  - brain/decision
  - brain/benchmark
  - brain/runtime
supersedes: []
related:
  - "[[Benchmark Protocol]]"
  - "[[Runtime Architecture]]"
  - "[[Evaluation Contract]]"
---

# ADR-0004: Benchmark harness before cognitive runtime

## Context

The full brain requires state management, retrieval, curation, safety policy, instrumentation, code navigation, and later orchestration. Building all of those before testing whether project memory creates causal value would spend time and tokens while making the first experiment harder to interpret.

Claude Fable 5's adversarial review identified the proposed extended runtime as overbuilt for a 24-run directional pilot. The criticism is recorded in [[Fable Review 2026-07-18]].

## Decision

Implement the smallest isolated benchmark harness first: manifest validation, uniform repository orientation, deterministic retrieval, Codex event capture, token accounting, clean-worktree judging, and evidence packaging.

Do not implement the Curator, full cognitive state machine, swarm routing, or final [[Code Layer Navigator]] merely to run the pilot. Preserve their contracts in [[Runtime Architecture]] and implement them only after the pilot justifies continuing.

## Alternatives considered

- Build the complete runtime first:
  - Benefit: more product surface appears sooner.
  - Cost: higher token cost, more failure modes, and a confounded first memory experiment.
- Run informal tasks without a harness:
  - Benefit: fastest apparent progress.
  - Cost: no credible causal or quality evidence.

## Consequences

- The first code is narrow but directly reusable by the later Codex adapter and instrumentation layer.
- The pilot cannot demonstrate the complete brain product.
- Production runtime work remains clearly specified rather than forgotten.
- The code graph requirement remains mandatory but its pilot precursor is not mislabeled as the final subsystem.

## Reversal conditions

Revisit sequencing only if the pilot cannot be executed without a specific production-runtime primitive and that primitive cannot be isolated behind a minimal interface.
