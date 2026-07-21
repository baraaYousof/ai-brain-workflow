---
id: architecture-runtime
kind: architecture
scope: global
status: planned
confidence: 0.85
source_type: design-reviewed
verified_at: 2026-07-18
tags:
  - brain/architecture
  - brain/runtime
aliases:
  - Brain Runtime
related:
  - "[[Benchmark Protocol]]"
  - "[[Safety Contract]]"
  - "[[Memory Contract]]"
  - "[[ADR-0005 Shared Read-Only Agent Brain Bridge]]"
  - "[[ADR-0007 CLI-First Agent Brain Access]]"
  - "[[ADR-0008 Proposal-Only Project Shaping]]"
  - "[[ADR-0009 Proposal-Only Feature Delivery Records]]"
  - "[[ADR-0010 Deterministic Code Navigator Lifecycle]]"
  - "[[ADR-0011 Executor Isolation Capability Preflight]]"
  - "[[ADR-0012 Public Shakedown Judge Qualification]]"
  - "[[ADR-0013 Offline Model Gateway Capability Preflight]]"
  - "[[ADR-0014 Pinned Codex Gateway Capability Preflight]]"
  - "[[ADR-0015 Pinned Codex Tool Loop Integration Preflight]]"
  - "[[ADR-0017 Public Core and Private Vault Separation]]"
  - "[[ADR-0006 External Deterministic Judge Authority]]"
---

# Runtime Architecture

## Decision boundary

The product runtime remains the target, but it is not the first implementation slice. [[ADR-0004 Benchmark Harness Before Cognitive Runtime]] requires a minimal experiment harness first so the project can test its core memory hypothesis before building governance machinery around an unproven effect.

## Two security planes

```text
Controller plane                         Executor plane
----------------                         --------------
registration and policy                  one target checkout
task prompt assembly        ------->     Codex CLI process
orientation map/retrieval                 repository tools and tests
event and token capture      <-------     structured events and final output
judge and reference assets                no vault/controller/judge access
vault proposals and Curator
```

At benchmark freeze, the target agent will be able to write only its disposable worktree. It will not be able to read or write the vault, controller ledger, approval state, judges, registrations, or reference implementations. A hosted model run requires network access, so the frozen benchmark must enforce egress only to the model API and must not claim to be network-free.

> [!danger] Freeze target, not current host behavior
> The initial child-process adapter does **not** enforce this isolation. `workspace-write` limits writes but is not a host read barrier; local Codex authentication roots remain readable; and model-API-only egress is not enforced yet. The machine-readable manifest records all four isolation properties as `false`. Evidence execution remains blocked until a disposable executor container and deterministic isolation probes turn them true.

## Read-only agent context CLI

Codex, Claude Code, and Google Antigravity use one dependency-free local CLI through a shared skill. This is a controller-side context surface, not an executor adapter, judge, Curator, or benchmark condition. Its normal `context` command retrieves one bounded packet; `status`, `search`, and `read` are diagnostics or narrow follow-ups. Project context requires the requested workspace's canonical path or normalized Git remote to match the identity registered by the project note. These locally asserted identities provide cooperative least-context scoping, not authentication against a hostile process. A scope miss intentionally degrades to global and template context. The CLI structurally excludes proposals, the complete benchmark tree, and unmatched projects, and it exposes no write operation.

## Raw core and personal vault

[[ADR-0017 Public Core and Private Vault Separation]] makes the executable checkout and daily memory vault separate Git repositories. Raw core owns code, skills, shared contracts, templates, and public-safe evidence. The private vault owns personal proposals, memories, project state, generated projections, and operator history. `AI_BRAIN_HOME` selects raw core and `AI_BRAIN_VAULT` selects the private vault, so agents can open a software repository anywhere without copying Brain code into it.

Shared vault changes move in one direction through a small dependency-free synchronizer. It reads only regular vault files from the committed core `HEAD`, previews before writing, updates only those shared paths, and never enumerates or deletes personal-only files. Core deletions are intentionally not propagated automatically. It is a distribution mechanism, not a Curator, promotion path, bidirectional merge, acceptance gate, or benchmark condition.

## Public skill workbench

