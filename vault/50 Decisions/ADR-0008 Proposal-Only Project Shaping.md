---
id: ADR-0008
kind: adr
scope: global
status: accepted
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
tags:
  - brain/decision
  - brain/planning
  - brain/runtime
related:
  - "[[Product Contract]]"
  - "[[Runtime Architecture]]"
  - "[[Memory Contract]]"
  - "[[Safety Contract]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[ADR-0007 CLI-First Agent Brain Access]]"
  - "[[ADR-0020 Phase-Isolated Project Shaping]]"
---

# ADR-0008: Proposal-only project shaping

## Context

Every software project should begin with a vague human idea, not with fabricated requirements or premature implementation. The brain needs a repeatable path from that idea through clarification, architecture, independent criticism, and a specification that can later feed feature planning. The path must improve agent speed and context quality without building the full cognitive state machine, Curator, executor swarm, or [[Code Layer Navigator]] before the evidence gate in [[ADR-0004 Benchmark Harness Before Cognitive Runtime]].

Ordinary agents may write proposals but cannot write canonical memory. A critic can expose mistakes but cannot accept product intent or architecture. A structural validator can prove that required records and mappings exist, but it cannot prove that the design is correct. The workflow therefore needs useful automation and explicit limits at the same time.

## Decision

Add a dependency-free, proposal-only project-shaping helper and one shared agent skill. This is a pre-runtime planning utility, not the production cognitive controller. All helper writes remain under `30 Proposals/Projects`; successful durable output lives only in `<strict-slug>-<random-id>/`. It has no promotion, execution, acceptance, evidence, or canonical-memory operation.

`start` atomically creates three Obsidian notes from vault-pinned templates: `00 Intake.md`, `10 Architecture Draft.md`, and `30 Specification Draft.md`. Critical reviews are added later as create-only `20 Critical Review NN.md` notes. The generated directory name is the immutable project ID. All notes remain `kind: planning-proposal`, `status: proposed`, and linked through Intake as the hub rather than through a dense pairwise graph.

Intake is the only lifecycle authority. Its bounded workflow status is `draft`, `waiting-user`, `in-review`, `planning-ready`, or `abandoned`. Clarification is limited to three rounds and three decision-changing questions per round; exact answers and decision impacts are recorded in a machine-readable block. Agents must not invent missing product intent.

Architecture records explicit boundaries, components, flows, interfaces, security, recovery, alternatives, verification, rollback, and stable `DEC-NNN` decisions. The local `packet` operation includes the normalized, frontmatter-free bodies of Intake and Architecture, embeds per-note hashes, and hashes the complete deterministic packet payload. It refuses to truncate a review packet. CRLF is normalized to LF, one UTF-8 BOM is ignored, ordering uses code-point comparison, and hashes cover the exact normalized bytes embedded in the packet.

Packet creation does not transmit data. Before an agent sends a packet to Claude, Gemini, Fable, or another external model, it must obtain explicit user consent for that packet and warn the user to remove secrets and sensitive material. Each critique mission should use a fresh or cleared session. The critic must return bounded JSON with a `go`, `revise`, or `stop` verdict and stable `F-NNN` findings. `record-review` preserves the normalized critic JSON verbatim, hashes it, and creates one disposition per finding. Critical and High findings require an explicit human `resolved` or `accepted-risk` disposition with a decision and evidence. At most three review rounds are allowed, and the latest review must hash the current Intake and Architecture bodies.

Specification records stable `FEAT-NNN` features and `AC-NNN` Given/When/Then scenarios. Every feature must have scenario coverage. Open product-intent questions, deferred architecture decisions, unresolved template sentinels, planning-blocking uncertainties, stale reviews, malformed IDs, and unresolved material findings block readiness.

