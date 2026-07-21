---
id: ADR-0003
kind: adr
scope: global
status: accepted
date: 2026-07-18
decision_owner: user-and-architect
tags:
  - brain/decision
  - brain/code-graph
supersedes: []
related:
  - "[[Code Layer Navigator]]"
  - "[[Memory Contract]]"
---

# ADR-0003: Code graphs are derived artifacts

## Context

Code graphs can improve navigation and change-impact reasoning, but they become dangerous when treated as an independent source of truth after the repository changes.

## Decision

All Code Layer Navigator notes, indexes, and canvases are regenerable derived artifacts. Source code and Git history remain authoritative. Derived nodes carry repository, commit, extractor, path or symbol, and fingerprint anchors and follow the shared staleness rules in [[Memory Contract]].

## Consequences

- Stale graph nodes cannot silently enter trusted context.
- Language-specific extractors share one invalidation contract.
- The graph may be temporarily incomplete while regeneration occurs.
- Human annotations about intent live in features or ADRs and link to code nodes rather than being overwritten by regeneration.

## Reversal conditions

None while source code remains the executable system of record.
