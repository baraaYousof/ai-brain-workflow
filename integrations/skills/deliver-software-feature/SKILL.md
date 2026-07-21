---
name: deliver-software-feature
description: Plan, critically review, record implementation attempts, validate, repair, and create a maintainable handoff for one FEAT-NNN item from an AI Development Brain planning-ready project. Use when turning a project specification feature into bounded tasks, resuming feature work, recording project decisions or reported check evidence, controlling repair loops, or preparing a human-declared maintenance handoff.
---

# Deliver Software Feature

Deliver one specification feature through a small, inspectable proposal workflow. Keep source code and repository history authoritative. Never turn cooperative records into claims of correctness, acceptance, release readiness, or canonical memory.

## Resolve the helper

Use the `ai-development-brain` skill first to retrieve any architecture, decisions, safety rules, and project state that can change the feature plan.

Resolve `<brain-root>` once. Use `AI_BRAIN_HOME` when set; otherwise follow this skill directory to its checkout. The dependency-free helper is:

`node <brain-root>/scripts/feature-work.mjs`

It requires Node.js 22 or newer. It needs no install, daemon, MCP, provider SDK, or network connection. The helper never opens the software repository, runs a plan command, launches an agent, or transmits a critic packet.

The helper requires a private working vault selected by explicit `--vault`, `AI_BRAIN_VAULT`, or `~/.ai-development-brain/config.json`. A typed routing failure is a stop condition; never point the helper at `<brain-root>/vault` to bypass it. This keeps feature contracts, attempts, validation tails, and decisions out of the bundled raw vault.

Read [references/input-schemas.md](references/input-schemas.md) before the first mutation in a feature mission. Use `--input -` and send exactly one JSON object on stdin; do not place detailed or sensitive payloads in shell arguments.

## Start or resume safely

Run `check` first when the feature records may already exist:

`node <brain-root>/scripts/feature-work.mjs check --project <project-id> --feature FEAT-NNN`

On a new feature, confirm the parent project has `planning_ready_structural: true`, inspect only the selected feature and mapped `AC-NNN` scenarios, classify every scope flag, and call `start`. Any security, privacy, migration, data-model, public-interface, dependency, permission, irreversible, multi-component, or architecture flag forces the deliberate route. Choosing deliberate voluntarily is allowed; forcing fast is not.

Feature data stays in small, purpose-specific proposal records:

- one shared `35 Project Decision Ledger.md`
- `40 FEAT-NNN Contract.md`
- one immutable `42 FEAT-NNN TASK-NNN.md` note per complete task
- `46 FEAT-NNN Implementation Plan.md`
- `43 FEAT-NNN Execution.md`
- `44 FEAT-NNN Verification.md`
- `45 FEAT-NNN Maintenance.md`

The numeric filenames preserve compatibility while the semantic workflow is Specification -> Tasks -> Implementation Plan -> Execution -> Verification -> Completion Review -> Maintenance -> human handoff. `41 FEAT-NNN Delivery.md` is legacy-only and is retained byte-for-byte when a safe migration is possible. Never create a new combined Delivery note.

The Contract is the sole lifecycle-status and evidence-head authority. Its feature slice, frozen Engineering Constitution, route, exact task manifest, and global evidence chain are hash-bound. Inspect the production repository with the Code Layer Navigator and source tools before choosing paths or symbols. The Constitution must declare the actual stack, reviewer entrypoints, commands, source/test roots, and any justified frontend/backend non-applicability; portable anchor syntax alone is not repository evidence.

If a human refreshes a changed feature slice, treat the resulting plan hash as a new delivery surface. Earlier attempt, validation, and repair reports remain history but cannot satisfy the refreshed feature's dependency, completion, or handoff checks.

## Record complete tasks before planning execution

Create stable dense `TASK-NNN` records and call `tasks` first. Each task is its own complete, high-quality Obsidian note/card—not a summary, index row, or human-only rewrite. It states one inspectable outcome, dependencies, exact `AC-NNN` clauses, exact `CONST-NNN` rules, intended repository paths/symbols, risk, and any enabling reason. Its note contains exact backlinks to the Specification, Engineering Constitution, feature Contract, and later Implementation Plan. Every acceptance scenario needs task coverage, every task needs at least one constitution rule, intended paths must fit the frozen repository layout, and dependencies must be acyclic. Task meanings are immutable once recorded; abandon and replace the feature instead of silently rewriting them.

Only after all task notes exist, create the separate HOW record with `plan`. Give a topological `task_order`, concrete execution steps per task, and stable dense `CHECK-NNN` records. Every source acceptance scenario needs predeclared-check coverage and every check must be assigned to a task. Every plan includes both a production-structure check and a maintainability/reviewer-readability check in addition to the relevant tests, security, lint, type, build, or inspection checks. Commands are descriptions only; the helper never executes them. Test the riskiest decision-changing assumption as early as dependencies allow.

Use count budgets as hard limits. Token and elapsed-time fields are advisory observations. Do not add parallel branches, swarms, or speculative abstractions. The current workflow intentionally issues only one action nonce at a time.

## Critically review before deliberate work

For a deliberate plan, issue a `review` nonce and generate a local `packet`. The packet contains the exact frozen feature/specification slice, cited constitution rules, complete task records, and separate implementation plan. It never substitutes summaries. If the exact packet exceeds its bound, decompose the task set; truncation is forbidden. Before sending the packet to an independent critic, obtain explicit user consent for that packet and warn the user to remove secrets, credentials, personal data, and unnecessary proprietary material. Packet generation itself never sends anything.

