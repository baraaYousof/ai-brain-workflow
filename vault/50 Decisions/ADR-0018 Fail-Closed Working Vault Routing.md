---
id: ADR-0018
kind: adr
scope: global
status: accepted
date: 2026-07-21
decision_owner: user
review_status: implementation-and-regression-reviewed
tags:
  - brain/decision
  - brain/privacy
  - brain/configuration
related:
  - "[[ADR-0017 Public Core and Private Vault Separation]]"
  - "[[ADR-0008 Proposal-Only Project Shaping]]"
  - "[[ADR-0009 Proposal-Only Feature Delivery Records]]"
  - "[[Safety Contract]]"
---

# ADR-0018: Fail-closed working vault routing

## Context

[[ADR-0017 Public Core and Private Vault Separation]] assigns private proposals, feature records, memories, and generated code views to a separate personal vault. The CLIs previously selected `--vault`, then `AI_BRAIN_VAULT`, then silently defaulted to the raw checkout's bundled vault. A host process started before the user environment was configured therefore completed a real project-shaping run under raw core. Git ignore rules prevented that proposal from entering the public-safe commit, but they did not satisfy the ownership boundary or private backup requirement.

The bundled vault must remain useful for clean-clone documentation, validation, and first-run read-only orientation. It must not be the implicit destination for real project work.

## Decision

Add one dependency-free vault resolver shared by Brain context, project shaping, feature delivery, and Code Layer Navigator projection.

Vault precedence is:

1. explicit `--vault`;
2. the process value `AI_BRAIN_VAULT`;
3. the durable per-user file `~/.ai-development-brain/config.json` containing an absolute `vault_root` and `version: 1`.

Read-only Brain context may use the bundled raw vault only when no working vault is configured. Project shaping, proposal resolution, feature delivery, and Obsidian code projection require an explicit environment, argument, or durable user configuration and return `VAULT_NOT_CONFIGURED` instead of falling back to raw core. They reject the bundled vault with `RAW_VAULT_FORBIDDEN` even when its equivalent filesystem path is supplied explicitly, through the environment, or through configuration. An explicitly selected missing configuration and every malformed configuration also fail closed.

The per-user configuration is machine-local and outside both Git repositories. It contains no credentials. The same-user filesystem remains a cooperative configuration boundary, not protection against a malicious local process. Explicit `--vault` and environment values remain intentional overrides.

## Alternatives considered

- Keep environment-only routing:
  - Benefit: no new file or resolver.
  - Cost: already-running apps and differently launched hosts can miss the environment and repeat the observed raw-vault write.
- Make the bundled vault completely unavailable:
  - Benefit: the strongest separation rule.
  - Cost: breaks clean-clone read-only orientation, documentation, and validation without improving private-write protection beyond fail-closed mutation.
- Redirect proposal folders with a symlink or junction:
  - Benefit: old fallback paths would land in the personal vault.
  - Cost: mixed Git ownership, Windows portability, Obsidian indexing, and broken clean-clone behavior; this repeats an alternative rejected by [[ADR-0017 Public Core and Private Vault Separation]].

## Consequences

- An old host process can discover the private vault on every CLI invocation without inheriting a newly saved environment variable.
- A new public user must configure a working vault before shaping a project, delivering a feature, or projecting code into Obsidian.
- The raw checkout remains a safe read-only orientation fallback and source of shared templates and contracts.
- Configuration errors become visible typed failures instead of silent writes to the wrong ownership domain.
- Tests must isolate their configuration path so developer machine state cannot change regression outcomes.

## Verification

- Resolver tests cover an empty process environment, precedence, read-only fallback, required-vault failure, raw-vault rejection, missing explicit configuration, and malformed configuration.
- CLI regressions cover project shaping, feature delivery, read-only context, and Code Layer Navigator projection through durable configuration.
- The real host process was observed with empty `AI_BRAIN_HOME` and `AI_BRAIN_VAULT`; without passing `--vault`, it resolved the private Realtime Brain Visualizer proposal as the only match and the raw proposal path remained absent.
- Full vault, skill, benchmark, and unit validation is required before this decision is committed.

## Reversal conditions

Replace the user configuration file if a future controller supplies an equally durable, provider-neutral configuration channel with a deterministic fail-closed private-write boundary. Do not restore implicit proposal writes to the distributable raw vault.
