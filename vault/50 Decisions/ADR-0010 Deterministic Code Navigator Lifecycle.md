---
id: ADR-0010
kind: adr
scope: global
status: accepted
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
tags:
  - brain/decision
  - brain/code-graph
  - brain/retrieval
related:
  - "[[North Star]]"
  - "[[Memory Contract]]"
  - "[[Safety Contract]]"
  - "[[Code Layer Navigator]]"
  - "[[ADR-0003 Code Graphs Are Derived Artifacts]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[ADR-0007 CLI-First Agent Brain Access]]"
---

# ADR-0010: Deterministic Code Navigator lifecycle

## Context

Agents repeatedly spend tokens rediscovering file roles, module imports, reverse dependencies, tests, and likely change surfaces. The locked benchmark orientation map is deliberately task-blind and narrow; modifying it would contaminate future held-out evidence. The final [[Code Layer Navigator]] still needs a useful first vertical with real initialization and refresh, but a dependency-free text extractor cannot honestly claim type semantics, calls, data flow, or complete language support.

The graph may expose proprietary paths and identifiers. Putting raw artifacts inside the Obsidian-indexed tree would also make plugins and vault sync an unintended data-sharing surface. A Git command is not safe merely because its arguments are fixed: repository configuration can invoke helpers such as a filesystem monitor. The new subsystem therefore needs an independent lifecycle, privacy boundary, and evidence vocabulary.

## Decision

Implement a dependency-free, local Code Layer Navigator v1 under a new `src/navigator/` subsystem without changing the locked benchmark orientation implementation. `scripts/code-nav.mjs` exposes `init`, `refresh`, `status`, `search`, `neighbors`, `impact`, `context`, `project`, `recover`, `unlock`, and confirmed `reset`. The companion `navigate-codebase` skill gives Codex, Claude Code, and Google Antigravity one provider-neutral procedure without MCP, a daemon, a provider SDK, or network access.

Raw state defaults to ignored `<brain-root>/.derived/code-nav/`, outside the Obsidian vault. A registry binds a path-derived repository id to the canonical real path and filesystem identity. Each repository owns immutable `gen-N` directories and a small mutable current pointer. Generation publication writes and verifies a fresh staging directory, renames it to a new generation, then replaces the pointer with bounded retry for transient Windows rename failures. The durability claim is old-or-new pointer state, never a partial current generation; an unpointed complete generation requires explicit recovery.

`init` is create-only. It inventories a deterministic eligible-file surface, skips linked/special/secret-prone paths, enforces repository and per-file bounds, fingerprints every eligible file, extracts conservative units, fully derives the graph, validates all IDs, edges, counts, paths, and hashes, and publishes generation 1. A writer lock uses atomic directory creation and is never auto-stolen.

Freshness uses two separate domains. An immutable content digest over sorted path and file-hash pairs lives in the manifest. A volatile stat digest over sorted path, size, and integer-millisecond mtime triples lives only in the pointer. A normal query trusts a stat match; `--verify` performs full content hashing. This intentionally documents the cheap probe's same-path, same-size, same-mtime gap. Stale or unverifiable trusted queries fail without a payload. `--allow-stale` is diagnostic and explicitly untrusted.

`refresh` performs no write on a stat match. After stat drift, equal content produces no generation and only repairs the pointer's volatile digest. Real content drift reuses content-addressed extraction units, re-extracts changed units, then fully re-derives all resolution, reverse, test, directory, and entrypoint relations before complete candidate validation. Rename is delete plus add; a unique equal-content pair is receipt metadata only. `refresh --verify` forces this content path.

Artifacts use sorted-key canonical JSON, UTF-8, LF, safe integers, and domain-separated SHA-256. The pointer holds the manifest hash; the manifest holds units and graph hashes; no artifact hashes itself. Readers are lock-free against immutable generations. Recovery validates generations newest-first and repoints with a deliberately stale pointer until refresh proves the live source.

V1 graph nodes are repository, directory, file, and dependency records. It extracts JavaScript/TypeScript module syntax with a comment/string/regex-aware precision-first scanner: ESM imports and re-exports, literal CommonJS `require()`, and string-literal dynamic imports. It never runs Git, source code, package hooks, build tools, or repository commands. HEAD is read textually, with strict byte and reference-path bounds, as advisory provenance only.

