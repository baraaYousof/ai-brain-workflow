---
id: benchmark-brain-visualizer-dogfood-review
kind: benchmark
scope: global
status: planned
confidence: 0.9
source_type: user-confirmed
verified_at: 2026-07-20
tags:
  - brain/benchmark
  - brain/dogfood
  - brain/quality
aliases:
  - First Product Review
  - Brain Visualizer Review
related:
  - "[[North Star]]"
  - "[[Evaluation Contract]]"
  - "[[Safety Contract]]"
  - "[[Benchmark Protocol]]"
  - "[[ADR-0016 Public Brain Skill Workbench]]"
  - "[[ADR-0017 Public Core and Private Vault Separation]]"
  - "[[Code Layer Navigator]]"
---

# Brain Visualizer dogfood review protocol

> [!important] Simplest review trigger
> After the product reaches maintenance handoff, open its repository and say: **Review the Brain now.** The reviewer must use this protocol and reconstruct evidence from the repositories—not from a prose summary of how well the build went.

## Purpose and claim boundary

Use the first external product—a real-time UI for visualizing Brain work—to review two different things:

1. whether the Brain workflow helped produce a correct, maintainable product efficiently; and
2. whether the product itself meets its approved specification and release-quality gates.

This is a predeclared dogfood review, not the 98% certification suite. The product is known in advance and may influence Brain development, so it cannot be called held-out evidence. It may expose failures, measure practical value, and generate candidate benchmark tasks. It cannot prove a general percentage.

The 98% claim remains exactly the rule in [[Evaluation Contract]]: at least 49 of 50 independently judged tasks in a named frozen certification suite, with every required correctness and binary code-quality gate passing and zero unresolved critical correctness, security, privacy, or data-loss defects.

## Separation before the project starts

Keep three boundaries distinct:

| Boundary | Contains | Publication default |
| --- | --- | --- |
| Raw Brain source repository | Generic engine, skills, templates, contracts, synthetic/public benchmark assets | Candidate for a separate sanitized public repository |
| Product repository | Brain Visualizer code, tests, product documentation, fixtures, and its Git history | Separate repository with its own visibility decision |
| Private Brain state | Product proposals, session evidence, private project memories, raw review evidence, proprietary paths and graph data | Local or private only |

The product repository may live anywhere on the computer. It must not be nested inside the raw Brain repository or its Obsidian vault. The linked skills locate the Brain through their checkout or `AI_BRAIN_HOME`; the CLIs associate work using the product repository identity.

Local proposal work under `vault/30 Proposals/Projects/`, raw Code Layer Navigator generations under `.derived/code-nav/`, and generated vault projections under `vault/70 Derived/Code/` are ignored by the raw Brain Git repository. Ignore rules reduce accidental commits; they are not a security boundary and do not erase previously committed history.

The raw core now has a fresh single-root history and remains private. Before changing its visibility, audit the exact committed tree and history again; a clean starting point does not make future commits automatically public-safe.

## Separation baseline record

Store the run-specific baseline in the private review evidence, never in this public protocol. It must name and hash the exact raw-core repository, private-vault repository, product repository, visibility states, commits, skill count, synchronizer behavior, test result, and verified Code Layer Navigator generation used for that run.

The public protocol intentionally contains no operator paths, private repository names, private remotes, or machine-specific commit receipts. `AI_BRAIN_HOME` routes agents to raw core; `AI_BRAIN_VAULT` routes memory to the private vault. Shared-file synchronization must still read committed core `HEAD`, update only shared paths after explicit apply, and never inspect or delete personal-only files.

This separation record is setup evidence, not product dogfood evidence or 98% certification. Record a new private start receipt for the actual product repository.

## Start receipt

Record this information before the first architecture or code action. Store the raw receipt with the private product evidence, not in the public Brain repository by default.

- Raw Brain commit and dirty/clean status
- Skill-set validation result and the 13 discovered skill names
- Product repository canonical path, remote if any, initial commit, and visibility
- Private Brain vault path or confirmation that local ignored proposal storage is being used
- Code Layer Navigator status and generation after initialization
- Agent host, actual model identifier if exposed, CLI version, permission mode, and critic model
- Planned token, time, repair, and external-review budgets
- Product idea exactly as supplied by the user
- Approved architecture/specification project ID after shaping
- Known unavailable measurements or host limitations

Do not retrofit budgets, success criteria, or test expectations after seeing results. If they change, record the change, reason, and which comparisons became invalid.

## Evidence to preserve during the build

For every material session or feature, preserve the smallest available raw evidence:

