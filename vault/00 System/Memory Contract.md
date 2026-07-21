---
id: system-memory-contract
kind: contract
scope: global
status: active
confidence: 0.9
source_type: design-reviewed
verified_at: 2026-07-18
tags:
  - brain/system
  - brain/contract
aliases:
  - Canonical Memory Policy
---

# Memory Contract

This note is the canonical policy for storing, retrieving, promoting, invalidating, and archiving brain memory.

## Memory classes

| Class | Purpose | Canonical location |
|---|---|---|
| Working | Current task state and context packet | Runtime state outside the vault |
| Episodic | What occurred during a verified run | `40 Memories/Episodic/` |
| Semantic | Validated facts, constraints, and reusable knowledge | `40 Memories/Semantic/` |
| Procedural | Reusable methods and learned workflows | `40 Memories/Procedural/` or a promoted skill |
| Decision | Durable choice, alternatives, and consequences | `50 Decisions/` as an ADR only |
| Derived artifact | Regenerable fact derived from code or another source | Subsystem-owned path under this contract |

Decisions are not duplicated as decision memories. A semantic memory may link to an ADR, but the ADR remains canonical.

## Scopes

- **Global:** reusable across unrelated projects.
- **Project:** true only within one registered repository or product.
- **Feature:** bounded to a feature contract.
- **Task:** temporary until consolidated or archived.

Project knowledge is never promoted globally merely because it was useful once.

## Proposal and curator ownership

Ordinary agents write proposals to `30 Proposals/`. They do not write canonical memory directly.

The **Curator** is a runtime-controlled operation with exclusive write ownership over canonical memory. It may use deterministic validation and model-assisted semantic review, but the runtime performs the final write under a single-writer lock. Conflicts, low-confidence global promotion, and policy changes require human approval.

Every curator action records:

- Proposal ID and source agent/run
- Validation evidence
- Decision: accept, revise, merge, quarantine, or reject
- Canonical note affected
- Timestamp and resulting content hash

## Canonical memory fields

Every canonical memory includes:

- Stable `id`, `kind`, `scope`, `status`, and `confidence`
- `source_type`, source references, and `verified_at`
- Project or feature identity when scoped
- Typed relations where applicable
- Staleness policy
- Git commit and file/symbol anchors when the claim is derived from code

Git anchors are conditionally required. User-confirmed goals, policies, and bootstrap contracts can use `source_type: user-confirmed` or `design-reviewed` without a commit. Code-derived claims must never use this exemption.

## Typed neural links

Supported relations are stored as frontmatter link lists:

- `supports`
- `contradicts`
- `depends_on`
- `derived_from`
- `supersedes`
- `related`
- `implemented_by`
- `verified_by`

Links are useful only when operations follow them. Retrieval initially expands no more than one relation hop and expands further only when the task remains uncertain.

## Promotion rules

A proposal can become active memory only when:

1. Its claim is precise and scoped.
2. Its source and evidence are available.
3. Contradictions have been checked.
4. The confidence matches the evidence.
5. Its expected future value exceeds retrieval and maintenance cost.
6. Any code-derived claim has reproducible anchors.

Raw conversation is not canonical memory. It may remain episodic evidence until distilled.

## Retrieval contract

Retrieval runs in this order:

1. Reject quarantined, superseded, invalid, or unauthorized notes.
2. Check project scope and code-anchor freshness.
3. Rank by task relevance, project proximity, confidence, recency, and demonstrated reuse.
4. Deduplicate overlapping claims and preserve contradictory evidence.
5. Build the smallest context packet within the assigned token budget.
6. Expand links on demand rather than loading neighborhoods eagerly.
7. Record which retrieved memories affected the final work.

Project memory outranks global memory when both apply, but it cannot silently overwrite it.

## Staleness and invalidation

Code-derived artifacts carry repository identity, commit, relevant paths or symbols, and content fingerprints. Retrieval checks those anchors cheaply:

- Unchanged anchors remain eligible.
- Changed anchors mark the artifact `stale` until regenerated or reverified.
- Contradicted claims become `quarantined`.
- Superseded notes remain traceable but inactive.

The same derived-artifact contract governs future [[Code Layer Navigator]] nodes, code summaries, dependency maps, and test mappings.

## Forgetting

Forgetting means lowering activation, compressing, or archiving—not silently deleting history. Low-use episodic detail can be archived after its durable lessons are consolidated. Legal, privacy, or explicit user deletion is handled as a separate governed operation.

## Concurrency

Canonical memory has one writer. Parallel workers can create independent proposals, but the Curator serializes promotion, detects conflicts, and produces one auditable memory delta.