Resolved, external, and unresolved import relations remain separately labeled. Package entrypoints come only from bounded field-picked JSON data. Test relations distinguish import-based and filename-heuristic mappings. Other eligible languages remain file-level. Symbol nodes, signatures, doc summaries, calls, types, tsconfig aliases, generated-from edges, relevance models, and cross-repository relations are deferred.

Machine queries return the smallest deterministic path-seeded neighborhood within hard count and byte caps. Packets bind repository, generation, manifest, request, and payload hashes and always declare `authority: derived-navigation-only`, `acceptance_effect: null`, truncation, freshness, and an untrusted-repository-data warning. Impact is labeled heuristic and non-exhaustive. Packets contain no source bodies.

Obsidian projection is opt-in. It writes only ignored, regenerable repository/module notes and a bounded Canvas under `70 Derived/Code/`, plus one shared Code Modules Base. Projection strings are human-sanitized, Markdown code-wrapped, and filenames are ASCII-slugged. Human intent remains outside the generated tree.

## Adversarial review

A fresh, non-persistent, tool-free Claude Fable 5 mission reviewed the complete init/refresh/query/projection design before implementation and returned **REVISE**, then GO with corrections. The adopted blockers were: no Git subprocess; raw storage outside vault indexing; immutable generations plus pointer-file publication; separate content and stat digests; touch-only pointer repair; full relation derivation after unit-level reuse; string/comment/regex-aware scanning; human-sink sanitization; non-stealable locks; filesystem identity binding; fail-closed repository bounds; and removal of premature symbol, signature, doc-summary, alias, rename-identity, and semantic-call claims.

The review also required honest limitations: HEAD is advisory, dirty/clean is not claimed, a stat probe has a documented adversarial gap, hash chains do not resist a same-user attacker who rewrites all local state, and Obsidian projection is a privacy choice rather than a harmless visualization. This Fable session is not reused for later missions.

## Consequences

- Agents can initialize once, refresh after edits, and retrieve a small fresh neighborhood instead of repeatedly listing and opening unrelated files.
- The content-noop path prevents harmless timestamp changes from creating graph history or permanent staleness.
- Raw graphs do not burden Obsidian indexing or enter the public repository, while deliberate bounded human views remain available.
- Dependency-free syntactic extraction is fast and portable but incomplete; source inspection remains mandatory.
- The locked benchmark precursor remains untouched, preserving the task-blind boundary for later evidence.
- Lifecycle ceremony is limited to status, init/refresh, and the smallest query needed; its token value still requires held-out measurement.

## Verification

- Focused tests cover deterministic independent initialization, create-only behavior, stat-match and touch-only refresh, content changes, unit reuse, delete/add rename reporting, stale rejection, diagnostic stale output, deep verification, hard bounds, crash recovery before pointer publication, corrupt-generation recovery, lock and reset gates, filesystem identity replacement, linked escapes, sensitive/binary/oversized files, packet byte caps, projection validity, explicit stdin, stable CLI errors, and absence of navigator subprocess/network/provider imports.
- Full vault, Base, Canvas, benchmark, skill-package, unit, and live Obsidian validation remain release gates.
- Extraction precision and token savings are not yet held-out evidence and cannot support the 98% target.

## Deferred decisions

- grammar and type-system language adapters
- stable symbol identity, calls, data flow, and type-aware impact
- tsconfig/jsconfig aliases and workspace package semantics
- feature, ADR, incident, ownership, and generated-schema links
- on-demand file-level impact Canvas variants
- schema migration rather than confirmed reset and rebuild
- held-out edge precision/recall and agent token-efficiency experiments
- multi-user authenticated storage and stronger tamper resistance

## Reversal conditions

Revise this decision if stat walking costs more than saved exploration, false or missed syntactic edges harm decisions, projection privacy defaults are insufficient, pointer publication is unreliable on supported platforms, agents bypass source verification, or held-out tasks show that a smaller file index performs as well.
