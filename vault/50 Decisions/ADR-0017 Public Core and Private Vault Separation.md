---
id: ADR-0017
kind: adr
scope: global
status: accepted
date: 2026-07-20
decision_owner: user-and-architect
review_status: independent-review-revise-simplified
tags:
  - brain/decision
  - brain/privacy
  - brain/distribution
related:
  - "[[North Star]]"
  - "[[Memory Contract]]"
  - "[[Safety Contract]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0001 Vault Boundary]]"
  - "[[ADR-0007 CLI-First Agent Brain Access]]"
  - "[[ADR-0016 Public Brain Skill Workbench]]"
---

# ADR-0017: Public core and private vault separation

## Context

The Brain is intended to become a reusable public repository, while its real use produces private ideas, proposal tails, project identities, decisions, memories, code projections, and machine-local paths. Keeping both classes in one Git history makes accidental publication possible. Maintaining two independent copies of shared contracts and templates would instead cause drift and require every fix twice.

The agent integrations already distinguish the executable checkout from the selected vault through `AI_BRAIN_HOME` and `AI_BRAIN_VAULT`. That separation needs an explicit ownership and synchronization contract before a GitHub repository is treated as a distributable core.

## Decision

Use two disjoint Git repositories:

- The **raw/core repository** owns source code, shared skills, contracts, templates, public-safe architecture and decision records, and public benchmark assets. It is the only place where shared Brain behavior is fixed.
- The **personal vault repository** owns private project proposals, memories, project-specific decisions, generated code views, and operator history. It remains private and is the daily Obsidian vault.

Agents resolve executables and skills through `AI_BRAIN_HOME`, and resolve durable working memory through `AI_BRAIN_VAULT`. Software product repositories may live anywhere and remain separate from both Brain repositories.

Add a small dependency-free, one-way `sync-vault.mjs` helper. It reads only regular files from the raw repository's committed `HEAD`, not its working tree. The command previews create/update counts by default and writes only with `--apply`. Shared paths follow core. Personal-only files are never enumerated or deleted, and files removed from core are intentionally left for manual cleanup. Source and target remain disjoint, and linked managed paths fail closed.

Synchronization is intentionally not bidirectional. Shared improvements move from raw core to the personal vault; private knowledge never moves back automatically. A deliberately generalized lesson still follows [[Memory Contract]] proposal and review rules before it enters raw core.

Both GitHub repositories begin private. Public visibility for raw core is a later explicit operation after the current tree and complete public history pass path, identity, secret, private-task, license, and clean-clone checks. The personal repository must never be made public.

## Alternatives considered

- Keep one repository and rely on `.gitignore`:
  - Benefit: fewer directories and no sync command.
  - Cost: already-tracked or historical private data can still leak, and a mistaken force-add defeats the boundary.
- Copy the full vault manually when shared files change:
  - Benefit: no new helper.
  - Cost: duplicated edits, silent drift, accidental overwrites, and no ownership evidence.
- Use nested repositories, submodules, or vault symlinks:
  - Benefit: some shared files appear without copying.
  - Cost: Obsidian indexing, Windows link portability, Git nesting, and mixed ownership become harder for non-developers to understand.

## Consequences

- A shared fix is authored and tested once in raw core, then mirrored safely into the personal vault.
- Daily project knowledge and Obsidian state can sync privately without entering the future public repository.
- The raw checkout retains a bundled public-safe vault for validation, clean-clone use, and first-run orientation.
- Users must configure two explicit paths and run one preview/apply command after pulling core updates.
- Editing a shared file directly in the personal vault is temporary because the next explicit apply restores the committed core version; durable shared fixes belong in core.
- Private Git hosting reduces sync loss risk but is not a substitute for secret hygiene or backups.

## Verification

- Unit tests cover read-only planning, committed-source updates, personal-file preservation, non-deletion, hidden worktree edits, overlapping roots, and linked managed directories.
- An independent adversarial review rejected the earlier receipt-and-prune design because it could be manipulated to delete a personal-only file. That mechanism was removed instead of expanded.
- Full vault, skill, benchmark, and Brain regressions remain required.
- Before either GitHub remote is created, the raw working tree must contain no current machine-local repository path.
- Before public visibility, a fresh clean-history export and clean-clone audit remain mandatory; private creation is not public-readiness evidence.

## Reversal conditions

Replace this boundary if committed shared-path ownership cannot represent future shared/private mixtures or if measured sync ceremony costs more than the drift and publication risk it prevents.