[[ADR-0016 Public Brain Skill Workbench]] adds an explicit `brain` opening skill above the existing CLIs. Opening runs only canonical status, proposal repository resolution, and Code Layer Navigator status. It can explain and route work, but it cannot initialize a graph, mutate a proposal, launch an agent, choose an ambiguous project, or begin implementation.

Proposal resume remains a separate authority surface. `project-draft.mjs resolve --repo <path>` reads a bounded proposal-project index and returns only canonical repository matches with `proposal-orientation-only` authority. It does not make `30 Proposals/` visible to ordinary Brain search or context retrieval. Specialized skills reuse existing Architecture, Specification, feature, decision, validation, and maintenance records instead of adding a parallel state machine.

Every success or failure result is labeled context-only with no acceptance effect; enforcement still comes from the surrounding workflow and tests. Direct reads do not distinguish unavailable notes from project-scope misses. Retrieval skips malformed candidate notes, exposes only an aggregate degraded-index count, and still hard-fails when the configured maximum candidate count is exceeded. Complete output and note slices are bounded in UTF-8 bytes. Agents must verify code-derived claims against the active repository and use [[Memory Contract]] for future proposal/promotion workflows. [[ADR-0007 CLI-First Agent Brain Access]] supersedes the historical MCP transport in [[ADR-0005 Shared Read-Only Agent Brain Bridge]].

## Pre-runtime project-shaping proposals

[[ADR-0008 Proposal-Only Project Shaping]] adds a separate checkout-local helper for the path from vague idea to clarified Intake, Architecture, Engineering Constitution, critical review, and structurally planning-ready Specification. [[ADR-0019 Separate Task Records and Engineering Constitution]] extends the shaping boundary with an exact project stack, repository layout, reviewer entrypoints, commands, and dense engineering rules. [[ADR-0020 Phase-Isolated Project Shaping]] makes each shaping phase resumable in a fresh conversation through one exact self-hashed packet and a deterministic source fingerprint, removing unrelated transcript replay without summaries or weaker gates. The helper writes only isolated notes under `30 Proposals/Projects`, while the ordinary context CLI continues to exclude that entire tree. Intake is the hub and only lifecycle-status authority. Review packets are local, bounded, normalized, and self-hashed; external transmission requires an explicit human decision. Critic findings retain verbatim provenance, but critic verdicts have no acceptance effect.

This utility is deliberately outside the production cognitive controller. It has no executor, Curator, transition engine, canonical promotion, feature execution, swarm, semantic verifier, or benchmark authority. Its final gate asserts structure only and remains `semantic_quality_verified: false`. It therefore supplies useful project intake without bypassing the Phase 0 evidence gate below.

## Pre-runtime feature delivery records

[[ADR-0009 Proposal-Only Feature Delivery Records]] adds a second bounded helper after project shaping. [[ADR-0019 Separate Task Records and Engineering Constitution]] supersedes its combined Delivery-note layout while preserving its authority limits: each complete task is now an immutable note hash-bound through a canonical manifest, each task cites exact Specification and frozen Constitution clauses, and the HOW plan, Execution, Verification, and Maintenance records are separate. Execution and Verification share one globally ordered evidence chain whose authoritative head is in the Contract. The enforced completion path adds a fresh review bound to the tested evidence head before the human maintenance handoff. Format-only anchors remain claims that require repository inspection through [[Code Layer Navigator]] and source.

This helper still sits outside the production controller. It does not open the project repository, execute commands, launch agents, transmit review packets, ingest independent judge evidence, accept a task, release a product, or write canonical memory. Its attempt and validation entries are explicitly self-reported, and its check always preserves `semantic_quality_verified: false`. The Phase 0 evidence and isolation gate therefore remains unchanged.

## Pre-runtime Code Layer Navigator v1

[[ADR-0010 Deterministic Code Navigator Lifecycle]] implements a separate local derived-navigation surface without modifying the locked benchmark orientation map. Explicit `init` builds one fully validated immutable generation; `refresh` uses a cheap stat probe, full content verification after drift, content-addressed extraction-unit reuse, complete relation re-derivation, and old-or-new pointer publication. Trusted search, neighbors, heuristic impact, and explicit-seed context packets fail closed on stale or unverifiable source state.

