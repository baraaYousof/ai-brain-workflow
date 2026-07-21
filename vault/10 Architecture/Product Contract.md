---
id: architecture-product-contract
kind: contract
scope: global
status: active
confidence: 0.9
source_type: user-confirmed
verified_at: 2026-07-19
tags:
  - brain/architecture
  - brain/contract
aliases:
  - AI Development Brain Product Contract
---

# Product Contract

## Product

A local-first cognitive operating system that helps software-development agents transform vague ideas and existing codebases into verified, maintainable products using durable Obsidian memory, reusable skills, evidence gates, and selective orchestration.

## Primary user

One developer in v1. The architecture may add team and additional-runtime adapters later without weakening project isolation.

## Problem

Coding agents repeatedly lose context, repeat reasoning, load irrelevant tokens, make inconsistent decisions, and report completion without durable evidence. Ordinary note vaults store information but do not perform attention, verification, consolidation, or governed forgetting.

## Product surfaces

- A local runtime and CLI owns workflow, routing, retrieval, instrumentation, and curation.
- Obsidian is the transparent memory, navigation, and human-control surface.
- Skills encode reusable procedures.
- Codex is the first execution adapter.
- Git repositories and worktrees are project execution boundaries.
- Claude Fable 5 is an adversarial plan critic, not a source of verification truth.
- Claude Code and Google Antigravity use the shared read-only brain bridge in [[ADR-0005 Shared Read-Only Agent Brain Bridge]]; neither client gains acceptance or canonical-memory authority.

## Development protocol

```text
Idea -> discovery -> product contract -> risk map -> targeted spikes
-> architecture baseline -> adversarial specification review
-> vertical features -> build/validate loops -> release evidence
-> consolidation and maintenance
```

### Fable critic sessions

Give Fable each substantial critique as one complete mission with the smallest sufficient source packet. Start every distinct mission in a fresh or explicitly cleared, preferably non-persistent session; never carry unrelated mission history forward. A closure pass receives only the finding contracts, changed diff, and decisive tests unless more source is necessary. Fable depth is preserved inside a mission, while cross-mission context and usage are deliberately discarded.

## V1 outcomes

- Accept a vague idea and produce an evidence-ready Product Contract.
- Operate on both a greenfield repository and an existing codebase.
- Assemble a minimal, provenance-bearing context packet.
- Run Codex through explicit sandbox and approval settings.
- Capture machine-readable execution events and token usage.
- Convert verified results into governed memory proposals.
- Demonstrate memory-on improvement against a memory-off baseline.

## Deferred until justified

- Rich Obsidian plugin UI
- Embedding retrieval before lexical/link retrieval proves insufficient
- Additional agent-runtime adapters before a second runtime is integrated
- Large swarms without measurable coordination benefit
- Autonomous deployment or publishing

## Required future subsystem

[[Code Layer Navigator]] is a core product requirement. Its implementation follows the walking skeleton and benchmark gates so its indexes are derived from real retrieval needs rather than speculative schemas.

## Success

Success is defined by [[Evaluation Contract]], constrained by [[Safety Contract]], and implemented through [[Cognitive Loop]] and [[Memory Contract]].
