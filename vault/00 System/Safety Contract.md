---
id: system-safety-contract
kind: contract
scope: global
status: active
confidence: 0.9
source_type: user-confirmed
verified_at: 2026-07-18
tags:
  - brain/system
  - brain/contract
  - brain/safety
aliases:
  - Brain Safety Policy
---

# Safety Contract

## Decision authority

- Agents may make and log reversible, low-risk technical decisions.
- The user owns product intent, priorities, scope changes, and user-facing trade-offs.
- Architecture foundations, migrations, security/privacy risks, material costs, and irreversible choices escalate.
- Agents may challenge requirements with evidence but cannot silently change them.

## Local autonomy

Within an allowlisted working copy, agents may inspect and edit files, create branches or worktrees, run existing deterministic checks, generate artifacts, and submit memory proposals.

Separate authorization is required for new dependencies, destructive operations, secrets, external writes, spending, deployment, publishing, and protected-branch merges.

## Isolation truth

A Git branch isolates history; it does not isolate the machine. Build scripts and tests are arbitrary code execution. A runnable brain must therefore enforce:

- Repository allowlists
- Least-privilege sandbox selection
- Command and environment brokering
- Network-deny defaults unless explicitly needed
- Secret removal from child-process environments
- Separate worktrees for parallel code workers
- Bounded execution time and output
- Auditable cancellation and cleanup

`danger-full-access` is never the default for an automated agent run.

## Memory boundary

The target coding agent receives write access to its Git worktree, not to canonical vault memory or approval state. It emits structured results; the runtime-controlled Curator performs canonical writes according to [[Memory Contract]].

Approval policy and secrets must live outside agent-writable paths.

## Integration

Passing tests does not authorize merging, deployment, publishing, or external communication. Those operations retain their own evidence and approval gates.
