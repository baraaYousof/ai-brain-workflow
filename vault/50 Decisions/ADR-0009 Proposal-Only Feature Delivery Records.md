---
id: ADR-0009
kind: adr
scope: global
status: accepted
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
tags:
  - brain/decision
  - brain/feature-delivery
  - brain/planning
related:
  - "[[North Star]]"
  - "[[Cognitive Loop]]"
  - "[[Evaluation Contract]]"
  - "[[Safety Contract]]"
  - "[[Runtime Architecture]]"
  - "[[Code Layer Navigator]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[ADR-0008 Proposal-Only Project Shaping]]"
---

# ADR-0009: Proposal-only feature delivery records

## Context

[[ADR-0008 Proposal-Only Project Shaping]] ends with a structurally planning-ready Specification containing stable `FEAT-NNN` features and mapped `AC-NNN` scenarios. The brain next needs a useful feature boundary: specification, tasks, execution reports, validation, bounded repair, project decisions, and a maintainable handoff. Building the production controller, executor swarm, Curator, or independent evidence authority now would bypass the benchmark gate in [[ADR-0004 Benchmark Harness Before Cognitive Runtime]]. Leaving feature work as unconstrained prose would instead recreate the context loss, repeated reasoning, repair loops, and unsupported completion claims that the [[North Star]] rejects.

The bounded solution must be project agnostic, local, provider neutral, easy to inspect in Obsidian, and honest about what a cooperative same-user record can establish. It must help Codex, Claude Code, and Google Antigravity coordinate with the same files without adding MCP, a daemon, a provider SDK, or runtime packages. It must also retain path, symbol, test, feature, and decision anchors for the future [[Code Layer Navigator]] without pretending that the code graph already exists.

## Decision

Add one dependency-free feature-work helper and one shared `deliver-software-feature` skill. This is a pre-runtime proposal recorder, not an executor, verifier, release controller, acceptance authority, or canonical-memory writer. It never opens the project repository, executes a planned command, launches an agent, transmits a critic packet, deploys, publishes, or promotes memory.

A feature may start only from a parent project whose project-shaping check reports `planning_ready_structural: true`. The helper extracts exactly one feature and its mapped acceptance scenarios from `30 Specification Draft.md`, normalizes that slice, and records its SHA-256. The whole Specification body hash is advisory: a change outside the selected slice warns, while selected-slice drift blocks further action until a human explicitly refreshes the source. Refresh returns the feature to `proposed`, preserves history, and invalidates earlier plan approval.

Each project workspace remains flat and receives only three new note roles:

- one shared `35 Project Decision Ledger.md`;
- `40 FEAT-NNN Contract.md` for source, scope, route, count budgets, behavior, anchors, decisions, lifecycle, and maintenance;
- `41 FEAT-NNN Delivery.md` for the task plan, issued nonces, and reported events.

The Contract's `feature_status` is the sole current-status authority. Legal states are `proposed`, `planned`, `in-delivery`, `blocked`, `handoff-declared`, and `abandoned`. Every change appends a dense, hash-chained transition, and structural checks require the chain-derived status to equal frontmatter. The deliberate route requires an independent current-plan review plus explicit human approval. A human also owns abandonment, selected material decision scopes, source refresh, and the maintenance-handoff declaration.

Scope classification is explicit. Security, privacy, migration, data-model, public-interface, dependency, permission, irreversible, multi-component, or architecture impact forces the deliberate route. A session agent may voluntarily choose deliberate but cannot force a flagged feature onto fast. High-risk tasks also block a fast plan. Work is serial-only; no parallel or swarm configuration exists in this slice.

Plans use dense `TASK-NNN` and `CHECK-NNN` records. Every source acceptance scenario needs both task coverage and a predeclared check, dependencies must be acyclic, intended paths must be portable, and task count must fit the recorded budget. A plan-surface hash covers the normalized Contract body before lifecycle history plus the canonical task plan. Later lifecycle and maintenance records do not invalidate it, while a source, scope, contract, or plan edit does.

Before one review, attempt, validation, or repair record, the helper issues one plan-bound, purpose-bound, actor-bound nonce. Attempt and validation nonces also bind the exact task or check snapshot, so a later plan revision cannot silently redefine an ID already referenced by history. Only one nonce may remain active, and it is consumed once. An unwanted action is hash-chain-recorded as void rather than deleted or disguised as execution. Review packets are complete, bounded, local, self-hashed, and require a separate user-consent and secret-review decision before external transmission. Each critic mission should use a fresh or cleared session. Critic output and dispositions remain advice; Critical and High dispositions require a human.

