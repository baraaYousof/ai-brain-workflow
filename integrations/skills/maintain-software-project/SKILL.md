---
name: maintain-software-project
description: Maintain and evolve an existing Brain-managed software project through bounded bug fixes, dependency updates, refactors, technical debt, incidents, performance work, and expansion while preserving feature evidence, decisions, code-graph freshness, and extension points. Use for ongoing work after or between feature deliveries when the request is not simply a new vague project.
---

# Maintain Software Project

Keep the product healthy without creating an ungoverned shortcut around feature delivery.

## Orient and classify

Reuse the current `brain` orientation. If this skill was activated directly, run `brain` once for read-only orientation and return here without asking it to choose another route. Establish code-graph freshness, and read the smallest relevant maintenance handoff, decision slice, failure history, and source neighborhood. Classify the request:

- unexplained behavior or incident -> `investigate-software` first
- material user-visible behavior, public interface, architecture, security, migration, data model, dependency, permission, or multi-component change -> create or amend a specification feature, then use `deliver-software-feature`
- bounded implementation-preserving repair or upkeep -> use the existing feature/task boundary when one applies; otherwise propose a bounded maintenance item with explicit checks
- project-wide choice -> `govern-project-decision`

Do not label a feature as maintenance merely to bypass planning, review, or human approval.

## Preserve maintainability

Before editing, identify the invariant to preserve, affected consumers, rollback, and observable done condition. Prefer the smallest reversible change that follows current architecture. Do not mix cleanup with behavior changes unless the shared verification surface makes separation less safe and the scope is explicit.

Use existing dependencies and conventions. Adding or upgrading a dependency, changing a lockfile, running a migration, or altering externally visible behavior follows its normal authorization gate. After authorized edits, refresh the Code Layer Navigator and verify reverse dependencies and relevant checks.

If two attempts expose new unexplained symptoms or the workaround grows beyond the component boundary, stop and reopen investigation or planning. Do not accumulate patches around an unverified cause.

## Update the handoff

Record what changed, exact evidence, extension points, invariants, known limits, follow-ups, decisions, rollback, and ownership through the existing feature delivery handoff where available. Records are cooperative observations; they do not accept the product. Return the next non-linear actions rather than declaring the project finished forever.
