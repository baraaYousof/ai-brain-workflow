---
id: system-home
kind: index
scope: global
status: active
source_type: user-confirmed
verified_at: 2026-07-18
tags:
  - brain/system
  - brain/index
aliases:
  - Brain Home
---

# AI Development Brain

## Repository and vault boundary

For real project work, open the separately private personal vault in Obsidian. The raw checkout's bundled `vault/` is the validated shared source and clean first-run fallback. Agents use `AI_BRAIN_HOME` for the raw checkout and `AI_BRAIN_VAULT` for personal memory; product repositories can live anywhere. See [[ADR-0017 Public Core and Private Vault Separation]].

After pulling a raw-core update, preview and then apply the committed shared vault files. Shared paths follow core; personal-only notes are never inspected or deleted:

```powershell
npm run vault:sync -- --target $env:AI_BRAIN_VAULT
npm run vault:sync -- --target $env:AI_BRAIN_VAULT --apply
```

> [!important] Current stage
> The existing-repository shakedown plumbing covers orientation/retrieval, unjudged attempt capture, byte-identical patch replay, an external deterministic judge path, offline executor and segmented-gateway topology preflights, an actual pinned-Codex-through-synthetic-gateway preflight, and one pinned synthetic command-tool loop through exact patch replay and a pipeline-compatibility judge. DC-02 has the first reproducibly qualified public base/reference/anti-cheat judge package. Codex, Claude Code, and Google Antigravity share a dependency-free context CLI, proposal-only project shaping and feature delivery, and a fresh-only [[Code Layer Navigator]] v1. The tool loop is integration-capability-only: the fake upstream dictated the command, no hosted provider, real credential, or TLS path was used, and Codex's inner sandbox was disabled after Bubblewrap and legacy Landlock proved incompatible with the capability-free executor. Docker was the sole enforcement layer. This is not benchmark evidence, semantic acceptance, production isolation, or support for a quality percentage or the 98% target. Production cognitive-runtime work remains gated, and evidence claims still require [[Evaluation Contract|recorded evidence]].

## Core contracts

- [[North Star]]
- [[Product Contract]]
- [[Cognitive Loop]]
- [[Memory Contract]]
- [[Safety Contract]]
- [[Evaluation Contract]]

## Architecture

- [[Brain Architecture.canvas|Brain Architecture Canvas]]
- [[Code Layer Navigator]]
- [[Runtime Architecture]]
- [[ADR-0001 Vault Boundary]]
- [[ADR-0002 Canonical Memory Ownership]]
- [[ADR-0003 Code Graphs Are Derived Artifacts]]
- [[ADR-0004 Benchmark Harness Before Cognitive Runtime]]
- [[ADR-0005 Shared Read-Only Agent Brain Bridge]]
- [[ADR-0006 External Deterministic Judge Authority]]
- [[ADR-0007 CLI-First Agent Brain Access]]
- [[ADR-0008 Proposal-Only Project Shaping]]
- [[ADR-0009 Proposal-Only Feature Delivery Records]]
- [[ADR-0010 Deterministic Code Navigator Lifecycle]]
- [[ADR-0011 Executor Isolation Capability Preflight]]
- [[ADR-0012 Public Shakedown Judge Qualification]]
- [[ADR-0013 Offline Model Gateway Capability Preflight]]
- [[ADR-0014 Pinned Codex Gateway Capability Preflight]]
- [[ADR-0015 Pinned Codex Tool Loop Integration Preflight]]
- [[ADR-0016 Public Brain Skill Workbench]]
- [[ADR-0017 Public Core and Private Vault Separation]]
- [[ADR-0018 Fail-Closed Working Vault Routing]]
- [[ADR-0019 Separate Task Records and Engineering Constitution]]
- [[ADR-0020 Phase-Isolated Project Shaping]]

## Open the Brain

Activate the shared `brain` skill from the agent's skill picker while the software repository is open. The opening view is read-only: it resolves canonical and proposal project state, reports Code Layer Navigator freshness, explains the workflow, and offers the relevant actions without beginning implementation. Claude Code can expose the installed skill as `/brain`; other hosts may use a skill picker or explicit skill reference.

Project work is non-linear across shaping, investigation, experience design, decisions, feature delivery, quality checks, release readiness, and maintenance. Each selected work item retains its own evidence, permission, and human-decision gates. Use `project-draft.mjs resolve --repo .` to diagnose repository-to-proposal matching without exposing proposals through ordinary context retrieval.

After the first external product reaches maintenance handoff, open its repository and say **Review the Brain now.** Use [[Brain Visualizer Dogfood Review Protocol]] for the predeclared workflow, product-quality, token-value, and public/privacy review. This dogfood review cannot by itself prove the 98% certification target.

## Shape a project proposal

Use the shared `shape-software-project` skill or the dependency-free `scripts/project-draft.mjs` helper. New workspaces live under `30 Proposals/Projects/`, remain excluded from ordinary agent retrieval, and require a human planning-ready decision. Start from `00 Intake.md`; it is the workflow hub and sole lifecycle-status authority. Architecture is followed by a project Engineering Constitution that fixes the real stack, production layout, reviewer entrypoints, commands, and `CONST-NNN` development rules before critical review and Specification.

## Deliver one feature proposal

Use the shared `deliver-software-feature` skill or `scripts/feature-work.mjs` only after the parent project is structurally planning-ready. The order is Specification -> separate complete Task notes -> separate Implementation Plan -> Execution -> Verification -> Completion Review -> Maintenance -> human handoff. Task notes are not summaries: each retains exact Specification and Constitution references and is immutable after recording. The Contract is the sole lifecycle-status and evidence-head authority. Work is serial, risky scope forces deliberate review and human approval, all attempt/check/repair entries remain self-reported, completion review binds the tested evidence head, and only a human may declare maintenance handoff. Use exact bounded `slice` output to resume instead of loading the full workspace; overflow fails rather than truncating or summarizing.

## Navigate a codebase

Use the shared `navigate-codebase` skill or `scripts/code-nav.mjs`. Run `status`, then `init` if absent or `refresh` if stale. Prefer `search`, one-hop `neighbors`, heuristic `impact`, and explicit-seed `context` in that order. The graph is derived navigation only; verify every claim in source. `project` creates the opt-in local views indexed by [[70 Derived/Code/Code Modules.base|Code Modules Base]].

## Benchmarks

- [[Benchmark Protocol]]
- [[Existing Repository Pilot]]
- [[Fable Review 2026-07-18]]
- ![[Benchmarks.base]]

## Live indexes

- ![[Projects.base]]
- ![[Decisions.base]]
- ![[Memories.base]]
- ![[Proposals.base]]
- ![[Features.base]]