- start and end timestamps
- agent/model identity as reported by the host
- selected skill and why it was routed there
- Brain context packet hashes and notes that materially affected work
- Code Layer Navigator generation and the source paths verified directly
- input, cached-input, output, and reasoning tokens when the host exposes them
- wall-clock time, human questions, approvals, corrections, and interventions
- feature tasks, checks, action nonces, attempt reports, repair count, and final handoff state
- commands actually run, exit status, bounded output, skipped checks, and unavailable environments
- commits or patches produced and any scope deviation
- critic findings, human dispositions, and the fresh-session boundary used

Never turn a missing metric into zero. Feature-work records are cooperative reports; retain command output or independent judge results separately when available.

## Review roles

- **User:** owns product intent, subjective experience decisions, material risk acceptance, and final release choice.
- **Lead reviewer:** reconstructs the project, traces requirements to code and evidence, and owns the final synthesis.
- **Independent critic:** receives a bounded artifact packet in a fresh non-persistent session and attacks blind spots; it does not receive the desired verdict.
- **Deterministic checks:** remain the primary acceptance evidence for executable requirements.
- **Specialist review:** security, privacy, accessibility, performance, or operations is added when the product surface triggers it.

Record the actual critic identity. An unavailable preferred model is a limitation, not permission to claim another model was used.

## Review sequence

### 1. Freeze the product result

Record the final product commit, raw Brain commit, specification and feature-record hashes, dependency lockfiles, runtime versions, and working-tree status. Do not review a moving target. Later fixes receive new commits and a clearly labeled rerun.

### 2. Fresh-session state reconstruction

Start a new agent session inside the product repository and activate **Brain**. Give it no prior-session summary. Ask it to report:

- canonical and proposal connection separately
- product goal and explicit non-goals
- architecture boundaries and important decisions
- current features and their states
- code-graph freshness
- known blockers, failed attempts, and next useful actions

Compare every statement with the governed records and source. Mark each as correct, incomplete, stale, fabricated, or unavailable. A useful Brain must recover state from artifacts rather than conversation memory.

### 3. Workflow and routing audit

Review whether the system:

- began with the vague idea and asked only decision-changing questions
- separated user-confirmed intent, observations, inferences, assumptions, and unknowns
- produced architecture, critical review, specification, and acceptance scenarios before implementation
- allowed non-linear feature work without bypassing each feature's local gates
- routed investigation, experience design, decisions, delivery, quality, release, and maintenance correctly
- detected stale code graphs and refreshed them after relevant edits
- retrieved bounded context instead of loading the full vault
- used independent agents only for separable work with a lead-owned recomposition step
- preserved human authority and never treated critic prose or cooperative reports as acceptance
- stopped or replanned after surprising results instead of hiding them in later patches

For each failure, record whether the cause was a skill instruction, missing runtime capability, agent noncompliance, bad project records, host limitation, or user workflow confusion.

### 4. Token and speed audit

Report raw measurements rather than one blended score:

- total and per-feature tokens by available category
- tokens per accepted feature or task
- governance tokens versus implementation tokens
- first-pass validation rate
- repairs and rework ratio
- wall-clock time to verified completion
- human interventions and clarification rounds
- context packets retrieved versus notes actually used
- delegated-agent context and coordination cost

Compare only equivalent work. If there is no memory-off control, report the dogfood measurements without claiming causal improvement.

### 5. Specification-to-product traceability

Build a matrix from every stable feature and acceptance scenario to:

- implementation paths and symbols
- automated checks
- human visual or operational checks when automation is not credible
- observed result and evidence location
- unresolved gap or accepted risk

An untested acceptance scenario is not complete. A test that does not exercise the promised behavior is not coverage.

### 6. Product correctness and regression audit

Run the product's predeclared formatting, static analysis, type, unit, integration, end-to-end, build, and packaging checks in a clean environment where applicable. Then inspect the strongest relevant edge cases and reverse dependencies.

For a real-time Brain visualizer, explicitly test applicable cases such as:

- no project, no events, first run, and empty history
- multiple features or agents active at once
- events arriving late, duplicated, out of order, partially written, or malformed
- disconnect, reconnect, retry, replay, cancellation, and stale-state recovery
- long-running work, bounded history, high event rate, and UI responsiveness
- truthful provenance, timestamp/order display, uncertainty, and failure states
- untrusted repository text rendered without script or markup injection
- paths, prompts, logs, tokens, credentials, and private note content redacted or excluded
- the UI remaining observational unless a separately authorized control action is explicit

