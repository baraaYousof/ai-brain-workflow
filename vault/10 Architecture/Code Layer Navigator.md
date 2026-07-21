---
id: architecture-code-layer-navigator
kind: requirement
scope: global
status: active-v1
confidence: 0.85
source_type: user-confirmed
verified_at: 2026-07-19
tags:
  - brain/architecture
  - brain/code-graph
aliases:
  - Code Navigator
  - Code Graph Layer
related:
  - "[[ADR-0003 Code Graphs Are Derived Artifacts]]"
  - "[[ADR-0010 Deterministic Code Navigator Lifecycle]]"
---

# Code Layer Navigator

> [!important] Bounded v1 implemented
> The first useful vertical provides explicit initialization and refresh, conservative file/module relationships, fresh-only bounded retrieval, and opt-in Obsidian projections. Symbol, call, type, and data-flow semantics remain deferred.

## Purpose

Give agents and humans a layered, navigable representation of a repository so they can find relevant code, understand dependencies, estimate change impact, and connect implementation to features, tests, decisions, and incidents without repeatedly rereading the codebase.

## Navigation layers

```text
System
  -> package or bounded context
    -> module
      -> file
        -> symbol
          -> calls and data flows
            -> tests
              -> features and decisions
```

Each layer must allow moving both downward into detail and upward into intent.

## Required capabilities

- Repository, package, module, file, symbol, import, call, and test discovery
- Dependency and reverse-dependency navigation
- Change-impact retrieval from a symbol or feature
- Code-to-ADR, code-to-feature, and code-to-test links
- Compact context packets built from the smallest relevant graph neighborhood
- Incremental regeneration after a Git change
- Language adapters without changing the canonical graph contract
- Human-readable Obsidian views using Markdown nodes, Bases, and generated JSON Canvas maps

V1 intentionally implements only the truthful foundation of this list: repository/directory/file nodes, bounded export metadata, syntactic JavaScript/TypeScript module relations, package entrypoints, test relations, reverse navigation, heuristic impact, context packets, and bounded Obsidian module views. Symbol nodes, call/data flow, type-aware resolution, feature/ADR mappings, and additional language adapters remain future capabilities rather than inflated v1 claims.

## Initialization and refresh lifecycle

`scripts/code-nav.mjs init --repo <path>` is create-only. It identifies the canonical filesystem repository, inventories eligible files within hard bounds, excludes secret-prone and linked paths, fingerprints source content, extracts conservative units, fully derives and validates generation 1, then publishes an immutable generation and a small current pointer. Raw data lives under the ignored `.derived/code-nav/` store outside Obsidian indexing.

`refresh` first compares a cheap eligible-file stat digest. A true match performs no write. Stat drift triggers full content hashing: touch-only drift atomically repairs the pointer without creating a generation, while real content drift reuses unchanged extraction units, fully re-derives every relation, validates the complete candidate, and atomically points to the new immutable generation. `refresh --verify` forces the content path when same-size, same-mtime manipulation is suspected.

Interrupted publication preserves the previous current generation. `recover` validates generations newest-first before repointing, and the recovered pointer remains stale until refresh proves current source content. Writer locks are not automatically stolen; repository identity or schema mismatch fails closed and requires an explicitly confirmed reset of derived state.

## Source of truth

Source code and repository history remain authoritative. Every graph node is a derived artifact governed by [[Memory Contract#Staleness and invalidation]]. A snapshot carries repository identity, worktree content digest, advisory textual Git HEAD when safely available, schema/extractor version, and independently hashed manifest, units, and graph artifacts. File nodes carry paths and content fingerprints.

Trusted queries first require an eligible-file stat match or an explicit full content verification. Stale or unverifiable state returns no trusted payload. Diagnostic stale output remains visibly `trusted: false` and cannot support task decisions.

## Quality contribution

The navigator should reduce irrelevant file loading, missed dependencies, repeated repository exploration, and incorrect change-impact estimates. Its value must be measured through retrieval utilization, tokens per accepted task, regressions, and time-to-context against a navigator-disabled baseline.

## Non-goals

- Replacing an IDE or language server
- Treating visual proximity as semantic truth
- Generating one unreadable whole-repository canvas
- Storing full source files redundantly in the vault
- Claiming language support without extractor and benchmark evidence

## V1 Obsidian surfaces

- One bounded repository summary and at most 50 generated module notes per projection
- A shared Code Modules Base filtered by repository and current generated properties
- A generated Canvas capped at 50 module nodes and 100 typed aggregate edges
- Snapshot, generator, and source-digest provenance on every generated note

Projection is explicit because paths and specifiers may be proprietary and vault sync or plugins can expose them. Generated notes live under ignored `70 Derived/Code/`; human annotations remain in features, project notes, and ADRs and link inward. Visual layout is never a semantic relation.

## Honest extraction boundary

V1 extracts JavaScript/TypeScript module relationships syntactically: ESM import/export statements, CommonJS literal `require()`, and string-literal dynamic `import()`, using a comment/string/regex-aware scanner. It does not parse the complete grammar, type-check, resolve tsconfig aliases, evaluate source, or build a call graph. Ambiguous relative imports remain unresolved, non-relative imports remain external, and extension/index guessing is explicitly heuristic. Other eligible languages remain file/directory nodes only.

Export name and kind are bounded per-file metadata rather than unstable symbol nodes. Source bodies, signatures, and free-text doc summaries are not stored. Rename is delete plus add; a one-to-one content match appears only as an informational probable rename in the refresh receipt.

## Constraints learned from the benchmark precursor

The dependency-cruiser shakedown tested a deliberately smaller `uniform-orientation-map-v2` precursor. It established requirements for the final navigator without claiming to implement it:

- Path and import edges alone are too noisy for reliable change-surface retrieval.
- Bounded API documentation and exported-symbol metadata improve intent matching without copying source bodies.
- Directory anchors, central entry points, reverse imports, tests, and generated-schema relationships must be first-class graph roles.
- Context packets need hard relation and token bounds; a whole-repository map is not a context packet.
- Extractor, repository commit, artifact, retrieval configuration, and packet hashes must be independently verifiable.
- Retrieval tuning contaminates known tasks, so navigator evaluation requires tasks authored only after the implementation is locked.

These findings constrain the v1 schema; they do not promote the precursor's JSON format or tuned retrieval algorithm into the Code Layer Navigator contract. The locked precursor remains unchanged so later held-out benchmark tasks are not contaminated.
