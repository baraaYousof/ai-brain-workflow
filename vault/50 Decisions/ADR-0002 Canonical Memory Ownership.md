---
id: ADR-0002
kind: adr
scope: global
status: accepted
date: 2026-07-18
decision_owner: user-and-architect
tags:
  - brain/decision
  - brain/memory
supersedes: []
related:
  - "[[Memory Contract]]"
---

# ADR-0002: Canonical memory has a single runtime-controlled writer

## Context

Allowing every worker to edit canonical notes creates races, contradictions, silent overwrites, and untraceable confidence inflation—especially when agents work in parallel.

## Decision

Workers submit memory proposals. A runtime-controlled Curator serializes promotion under an exclusive lock, validates structure and evidence, checks conflicts, and records an audit event. Human approval is required for policy changes, unresolved conflicts, and low-confidence global promotion.

## Consequences

- Parallel agents can work without concurrently mutating canonical memory.
- Promotion has consistent validation and audit behavior.
- The Curator can become a throughput bottleneck and therefore needs compact proposals and batching.
- Canonical memory remains inspectable and editable by the user outside automated runs.

## Reversal conditions

Revisit only after a transactional multi-writer design proves equivalent conflict detection, auditability, and recovery.