The v1 extractor is deliberately syntactic: JavaScript/TypeScript module imports, bounded export metadata, package entrypoints, file/directory containment, and labeled test heuristics. It does not execute Git or repository code, emit source bodies, build calls or types, accept work, or write canonical memory. Raw state remains outside Obsidian indexing; human projection is explicit, bounded, ignored by public Git, and still derived. The benchmark and production-runtime gates therefore remain unchanged.

## Executor isolation capability preflight

[[ADR-0011 Executor Isolation Capability Preflight]] adds an offline Docker capability probe before a real containerized executor. Its controller creates an empty target, builds a digest-pinned purpose-owned image, creates a container with a closed target-only profile, verifies the complete inspect result before start, validates nonce-bound probe and host artifacts, verifies the configuration again after exit, and fails closed on cleanup. A deliberate extra-mount negative control must be rejected before execution.

This preflight produces dated machine-capability evidence only. It does not launch Codex, carry an attempt ID, enforce model-API-only egress, protect a hosted-model credential, change the manifest, satisfy the judge's read-barrier assertion, or make evidence eligible. The Docker daemon and host remain trusted. Its tested builders and inspectors may be reused only after a separate authenticated-executor design binds equivalent isolation evidence to every attempt.

## Offline model-gateway capability preflight

[[ADR-0013 Offline Model Gateway Capability Preflight]] adds a second, independent capability experiment for the network and credential-brokering topology. A purpose-owned executor probe, dual-homed gateway, and fake upstream run on two fresh internal bridges with fixed controller-derived addresses. The synthetic long credential reaches only gateway and fake upstream through read-only files; the executor receives only a bounded one-run token. Exact inspect-before-start, active bridge membership, protocol abuse and replay controls, allowlist-constructed forwarding, artifact secret scans, inspect-after-exit, and cleanup absence are recorded.

This does not run Codex, contact a provider, exercise TLS or streaming, use a real credential, prove general model-API-only egress, carry a benchmark attempt ID, or make evidence eligible. It retires a topology uncertainty only: on the recorded host, this controller can keep synthetic long credential bytes out of executor configuration and persisted artifacts while mediating one offline request. A real authenticated executor remains a later separately authorized and measured gate.

## Pinned Codex gateway capability preflight

[[ADR-0014 Pinned Codex Gateway Capability Preflight]] adds a separate actual-CLI experiment without widening the authority of ADR-0013. An explicitly fetched and integrity-verified Linux Codex package is staged into a network-disabled executor build; its embedded binary hash and `codex-cli 0.144.6` version are then rechecked with networking disabled. Runtime uses the same two internal bridges, an SSE-capable synthetic upstream, a disposable token exposed through command-backed auth, and a fresh tmpfs Codex home. No host configuration, authentication root, provider key, vault, controller asset, judge, or reference is mounted.

The controller requires real Codex JSONL, an exact nonce-bound final message and usage, one accepted Responses request, the helper invocation count, raw Docker and service evidence, inspect-before-start and inspect-after-exit, artifact secret scans, and verified cleanup. Tampered-package and long-credential controls fail before service start; a wrong-token run may exercise real Codex retries but must reserve nothing and reach the upstream zero times.

This proves only a dated synthetic Codex-through-gateway capability. Hosted authentication, real credential handling, provider TLS, general model-only egress, arbitrary tools, per-attempt production isolation, benchmark eligibility, product acceptance, and the 98% target remain false. The next runtime gate must bind equivalent isolation, prompt, context, worktree, patch, and external-judge facts to every real attempt.

## Pinned Codex tool-loop integration preflight

[[ADR-0015 Pinned Codex Tool Loop Integration Preflight]] closes one additional protocol gap without widening the benchmark boundary. A stateful fake Responses upstream emits one Responses Lite `custom_tool_call` named `exec`; its exact JavaScript invokes Codex's nested `exec_command` runtime. Actual pinned Codex 0.144.6 runs the command in the target-only Docker workspace, returns a worktree-witness-bound tool output in the matching second request, receives the nonce-bound final message, and produces the exact registered patch. Independent gateway and upstream transcript hashes, pristine Git-metadata comparison, root-entry and workspace-size checks, unjudged attempt capture, byte-identical replay, a precommitted external judge, secret scans, and cleanup are verified before the machine-local canonical detached-hash record is written.

