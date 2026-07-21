---
id: ADR-0020
kind: adr
scope: global
status: accepted
date: 2026-07-21
decision_owner: user
review_status: repository-evidence-reviewed
tags:
  - brain/decision
  - brain/project-shaping
  - brain/performance
  - brain/token-discipline
related:
  - "[[ADR-0008 Proposal-Only Project Shaping]]"
  - "[[ADR-0019 Separate Task Records and Engineering Constitution]]"
  - "[[Runtime Architecture]]"
---

# ADR-0020: Phase-isolated project shaping

## Context

Dogfooding reported that preparing one product idea consumed about 70% of a five-hour model-usage window and made each small step slow. The project records preserved requirements and review evidence, but the workflow did not preserve provider token or elapsed-time telemetry, so that dashboard percentage cannot be reconstructed exactly from the vault alone.

Sanitized local session telemetry identified the dominant mechanism. In one 326-second tool-heavy window, 15 model continuations consumed 2,803,123 recorded tokens. Input accounted for 2,596,160 tokens, of which 2,561,536 were cached conversation input; each continuation carried 175,535–201,539 total tokens. A later automatic compaction reduced one continuation from 201,699 tokens to 12,038 tokens, about 94%, without changing any project note. By comparison, the complete current dogfood critic packet is 50,036 serialized bytes. The expensive input was therefore primarily replayed unrelated conversation and command output, not the exact project records themselves.

Project shaping encouraged bounded note access but did not create a portable phase handoff or prohibit starting in a saturated conversation. Several independent orientation commands, repeated checks, file reads, and model continuations could each replay the same large transcript. Prompt caching reduced uncached input but did not remove quota accounting, context processing, or latency.

## Decision

Project shaping is phase-isolated across Intake, Architecture, Engineering Constitution, Review, and Specification.

- A shaping phase must begin in a fresh model conversation. A conversation containing unrelated work, large command output, or a prior shaping phase may only create or inspect a small checkpoint; it must not load the next full packet.
- `project-draft resume` performs one structural check and returns `next_phase`, a deterministic `source_fingerprint`, and one self-hashed exact phase packet. Prior conversation is explicitly unnecessary.
- Phase packets contain complete normalized note bodies selected by a fixed policy. They permit neither summaries nor truncation. Intake receives Intake; Architecture receives Intake and Architecture; Constitution receives Intake, Architecture, and Constitution; Review retains the existing complete critic packet; Specification receives all three design records, every governed review, and Specification.
- Each phase writes durable exact records, runs one structural check, reports the new checkpoint, and ends. Intake clarification rounds may stay together because they are one human conversation boundary.
- An unchanged `source_fingerprint` forbids a repeated check from being treated as progress. Normal shaping runs only the structural project check; Brain repository test suites remain reserved for changes to Brain code.
- Independent read-only orientation probes should run concurrently in one host tool batch when supported. Related reads and edits should be batched so the model does not continue once per tiny command.
- `context-profile` reports exact packet bytes, packet limits, and a clearly labeled packet-only replay lower bound. It sets `token_usage_measured: false` and does not infer model tokens, cache behavior, reasoning, latency, semantic quality, or acceptance.

The existing governance is unchanged: the exact original idea, clarification answers, architecture decisions, Engineering Constitution, critic output, dispositions, Specification, hashes, consent boundary, maximum review rounds, human material-finding decisions, and planning-ready gate all remain mandatory.

## Alternatives rejected

- Shorten or summarize the design records: rejected because it would remove decision evidence and create a weaker second authority surface.
- Remove clarification or critic rounds: rejected because fewer quality gates do not solve transcript replay and could hide real ambiguity.
- Depend on provider prompt caching: rejected because the observed cached history still dominated recorded usage and request size.
- Increase the context window: rejected because it permits more unrelated replay and treats capacity as efficiency.
- Require one provider-specific autonomous orchestrator: rejected as the portable contract. A host may delegate a phase, but the exact resume packet and fresh-session boundary must work without provider SDKs, agents, or a daemon.

## Consequences

- The user must cross an explicit conversation boundary between shaping phases. This is a small interaction cost but prevents unrelated history from being billed and processed repeatedly.
- Exact records may still be large when the product is genuinely complex. The helper fails loudly above its byte cap; decomposition must preserve full meaning rather than summarize it.
- The first phase still pays for the complete evidence it needs, and external critics still receive complete governed packets. The optimization removes replay, not necessary reasoning.
- Provider token and latency evidence remains optional and external because the dependency-free helper cannot observe a model call it does not execute. Packet profiles are reproducible structural evidence, not a token claim.

## Verification

- Unit tests require exact note bodies, deterministic note selection, self-hashing, no summary fields, no truncation, bounded overflow failure, review inclusion, deterministic fingerprints, phase progression, and the combined resume command.
- Context-profile tests verify its replay arithmetic and explicit refusal to claim model-token measurement.
- The visualizer dogfood records provide a representative private replay fixture. Its packet profile and one bounded fresh-session model probe are compared with the sanitized pre-fix telemetry.
- Full repository structure, vault, skill, regression, clean-clone, and privacy checks remain required before publication.

## Reversal conditions

Revise this decision if provider-level measurements show fresh phase sessions do not materially reduce charged input or latency, phase boundaries cause requirement or finding loss despite exact packet hashes, packet overflow becomes normal for well-decomposed projects, or a portable provider-neutral mechanism can discard unrelated transcript context without requiring a conversation boundary.
