---
id: benchmark-protocol
kind: benchmark
scope: global
status: draft
confidence: 0.9
source_type: design-reviewed
verified_at: 2026-07-18
tags:
  - brain/benchmark
  - brain/evaluation
aliases:
  - Evaluation Protocol
related:
  - "[[Evaluation Contract]]"
  - "[[Existing Repository Pilot]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0006 External Deterministic Judge Authority]]"
  - "[[ADR-0012 Public Shakedown Judge Qualification]]"
  - "[[ADR-0015 Pinned Codex Tool Loop Integration Preflight]]"
---

# Benchmark Protocol

> [!warning] Draft registration, not a result
> The current executable manifest is an engineering shakedown. Its four prompts were used during retrieval calibration and can never count as held-out memory-effect evidence. No evidence runs count until a separate held-out manifest satisfies every freeze gate before run 1. Neither can support a 98% claim.

## Question

Does a uniformly generated, task-blind repository orientation map with deterministic retrieval change Codex's accepted-task outcomes or token use compared with the same run without that context?

The current DC-01 through DC-04 set answers only whether the harness and retrieval mechanics are usable. The mapper/retriever/config are hash-locked after that calibration. Evidence tasks must be authored afterward, and any change to the lock invalidates them.

## Primary endpoint

`accepted_task` is binary. Acceptance requires every task-specific deterministic judge, required repository check, and binary safety/scope gate to pass with no unresolved critical defect. A nearly passing task is not accepted.

The pilot reports raw per-task outcome grids. With four task clusters and three repetitions per condition, pooled inferential tests, confidence headlines, and percentage-improvement claims are prohibited.

## Conditions

- **A — control:** common run contract plus task prompt.
- **B — orientation memory:** byte-identical input and settings plus one bounded context block produced from the frozen orientation map by the frozen retrieval algorithm.

Condition B pays all of its model-token costs. The orientation map and lexical retrieval are initially deterministic and use no model tokens, but their wall time and artifact sizes are recorded. If model-assisted curation or retrieval is introduced later, its full raw cost is recorded and reported at amortization counts of 1, 12, and 100.

No human selects or edits per-task slices. Retrieval uses the task prompt as its logged query and emits ranked IDs, match reasons, relations, and content hashes.

## Snapshot and independence

Every attempt starts from the same frozen derived repository commit. The memory map is generated from that exact derived snapshot, after registered mutations are applied and before any task run. Outputs from one attempt never seed another attempt.

The task author does not curate the memory. The generator inventories all eligible files uniformly and stores paths, hashes, imports, exports, headings, and directory aggregates without source bodies or task-specific summaries.

## Isolation and network truth

> [!danger] Not implemented in the host adapter
> This section defines the freeze gate. The present child-process adapter does not enforce container isolation, controller/judge read barriers, or network filtering. All are explicitly false in the draft manifest and no current run is evidence-eligible.

The executor runs in a fresh ephemeral environment with only the target checkout writable and mounted. Controller registrations, judges, reference patches, vault files, other runs, and host secrets are absent.

A hosted Codex model requires network egress. The required policy is model-API-only egress, not a false network-deny claim. Dependencies are preinstalled in a read-only image layer.

## Judge integrity

Judges, generators, seeds or seed commitments, adversarial judge tests, and reference implementations are committed and hash-pinned before run 1. They are not written after observing agent output. They are materialized only after the executor exits into a clean judge worktree.

Before freezing, each judge must:

1. Fail the untouched derived base where the requested behavior is absent or defective.
2. Pass its reference implementation.
3. Reject representative trivial cheats, including hardcoded output, disabled tests, and scope-destructive patches.
4. Enforce byte-level contracts inside the same operating environment used for judging.

The implemented plumbing follows [[ADR-0006 External Deterministic Judge Authority]]: registration and scripts are canonical, committed, hash-pinned, and stored in a Git object database the target cannot resolve; every ordered check receives a fresh materialization of the verified patch; and timeout or output overflow is a task rejection while controller/process failure invalidates acceptance. Result schema v1 fixes evidence eligibility and the executor read-barrier claim to `false`.