The `check` operation is deliberately named and reported as structural. `content_ready` means the governed records have no structural blocker. `planning_ready_structural` additionally requires the human to set `workflow_status: planning-ready` and `status_decided_by: human`. The result always states `semantic_quality_verified: false`, has no acceptance effect, and cannot be represented as correctness, validation, production readiness, or the project's 98% quality target.

The shared `shape-software-project` skill leads the human-agent workflow. The same checkout-local Node.js helper works across Codex, Claude Code, and Google Antigravity without MCP, a daemon, a provider SDK, or runtime packages.

## Safety and filesystem invariants

- Vault identity and all pinned templates are checked before use.
- Repository paths must resolve to existing absolute directories.
- Slugs use only lowercase ASCII letters, digits, and single hyphens, exclude Windows device names, and have a portable length bound.
- Planning directories remain flat; symbolic links, junctions, multiply linked files, nested directories, linked note escapes, invalid UTF-8, oversized files, and paths beyond the portable cap fail closed.
- Start uses a temporary sibling directory followed by one atomic rename. Review notes use a temporary file and create-only hard-link claim so concurrent writers cannot overwrite each other.
- Obsidian edits use last-write-wins semantics. Git or Obsidian history is the recovery mechanism; the helper does not pretend to provide collaborative locking.
- The read-only context CLI continues to exclude all proposals, so unaccepted planning text cannot silently enter ordinary agent context.

## Consequences

- A developer can begin with one idea and receive a consistent, inspectable project-shaping workspace.
- Agents spend tokens on unresolved decisions instead of repeatedly reconstructing the entire planning history.
- Independent criticism has provenance and disposition parity without gaining decision authority.
- The workflow is provider-neutral and clone-first, but external review remains a deliberate human-authorized action.
- Four small notes are retained because they separate human intent, architecture, critic evidence, and specification cleanly. Intake remains the navigation hub.
- This slice does not satisfy the production-runtime gate, validate the brain's memory hypothesis, implement a prototyper or swarm, plan features, execute tasks, promote memory, or establish any quality claim.

## Adversarial review

A fresh, non-persistent, tool-free Claude Fable 5 mission reviewed the bounded design before implementation and returned **REVISE**, not STOP. The implementation adopts its material corrections: proposal-only authority; read-side containment; explicit per-packet consent; a single status authority; bounded clarification and review rounds; exact normalization and hashing rules; strict portable IDs and atomic creation; structural-only readiness language; verbatim critic provenance; disposition parity; and human ownership of Critical and High dispositions.

The review also recommended keeping the system small: one helper, four note roles, one shared skill, whole-note packet bodies, and no provider transport layer. The Fable session was discarded after this mission to avoid cross-task context cost. Deterministic tests and human decisions—not the critic verdict—remain authoritative.

## Verification

- Tests cover isolated proposal creation, literal preservation of untrusted idea markers, strict identifiers, bounded clarification records, unresolved-field gates, explicit human readiness, normalized self-hashed packets, output refusal instead of truncation, verbatim review capture, concurrent create-only collisions, material-finding dispositions, stale and closure reviews, feature/scenario coverage, linked and nested path rejection, proposal exclusion from normal retrieval, explicit CLI stdin, stable errors, and absence of network-client imports.
- The skill passes the skill-package validator and contains no runtime dependency.
- Vault, link, Base, Canvas, benchmark-manifest, and unit validation remain required before release.

## Deferred decisions

- governed promotion from a planning proposal into a registered project and canonical ADR set
- feature specification, task planning, execution reports, validation, repair, and maintenance workflows
- measured critic routing and selective swarms
- semantic design scoring and greenfield held-out evaluation
- the production [[Code Layer Navigator]] and code graph refresh policy
- collaborative editing beyond Obsidian and Git recovery

## Reversal conditions

Revise this decision if users cannot reliably complete the four-note workflow, structural gates produce excessive ceremony without catching material omissions, portability fails on supported platforms, proposal leakage is observed, or measured token and quality outcomes favor a smaller or different project-shaping boundary.