Attempt, validation, and repair entries are cooperative reports. They require a one-use helper nonce, full repository commit, bounded transcript tail, actor provenance, current plan hash, and explicit `reported_*` fields. The helper does not inspect the commit or transcript and never converts them into independent evidence. Token and elapsed-time observations are advisory. Attempts and repairs use count budgets; repair fingerprints are helper-computed from the task/check and normalized failure digest, repeats fail, and the route caps repairs at two for fast or three for deliberate. Caps are checked both when writing and when reopening the record.

A human may declare `handoff-declared` only after every task has a latest completed attempt report, every predeclared check has a latest passing validation report, no repair failure remains unresolved, no nonce remains active, and a maintenance record names ownership, extension points, invariants, known limits, follow-ups, code anchors, decision references, and rollback. "Latest" is evaluated only on the current approved plan hash; reports from a source slice or plan invalidated by refresh cannot satisfy a new handoff. The helper reports `handoff_declared_structural`, `all_validations_reported_passing`, and `semantic_quality_verified: false`; product acceptance, release, deployment, and the 98% benchmark claim remain outside its authority.

Project-local choices append to a hash-chained proposal ledger. Product, architecture, security, and migration scopes require a human. A ledger reference may point to a later canonical ADR, but the ledger never replaces the [[Memory Contract]] promotion path.

Generated project workspaces are ignored by this public repository by default because ideas, repository references, and transcript tails may be sensitive. Obsidian File Recovery or explicitly configured private version control provides recovery. Hash chains, count/head parity, create-only files, per-feature locks, one-use nonces, optimistic rewrite checks, and dense IDs detect ordinary collision, deletion, reordering, reuse, and stale-plan mistakes. They are cooperative safeguards, not protection against a same-user editor who deliberately recomputes every record.

## Consequences

- Agents can resume one feature from a small contract, plan, task, failure, or handoff slice instead of replaying a long conversation or loading the full vault.
- The same proposal format works across providers and software projects while source code and Git stay authoritative.
- Risky changes cannot structurally masquerade as fast work when a material flag is recorded.
- Predeclared checks, attempt limits, repair caps, and maintenance fields make common AI-slop failure modes visible before a release authority sees them.
- Code anchors preserve forward compatibility with path/symbol/test/feature/decision navigation, but no Code Layer Navigator freshness or existence claim is created.
- Serial-only work intentionally postpones swarm coordination until independent benchmark evidence shows that parallelism has net value.
- The workflow adds ceremony for each attempt and check; context slices and helper-generated records keep that cost bounded.
- Proposal reports remain weaker than independently isolated executor/judge evidence and must never be described otherwise.

## Adversarial review

A fresh, non-persistent, tool-free Claude Fable 5 mission reviewed the bounded design before implementation and returned **REVISE**, not STOP. Its required corrections were adopted: Contract-only status authority; explicit legal transitions and human gates; helper-computed plan/source hashes; route-forcing flags; serial-only operation; count rather than token/time enforcement; one-use nonces; append-only hash-chained events; write- and read-side repair caps; repeated-failure fingerprints; self-reported validation vocabulary; commit, actor, transcript, and nonce provenance; a maintenance handoff rather than another large note; and small retrieval slices.

The review also identified the limits honestly: same-user proposal files are cooperative rather than tamper-secure, path anchors are format-only until the Code Layer Navigator exists, and no reported exit code proves execution. The Fable session was discarded after this mission so the next critique can start with a fresh minimal context.

## Verification

- End-to-end tests cover fast delivery through human handoff and deliberate delivery through independent review and human plan approval.
- Adversarial tests cover illegal material dispositions, source drift and refresh, stale report invalidation, post-approval plan edits, historical task/check redefinition, literal untrusted text, missing transcript evidence, actor mismatch, nonce reuse and collision, concurrent action slots, action voiding, repeated repair fingerprints, multi-task validation repair, route repair caps, retroactive chain edits, malformed record arrays, decision authority, unsafe code anchors, unsupported parallel fields, stable CLI errors, and absence of executor/provider/network imports.
- The helper and CLI have no runtime dependency.
- The skill-package validator, vault/link/Base/Canvas validator, benchmark validator, complete unit suite, and in-app Obsidian checks remain required before release.

## Deferred decisions

- real project registration and governed promotion from shaping proposals
- isolated executor integration and independent validation-evidence ingestion
- product acceptance, release, deployment, and rollback execution
- Curator consolidation of feature lessons into canonical project or global memory
- Code Layer Navigator extraction, freshness, and change-impact packets
- measured selective swarms and conflict-safe parallel worktrees
- authenticated multi-user concurrency and stronger tamper resistance
- semantic plan scoring and held-out comparison of this workflow against a simpler baseline

## Reversal conditions

Revise this decision if nonce and event ceremony costs more tokens than it saves, users repeatedly bypass the records, proposal privacy defaults are insufficient, repair fingerprints block legitimate progress, route classification produces material misses, code anchors cannot migrate cleanly into the final Navigator, or held-out delivery experiments favor a smaller state surface.