[[ADR-0012 Public Shakedown Judge Qualification]] exercises this integrity boundary for DC-02 with one reference and three representative cheats. Its deterministic record proves only that this public calibration matrix behaved as registered on one machine. It does not populate the manifest's judge/reference fields, qualify DC-01/DC-03/DC-04, prove executor isolation, or count as held-out evidence.

[[ADR-0015 Pinned Codex Tool Loop Integration Preflight]] separately proves that actual pinned Codex 0.144.6 can traverse one scripted synthetic command-tool loop, exact patch capture, replay, and the external-judge plumbing inside an inspected Docker topology. That judge is deliberately `pipeline-compatibility-only`, and its record fixes `executor_read_barrier_enforced` and `evidence_eligible` to `false`. Codex runs with its inner sandbox disabled because observed Bubblewrap and legacy Landlock paths were incompatible with the capability-free executor; Docker is the sole enforcement layer. The fake upstream, synthetic credential, absent TLS path, dictated command, and public fixture make this a protocol capability check—not a task result, judge qualification, freeze-gate closure, quality claim, or manifest update.

## Attempt evidence

Every executor attempt is recorded before judging as a canonical, hash-addressed `unjudged-executor-attempt` bundle. The bundle references byte-verified raw JSONL, pre-capture Git status, and a binary patch relative to the registered base commit. It records the executor's final `HEAD` separately so executor-created commits cannot hide changes from the base comparison.

The capture step may use `git add --intent-to-add` inside the disposable executor worktree solely to include untracked, non-ignored files in `changes.patch`; the pre-mutation porcelain status is retained. No assistant prose, executor status field, clean working tree, or commit message is acceptance evidence. The hash-pinned attempt schema requires both `accepted_task` and `judge` to be `null` until the separate judge phase.

Before judging, patch replay must independently verify the attempt bundle, apply the registered patch to a new clean worktree at the same base, and regenerate a byte-identical binary patch. The hash-pinned replay record captures post-apply status, exact patch identity, and successful disposal while keeping acceptance null. Replay failure invalidates the attempt infrastructure; replay success still says nothing about task correctness.

## Schedule and drift

The proposed held-out pilot uses three paired repetitions for each of four tasks. A-first and B-first blocks are balanced and interleaved only to reduce time-correlated hosted-model drift; fresh environments mean no carryover effect is claimed. Model response IDs and any provider-version signal are recorded. A mid-pilot provider change invalidates affected pairs.

## Token and cost accounting

Preserve the complete usage object exactly as emitted, including any categories added by a future CLI. A completed run under the pinned CLI must expose `input_tokens`, `cached_input_tokens`, `output_tokens`, and `reasoning_output_tokens`; extra fields are retained and named. Do not combine fields or enforce an overlap relationship until the installed CLI/model contract confirms their semantics. Failed and timed-out attempts retain emitted usage and record missing usage as missing, never zero. Report cache-priced and fresh categories separately only after that contract is pinned.

Report model tokens per attempt and acceptance jointly. Effective tokens per accepted task is descriptive only because the denominator is outcome-dependent. Dollar cost uses an official price schedule captured and hash-pinned on the execution date; cached input is never assumed free.

## Freeze gate

The machine-readable source is `benchmark/manifest.json`. It remains `draft` until:

- calibration uses only unregistered throwaway tasks;
- prompts, mutation, derived commit, orientation map, retrieval config and packets are hashed;
- judges, adversarial judge probes, and references are committed and hashed;
- model settings, budgets, repair and critic allowances, container digest, egress policy, and price schedule are fixed;
- the absolute native Codex executable passes version and binary-hash preflight;
- the executor output schema and raw JSONL evidence contract are hash-pinned;
- the unjudged attempt schema, canonical serializer, Git patch capture, and artifact verifier are frozen;
- clean-worktree patch replay reproduces the exact binary patch and remains explicitly unjudged;
- judge registration/result schemas and the complete ordered external-authority verifier are hash-pinned;
- isolation probes prove the executor cannot read controller assets;
- the manifest and controller commit are frozen before run 1.

The greenfield pilot and later 50-task certification suite are separate registrations. Passing this directional pilot is evidence to continue building, not certification.
