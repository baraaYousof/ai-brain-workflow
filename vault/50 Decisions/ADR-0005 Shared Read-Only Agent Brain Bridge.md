---
id: ADR-0005
kind: adr
scope: global
status: superseded
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-reviewed-conditional-go
superseded_by: "[[ADR-0007 CLI-First Agent Brain Access]]"
tags:
  - brain/decision
  - brain/runtime
  - brain/integration
related:
  - "[[Product Contract]]"
  - "[[Runtime Architecture]]"
  - "[[Memory Contract]]"
  - "[[Safety Contract]]"
---

# ADR-0005: Shared read-only agent brain bridge

> [!note] Superseded
> [[ADR-0007 CLI-First Agent Brain Access]] replaces the MCP transport and dependencies with a dependency-free local CLI. This note remains the historical record of the original bridge and its review.

## Context

Claude Code and Google Antigravity must use the same project-agnostic brain without copying the vault into every project, loading the vault wholesale, or gaining direct control over canonical memory. Google Antigravity supports workspace/global Skills and stdio MCP servers. Claude Code supports the same two integration primitives.

Provider-specific child-process adapters would duplicate prompt, authentication, and output contracts while coupling brain retrieval to model vendors. A generic filesystem MCP server would expose more vault content than a task needs and could reveal benchmark material.

## Decision

Expose one controller-owned, local stdio MCP server named `ai-dev-brain` and one portable skill shared by Claude Code and Google Antigravity.

The first bridge is read-only and has exactly three operations: report status, deterministically search a bounded eligible note surface, and read one bounded Markdown note returned by search. `Home.md` and templates are always public. Other candidate notes must declare global scope or carry a project identity authorized by MCP client workspace roots matching that project's registered repository. Parent workspaces do not authorize child repositories. Client roots are trusted assertions from a same-user local client: they provide cooperative least-context scoping, not authentication against a hostile client. Failure or absence of roots negotiation intentionally yields global-only context. The entire `30 Proposals/` and `80 Benchmarks/` trees, unmatched project notes, hidden paths, non-Markdown files, traversal paths, and linked-path escapes are structurally excluded.

Every success and failure result declares `authority: context-only` and `acceptance_effect: null`. Direct reads collapse missing, unauthorized, oversized, invalid-UTF-8, linked, and inaccessible candidate notes into `NOTE_NOT_AVAILABLE`, so project scope cannot be used as a note-existence oracle. Search and status skip malformed candidates and expose only an aggregate skipped-note count; exceeding the hard candidate-count limit still fails closed. The bridge has no acceptance, permission, execution, proposal-write, or canonical-memory-write operation. [[Memory Contract]] remains the only memory authority, and current source/tests remain authoritative for code-derived claims.

Use the official production-recommended MCP TypeScript SDK v1, pinned with its schema library and lockfile. Keep the dependency behind the MCP boundary so the planned v2 migration cannot alter vault access policy. The user authorized this integration before implementation; Claude Fable 5 adversarial review and closure are recorded below.

## Alternatives considered

- Provider-specific Claude and Gemini CLI adapters:
  - Benefit: direct model invocation from the controller.
  - Cost: duplicated vendor contracts, credentials, hosted-call costs, and no native Antigravity fit.
- Generic filesystem MCP access to the vault:
  - Benefit: almost no code.
  - Cost: excessive disclosure, no retrieval budget, and no structural benchmark exclusion.
- Copy the brain into every project:
  - Benefit: simple workspace access.
  - Cost: stale duplicates, project contamination, and higher retrieval cost.
- Add write-capable proposal or Curator tools now:
  - Benefit: earlier consolidation automation.
  - Cost: prematurely implements the deferred governance runtime and expands blast radius.

## Consequences

- Claude and Antigravity receive one consistent, minimal context interface across projects.
- A client receives project-specific context only for an exactly registered workspace or its subdirectory; clients without MCP root support receive global context only.
- Client authentication remains owned by each client; the bridge uses no provider credentials and performs no network access.
- The official SDK adds a pinned supply-chain surface that must be audited and upgraded deliberately.
- Retrieval quality is useful plumbing, not evidence of memory effectiveness or the final [[Code Layer Navigator]].
- Fable returned conditional go after a fresh closure pass; deterministic tests, not the advisor verdict, remain the implementation evidence.
- MCP root scoping limits accidental context, while host authentication and the local single-user boundary remain responsible for access control.
- Short-name alias behavior, handle-level race reduction, normalization-aware snippets, parsed-note caching, and paginated reads remain evidence-triggered hardening items. Hardlinks and concurrent path swaps by a process that can already write the vault are accepted risks of the local single-user boundary, not protections claimed by this bridge.

## Adversarial review

On 2026-07-19 Fable reviewed the committed bridge in a fresh, non-persistent session and returned **CONDITIONAL_GO** with no Critical or High finding. It identified two Medium defects: direct-read error differences exposed an existence oracle, and one malformed candidate could abort the full index. Both reproduced independently. The follow-up implementation unifies unavailable-note failures, skips and counts malformed index entries, limits direct-read project scanning to project registrations, and stamps error payloads with the same context-only authority fields.

A second fresh, non-persistent, tool-free Fable session received only the finding contracts, remediation diff, and decisive test claims. It marked both Mediums **CLOSED**, found no new Critical, High, or Medium issue, and returned **CONDITIONAL_GO** for Low observations only. The diff-only closure used one turn and about 15.9k context creation versus 21 turns and about 116k initial context creation in the full audit, validating the fresh task-local session rule in [[Product Contract]]. Follow-up deterministic tests pin identical serialized MCP failures for missing and unauthorized notes, plus unavailable-note handling for malformed frontmatter and directory-shaped Markdown paths; the shared policy also covers additional path-specific filesystem errors.

The full review raised six initial Low or assumption-level items. The proposed `fs.promises.realpath.native` remedy was not adopted because that API does not exist in the pinned Node runtime and the machine's 8.3 volume policy could not be checked without elevation. The follow-up closure raised only Low items: the duplicated error sets and narrow filesystem allowlist were hardened; parser failure is converted into an unavailable-note result; and the remaining same-user timing, local-writer race, retrieval-quality, cache, and continuation observations are recorded above without overstating them as verified defects.

## Reversal conditions

Replace or revise the bridge if the brain runtime provides an equally bounded native service, the stable MCP v2 SDK materially improves the dependency boundary, deterministic evidence shows the interface wastes tokens, or Fable identifies an unresolved Critical/High defect.