Use one fresh, cleared, non-persistent critic session per mission. Use the strongest suitable independent critic the user requested or the environment makes available; record its actual identity without inventing a version. Do not carry its growing context into the next mission. Ask it to attack feasibility, hidden scope, interface and data risks, security, recovery, task dependencies, predeclared checks, repair strategy, and maintenance. Treat its prose as advice, not authority.

Record the critic result with the same review nonce. Use dense `F-NNN` findings and disposition every finding. Critical and High dispositions require a human. If the plan changes, the old packet, nonce, and review cannot approve the new plan: create a fresh review mission. Never exceed three review records.

A human must move a deliberate plan to `planned` using `approve-deliberate-plan`. A fast plan can move to `planned` without that confirmation, but any explicit user policy requiring an independent critic still applies. Then transition to `in-delivery` before repository work.

## Record work without confusing records for evidence

Before each repository action, issue exactly one nonce:

1. `attempt` binds to one task. Respect dependencies and attempt counts.
2. Work in the user-authorized project repository using the active coding agent. The helper is not the executor.
3. Record the result with the same live nonce, full repository commit, changed paths, bounded transcript tail, and explicit `reported_status`. Changed paths must remain inside both the task's declared paths and the frozen repository layout.
4. `validation` binds to one predeclared check after its assigned tasks have completed attempt reports. Run the check outside the helper, then record `reported_exit` and `reported_result` with the same nonce.
5. `repair` binds to one failed or blocked attempt/validation report. The helper computes the failure fingerprint, rejects repeats, and enforces two repairs on fast routes or three on deliberate routes.

After each meaningful repository action, compare the observed result with the expected result. A surprising result pauses execution and reopens investigation or planning; do not hide it inside the next patch. Before any completion report, re-read the original request and execute the declared success checks rather than reporting what the plan intended.

All execution and validation entries are self-reported cooperative observations in separate Execution and Verification notes, joined by one globally sequenced hash chain whose authoritative head is in the Contract. A nonce proves only that the local helper issued and consumed a matching record slot; it is not a security credential and cannot prove that a command ran. A live nonce expires after 30 minutes; historical integrity uses its recorded issuance, expiry, and event timestamps rather than the current clock. Never fabricate a transcript, commit, exit code, or result. If a task cannot proceed, transition the feature to `blocked` and return control to the user rather than inventing progress.

If an issued action should not proceed, consume it explicitly with `void`, the same actor, a reason, and `void-issued-action`. Do not delete a nonce or invent a placeholder attempt merely to unblock the serial workflow.

Use exact, token-efficient slices instead of rereading the feature workspace:

`node <brain-root>/scripts/feature-work.mjs slice --project <project-id> --feature FEAT-NNN --kind <contract|plan|task|events|failures|verification|maintenance|handoff> [--id TASK-NNN]`

A task slice contains the exact task, exact mapped specification scenarios, exact cited constitution clauses, exact implementation-plan steps/checks, and all relevant evidence. If that complete packet exceeds the bound, the helper fails instead of summarizing or truncating it.

## Preserve decisions and hand off maintenance

Record project-local choices through `decision`. Product, architecture, security, and migration decisions require a human recorder. The proposal ledger never replaces a canonical ADR; link a later ADR explicitly when one exists.

After every task has a latest completed attempt and every check has a latest passing validation, transition to `in-review`. Issue `completion-review`, generate its exact packet bound to the tested evidence head, and record a fresh independent critic result. A `stop` verdict, undispositioned finding, stale evidence head, or unresolved repair blocks handoff. Critical and High findings still require human disposition. Only a human may choose the explicit `escalated` route.

Only after completion review may a human declare `handoff-declared`, using `declare-maintenance-handoff`. The separate Maintenance note must cover owner, boundaries, extension points, invariants, known limits and risks, follow-ups, code anchors, decision references, regression commands, next-maintainer entrypoints, rollback, and an explicit list of what was not verified. This is a maintenance surface, not proof of acceptance.

Report the final helper fields exactly: `handoff_declared_structural`, `all_validations_reported_passing`, and `semantic_quality_verified: false`. A separate product/release authority still decides acceptance or deployment. This workflow cannot establish the brain's 98% benchmark target.

## Recovery and privacy

The helper uses create-only files, per-feature locks, optimistic rewrite checks, dense IDs, canonical task payload hashes, a manifest, and hash chains to catch accidental overwrites, deletion, reordering, nonce reuse, stale plans, source drift, and constitution drift. These are cooperative local safeguards, not protection against a same-user editor who deliberately rewrites every hash. Use Obsidian File Recovery or private version control for recovery.

For a legacy combined Delivery record, run `migrate` only with explicit human confirmation. Automatic migration is limited to intact `proposed` or `blocked` features with no issued nonce or delivery evidence. It retains the legacy file unchanged, records its hash and one migration lineage event, creates the new records, and commits the Contract last. It refuses in-flight or completed history rather than inventing a completion-review chain. A current-layout rerun is idempotent; a foreign target-file collision fails closed.

Project proposal workspaces are ignored by this public repository by default because they can contain sensitive ideas and transcript tails. Never force-add them to a public commit. On resume, run `check`, inspect its blockers and one relevant slice, and continue with a new agent/critic session rather than loading the complete historical conversation.
