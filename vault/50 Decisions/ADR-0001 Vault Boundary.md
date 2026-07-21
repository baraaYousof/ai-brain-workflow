---
id: ADR-0001
kind: adr
scope: global
status: accepted
date: 2026-07-18
decision_owner: user-and-architect
tags:
  - brain/decision
  - brain/architecture
supersedes: []
related:
  - "[[Product Contract]]"
---

# ADR-0001: Separate the Obsidian vault from runtime source

## Context

The repository will eventually contain runtime source, tests, fixtures, and build artifacts. Using the repository root as the vault would make Obsidian index unrelated implementation files and would couple every Base filter and wikilink to an unstable layout.

## Decision

The Obsidian vault lives under `vault/`. Repository-level engineering artifacts such as `README.md`, `AGENTS.md`, runtime source, and tests remain outside it.

## Consequences

- Vault paths remain stable when runtime code is introduced.
- Obsidian indexes only intentional memory artifacts.
- Runtime and vault validation can evolve independently.
- Cross-boundary references must use deliberate links instead of assuming one shared root.

## Reversal conditions

Revisit only if Obsidian introduces a supported selective-root mechanism that preserves all Base, Canvas, and wikilink behavior without indexing runtime source.