Live diagnostics established an important boundary. Nested Bubblewrap could not create its user namespace inside the capability-free executor, while Codex's legacy Landlock path rejected the permission profile that requires direct runtime enforcement. The proof keeps the stronger inspected outer profile and runs Codex with `--sandbox danger-full-access`; Docker is therefore the sole enforcement layer, not defense in depth. The upstream dictated the command, and the judge is `pipeline-compatibility-only` with `executor_read_barrier_enforced: false`.

This is integration-capability evidence only. It uses a fake upstream, synthetic credentials and usage, no provider TLS, and no hosted model work. It proves neither autonomous task solving nor arbitrary tools, general model-only egress, production isolation, benchmark eligibility, semantic quality, product acceptance, or the 98% target. A real-attempt runtime must replace these synthetic boundaries and bind equivalent evidence to every attempt.

## Phase 0 — minimal causal harness

The first executable slice contains only what the paired pilot needs:

1. Validate a draft or frozen benchmark manifest.
2. Build a uniform task-blind repository orientation map from the exact evaluated snapshot.
3. Retrieve a bounded context packet with a frozen deterministic algorithm and record every rank, relation, and hash.
4. Start Codex with explicit executable arguments, working directory, sandbox, model settings, output schema, wall budget, and repair cap.
5. Capture raw JSONL events, raw usage fields, wall time, exit state, and Git diff without interpreting assistant prose as success.
6. Apply the resulting patch to a clean controller-owned judge worktree after the executor exits.
7. Run precommitted judges and emit an immutable evidence bundle.

The benchmark controller is not mounted into the executor container. Judge assets are committed and hash-pinned before run 1 but absent from the executor filesystem.

## Phase 1 — single-agent product walking skeleton

Only after pilot evidence supports continuing, add:

- run state and transition validation;
- safety and approval broker;
- read-only vault retrieval;
- executor-to-controller memory proposals;
- single-writer Curator promotion and invalidation;
- project lifecycle from vague idea through architecture, specification, feature work, verification, and maintenance.

The first state set remains intentionally explicit: `CAPTURED`, `TRIAGED`, `PREFLIGHTED`, `ROUTED`, `FRAMED`, `VERIFICATION_READY`, `PLANNED`, `REVIEWED`, `EXECUTING`, `VERIFYING`, `REPAIRING`, `ACCEPTED`, `CONSOLIDATING`, and `COMPLETED`, plus `WAITING_USER`, `REPLANNING`, `REFRAMING`, `BUDGET_EXHAUSTED`, `FAILED`, and `CANCELLED`.

## Phase 2 — measured expansion

Expand [[Code Layer Navigator]] v1 into the measured production, multi-language, symbol-aware successor to the pilot orientation map only after held-out evidence. Add selective agent swarms only when subtasks are independent, worktrees do not conflict, verification can merge results, and measured coordination cost is lower than serial execution.

## Codex adapter contract

The initial adapter uses the installed Codex CLI as a child process, never a shell-composed command. The planned invocation is equivalent to:

```text
codex --ask-for-approval never --model <model>
  --sandbox workspace-write --cd <worktree>
  --strict-config --config model_reasoning_effort=<effort>
  exec --json --ephemeral --ignore-user-config --ignore-rules
  --output-schema <schema> -
```

The prompt is written to stdin so it is not exposed in the process argument list. Approval, sandbox, working directory, strict config, model, and reasoning effort are global Codex options and therefore appear before `exec` in the pinned CLI's argv contract.

Before each attempt the controller resolves an absolute native executable, records and checks its `codex-cli` version and binary SHA-256, confines real paths to declared roots, refuses a pre-existing raw-event destination, and ignores ambient user/project exec-policy rules. Removing API keys from the child environment prevents accidental variable inheritance, but it is not credential isolation: `HOME`, `USERPROFILE`, `APPDATA`, and `CODEX_HOME` remain available so local Codex authentication can work.

