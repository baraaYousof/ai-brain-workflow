---
name: govern-project-decision
description: Analyze, propose, record, reject, or supersede a project-scoped software decision with alternatives, evidence, affected work, and the correct human and canonical-memory boundaries. Use for material product, architecture, security, migration, interface, dependency, or cross-feature choices at any point in Brain-managed work.
---

# Govern Project Decision

Make a decision traceable without letting an agent manufacture authority.

## Find the correct record

Reuse the current `brain` orientation. If this skill was activated directly, run `brain` once for read-only orientation and return here without asking it to choose another route. Then classify the decision:

- During project shaping, use the stable `DEC-NNN` architecture-decision block in `10 Architecture Draft.md`; a changed material decision requires a current critical review and human planning-ready decision.
- After a feature workspace has created `35 Project Decision Ledger.md`, use the `deliver-software-feature` decision workflow and its exact input schema. Do not reproduce or bypass that schema here.
- A proposal ledger is project-local context. It does not replace a canonical ADR. Write or amend a canonical ADR only when the user explicitly authorizes that canonical change and repository instructions allow it.

If no governed record surface exists, return a decision proposal and the missing setup step. Do not create an ad hoc second ledger.

## Decide proportionally

State the decision question, owner, deadline if any, constraints, evidence, and affected features. For a material choice, compare at least the strongest viable alternative and the cost of deferring. For a reversible local convention, avoid ceremonial alternatives that add no information.

Test the riskiest assumption early when a bounded observation or `investigate-software` mission can change the choice. Label user preference, observed repository facts, inference, and assumption separately.

Product, architecture, security, privacy, migration, public-interface, dependency, material-cost, and irreversible choices require the appropriate human decision. An agent may recommend and challenge with evidence but cannot choose on the user's behalf.

## Propagate impact

Use fresh code-graph impact only as navigation, then verify affected source, tests, specification slices, feature plans, release assumptions, and maintenance notes directly. A changed source feature must use the existing refresh workflow; do not let a stale approved plan survive silently.

Record rejection or supersession as a new traceable decision state. Never delete the old choice or rewrite history. Finish with the decision status, decider, evidence, affected records, required refreshes, and unresolved consequences.