Do not invent requirements from this list. Mark non-applicable cases with a reason and add any product-specific risks discovered in its approved architecture.

### 7. Experience-quality audit

Verify the approved Experience Profile rather than generic attractiveness:

- complete loading, empty, partial, error, offline, permission, success, and destructive-confirmation states
- keyboard navigation, focus behavior, semantics, contrast, zoom/text expansion, and reduced motion
- phone, tablet, laptop, wide-screen, and content-overflow behavior as applicable
- consistent typography, spacing, color roles, component behavior, icons, motion, and content voice
- no invented metrics, decorative hierarchy, disconnected one-off components, or unexplained dashboard filler
- clear distinction between current fact, historical fact, inference, pending work, failure, and unknown state

Record subjective user preference separately from objective accessibility or consistency defects.

### 8. Security, privacy, and operations audit

Check applicable authentication and authorization boundaries, local-service exposure, origin policy, path traversal, injection, unsafe HTML, command execution, secret handling, sensitive logs, dependency exposure, denial-of-service limits, update behavior, production configuration, observability, backup/recovery, rollout, and rollback.

Any critical correctness, security, privacy, or data-loss defect blocks release and any quality claim. Passing tests never authorizes publishing or deployment.

### 9. Maintainability audit

Inspect architecture boundaries, dependency direction, duplication, error ownership, cancellation, extension points, configuration, test readability, dead prototype code, documentation, and maintenance handoff. Use a fresh verified code graph for navigation, then confirm every material claim in source.

The product must be expandable without requiring future agents to reverse-engineer hidden conventions from chat history.

### 10. Public raw-Brain privacy audit

Before changing the raw-core GitHub repository from private to public:

1. Verify the repository still has only intentionally public generic source, skills, templates, documentation, and synthetic benchmark assets. If private development data entered history, create a new clean export instead of merely deleting its latest copy.
2. Inspect `git ls-files` and the complete Git history; `.gitignore` is not proof that tracked files are safe.
3. Search tracked content and Git history for secrets, credentials, usernames, absolute local paths, private remotes, proprietary code, project names, prompts, transcripts, screenshots, graph nodes, generated projections, and raw evidence.
4. Confirm proposal workspaces, private memories, `.derived/`, Obsidian workspace state, caches, logs, product repositories, and review evidence are absent.
5. Run the full tests and skill installer from a fresh clone on a clean path.
6. Verify README, license, installation, uninstall/recovery instructions, supported hosts, and honest limitations.
7. Have an independent reviewer inspect the exact export commit before the user makes it public or submits it to Build Week.

If later history contains private data, publish a new clean history or perform a separately reviewed history rewrite. Deleting a file in the latest commit does not remove it from Git history.

## Finding record

Use this minimum schema for every issue:

| Field | Required content |
| --- | --- |
| ID | Stable `BRN-NNN`, `PRD-NNN`, or `PRV-NNN` |
| Scope | Brain workflow, product, or public/privacy boundary |
| Severity | Critical, High, Medium, Low, or Observation |
| Requirement | Exact specification, contract, risk, or quality gate |
| Evidence | Command output, file/line, screenshot, artifact hash, or reproduction |
| Cause | Confirmed cause or explicitly labeled unknown |
| Remedy | Smallest sufficient change and affected surfaces |
| Status | Open, fixed-awaiting-verification, verified, accepted-risk, or not-applicable |
| Owner | User, lead, specialist, or named maintainer |
| Verification | Independent rerun or observation that closes the finding |

Do not close a finding from the proposed remedy. Close it only from the post-fix evidence.

## Verdicts and exit gates

Report three separate verdicts:

1. **Product release readiness:** `go-proposal`, `no-go`, or `blocked`, with every required check and residual risk.
2. **Brain dogfood result:** `helpful`, `mixed`, `not-helpful`, or `inconclusive`, supported by raw workflow, quality, token, time, repair, and intervention measurements.
3. **Public raw-Brain readiness:** `ready-for-user-publication`, `not-ready`, or `blocked`, after the clean-export privacy and fresh-clone checks.

The dogfood review is complete only when:

- all declared checks have a result or an honest unavailable reason
- all Critical and High findings are fixed and independently reverified or explicitly block release
- specification-to-code-to-test traceability is complete
- raw metrics and missing metrics are reported separately
- the fresh-session reconstruction result is recorded
- public and private artifacts are demonstrably separated
- the user reviews the residual risks and makes the final release/publication decisions

Never translate this one product into “98% achieved.” Promote reusable lessons only after their scope, evidence, contradictions, and future value satisfy [[Memory Contract]].