The controller preserves the complete raw usage object, lists unknown token fields, and records semantic anomalies without silently deriving totals. A completed turn must contain the four fields emitted by the pinned CLI, but extra categories are retained. Failed or timed-out attempts keep any usage that was actually emitted and explicitly retain `null` when it was not; missing usage must never be silently treated as zero.

The model's final JSON is independently validated against the hash-pinned executor-result contract. Its `completed`, `blocked`, or `failed` value is an executor self-report only. It cannot set `accepted_task`; only the external, precommitted judge can do that.

Raw stdout JSONL is written byte-for-byte to a controller-owned, create-only file and hashed. That restricted forensic ledger may contain source or model content. A separately redacted derivative—not the raw ledger—is the artifact eligible for sharing.

## Single-attempt evidence contract

The controller provisions each attempt as a detached Git worktree at the exact registered base commit and verifies that the initial checkout is clean. After the executor exits, it records porcelain-v2 status before capture mutates the index, uses intent-to-add only to expose untracked non-ignored files, and emits a full-index binary patch relative to the registered base—not merely the executor's final `HEAD`. This preserves executor-created commits, staged and unstaged edits, deletions, binary changes, and untracked source files in one uninterpreted patch.

Each evidence directory is create-only and contains:

- byte-exact `events.jsonl` from the Codex adapter;
- NUL-delimited `worktree-status.porcelain-v2.z` from before intent-to-add;
- `changes.patch`, produced with external diff and text conversion disabled;
- canonical `attempt.json`, containing invocation, raw usage, timing, executor self-report, artifact hashes, and base/final Git commits;
- `attempt.sha256`, covering the exact canonical manifest bytes.

The registered attempt schema forces `accepted_task` and `judge` to remain `null`. This bundle proves what the executor process and disposable worktree emitted; it does not prove correctness.

Before judging, the controller verifies the entire attempt bundle, provisions a second clean worktree at the same base, applies `changes.patch` with `git apply --index`, recaptures the base-relative binary diff, and requires byte-for-byte patch identity. It then disposes the replay worktree and writes a create-only, hash-addressed replay record whose acceptance fields also remain null. This proves capture/replay fidelity—including binary files—without treating replay success as product correctness. The separate judge phase may proceed only from that verified attempt and replay.

A failed or interrupted replay may leave its create-only `replay/` artifacts for forensics. The controller must invalidate that attempt ID and start a new attempt; it must never delete or overwrite the failed evidence to make a retry appear clean.

## External deterministic judge vertical

The reusable judge path in [[ADR-0006 External Deterministic Judge Authority]] is implemented. It provisions hash-pinned judge assets from a controller Git object database that is disjoint from and unreachable through the target repository, rematerializes the verified attempt into a fresh target worktree for every ordered check, bounds process time and output, and emits a create-only result whose acceptance can be set only by those checks. Verification reopens the committed registration and scripts and requires complete ordered coverage, exact artifacts, consistent outcome taxonomy, and source/cleanup integrity.

[[ADR-0012 Public Shakedown Judge Qualification]] adds the first real public calibration package for DC-02. A dependency-free qualifier verifies byte-pinned judge, reference, and cheat assets; builds a deterministic machine-bound controller in a disjoint Git object database; runs base/reference/cheat variants in fresh worktrees; and emits a create-only record only after complete cleanup. The record is structurally qualification-only and cannot mutate the benchmark manifest.

This is not yet an isolation boundary. Result contract v1 fixes evidence eligibility and the executor read-barrier assertion to `false`; target code executed by a local judge may still read host resources. DC-02's public reference and cheats are permanently calibration-only and must never reach an evidence executor. The remaining shakedown judges, held-out tasks, private controller assets, and every evidence freeze gate remain open.

## Reproducibility and failure

- Inject clocks, IDs, process runners, and filesystem roots in tests.
- Validate all resolved paths remain inside their declared roots.
- Remove secrets from child environments and redact evidence before persistence.
- Distinguish environment-variable minimization from real filesystem, credential, and network isolation.
- Terminate the entire child process tree on cancellation or timeout.
- Preserve timeout classification even when termination cuts a JSONL record in half.
- Record model response IDs and provider version signals because a hosted model cannot actually be frozen.
- Treat a changed model version, failed isolation probe, or judge integrity failure as an invalid run, not a failed coding task.
