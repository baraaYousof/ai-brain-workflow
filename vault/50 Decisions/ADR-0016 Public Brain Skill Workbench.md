---
id: ADR-0016
kind: adr
scope: global
status: accepted
date: 2026-07-20
decision_owner: user-and-architect
review_status: opus-critical-review-revise
tags:
  - brain/decision
  - brain/skills
  - brain/user-experience
related:
  - "[[North Star]]"
  - "[[Memory Contract]]"
  - "[[Safety Contract]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0007 CLI-First Agent Brain Access]]"
  - "[[ADR-0008 Proposal-Only Project Shaping]]"
  - "[[ADR-0009 Proposal-Only Feature Delivery Records]]"
  - "[[ADR-0010 Deterministic Code Navigator Lifecycle]]"
---

# ADR-0016: Public Brain skill workbench

## Context

The Brain has bounded context retrieval, idea shaping, feature delivery records, and a fresh Code Layer Navigator, but those pieces expose their own entry points. A non-developer cannot yet open an arbitrary supported agent in a repository, understand whether that repository has Brain work, see available actions, and resume without learning internal commands. Ordinary context retrieval intentionally excludes `30 Proposals/`, so it also cannot rediscover an active proposal workspace. Loading every skill or the whole vault would solve neither problem and would violate the token and memory boundaries.

The project must remain provider-neutral and public-repository friendly. Host skill pickers and slash-command syntax differ, so activation syntax cannot become a core protocol. Project work is not globally linear: design, investigation, decisions, features, validation, release preparation, and maintenance can occur in different orders and on several features. Each individual work item still needs its local evidence and authority gates.

## Decision

Add one explicit opening skill named `brain` and a provider-neutral set of narrowly triggered skills under `integrations/skills/`. The opening skill performs only three read-side checks: canonical Brain status, proposal repository resolution, and Code Layer Navigator status. It renders a small project view, explains the workflow on first use, and selects one capability. It never initializes or refreshes a graph, writes a proposal, launches an agent, chooses an ambiguous project, or begins implementation merely because it was opened.

Extend the existing proposal-only project helper with `resolve --repo <path>`. The operation scans a bounded proposal-project surface, returns only projects whose canonical stored repository matches the requested repository, reports `none`, `one`, or `ambiguous`, exposes aggregate skipped-project degradation, and has `proposal-orientation-only` authority. It neither changes ordinary context retrieval nor makes proposals visible through the read-only memory CLI.

Keep the four existing kernel skills unchanged in authority: `ai-development-brain`, `shape-software-project`, `deliver-software-feature`, and `navigate-codebase`. Add user/work skills for existing-repository adoption, investigation and isolated prototypes, product experience design, governed project decisions, selective quality assurance, release readiness, maintenance, and bounded agent orchestration.

Do not add a memory schema for every concern. Product-experience direction lives in the existing Architecture and Specification proposals and becomes feature acceptance criteria. Decisions use the existing architecture decision block or project proposal ledger. Feature checks remain in feature delivery. Release and maintenance consume those records and produce advice, proposals, reported observations, or existing handoffs; they gain no acceptance or deployment authority.

Project navigation is non-linear, but a work item follows a risk-calibrated local loop: understand the user-owned goal, retrieve bounded context, inspect current evidence and change impact, plan when needed, perform only authorized work, verify observable criteria, and record what happened. General chat does not implicitly open the Brain. A fresh session reconstructs project state from repository identity and records rather than conversation history.

Useful generic reasoning rules are embedded only in the skills that need them: evidence before conclusions, safe reproduction, explicit material assumptions, early tests of risky uncertainty, reversible experiments, no identical retry loops, verification against the request, regression inspection, honest gaps, and effort calibration. The temporary source methodology is not installed, copied, attributed as a runtime dependency, or loaded into agent sessions.

## Independent critical review

A fresh non-persistent Claude Code session using the supported `opus` model alias reviewed the bounded design. The review identified pure routing, explicit graph freshness, empty and ambiguous repository journeys, prototype quarantine, scope-escalation visibility, and orchestration containment as must-fix concerns. These were adopted.

The review proposed merging experience design into decision governance and treating all working-tree action as incompatible with proposal-only memory. Those suggestions were rejected: user-facing experience clarification has a distinct trigger and artifact path, while [[Safety Contract]] already permits authorized working-copy edits without granting canonical-memory or product-acceptance authority. The review also requested a named proposal-to-canonical acceptance skill; that remains the future runtime Curator rather than an ordinary-agent skill.

## Consequences

- A public user needs to discover only the `brain` skill; specialized skills remain directly callable for experienced users.
- Opening a project is read-only and cheap, while code work still establishes graph freshness through `navigate-codebase`.
- A proposal created through project shaping can be rediscovered from its repository without weakening proposal exclusion from normal memory retrieval.
- Skill descriptions and small references provide progressive disclosure instead of one large permanent methodology prompt.
- Host-specific skill picker or slash syntax remains an adapter concern. The shared skill bodies and CLIs do not depend on Codex, Claude Code, or Google Antigravity.
- The workbench improves orientation and discipline but does not implement the production Curator, autonomous executor swarm, product acceptance, deployment, or the 98% benchmark claim.

## Verification

- Deterministic tests cover no-match, one-match, and ambiguous repository resolution plus CLI behavior and absence of network imports.
- A dependency-free validator checks the complete required skill set, portable frontmatter, UI metadata, local references, file bounds, and absence of MCP or temporary methodology dependencies.
- Fresh non-persistent Claude sessions using the supported `sonnet` alias exercised the opening skill. The first runs exposed unsafe stale-note fallback when shell checks were denied and confusion between canonical connection and proposal absence; both rules were corrected. A post-fix denied-permission run stopped without inference, and a read-enabled run reported the canonical and proposal states separately, labeled the graph stale, stayed read-only, and offered non-linear next actions.
- Those forward runs are implementation observations, not semantic acceptance or proof of discovery behavior in every host. Ambiguous proposal routing and the full intent matrix remain deterministic contract tests rather than live cross-host evidence.
- Full vault, benchmark, Brain, and Code Layer Navigator regression checks remain required.

## Reversal conditions

Revise this decision if users still need internal IDs for ordinary work, repository resolution leaks or misses project state, overlapping skill triggers cause unsafe routing, the added prompt surface costs more than it saves, or supported hosts require a smaller shared activation contract.
