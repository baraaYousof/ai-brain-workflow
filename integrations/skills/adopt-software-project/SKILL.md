---
name: adopt-software-project
description: Connect an existing software repository to the AI Development Brain by recovering its current behavior and architecture as governed proposals without redesigning or implementing changes. Use when Brain repository resolution reports no project match and the user chooses to adopt, onboard, document, or understand existing code.
---

# Adopt Software Project

Recover what exists before proposing what should change.

## Confirm the boundary

1. Reuse the current `brain` orientation. If this skill was activated directly, run `brain` only for its read-only opening checks and return here without asking it to choose another route.
2. If canonical status reports a project match, stop adoption and resume that known project. A missing proposal alone does not make a repository unknown.
3. If proposal resolution returns one match, stop adoption and resume that project through `brain`.
4. If either surface reports several matches, require the user to select one. Do not create another proposal.
5. If the repository is empty and the user has only an idea, use `shape-software-project` instead.
6. Confirm the user's short description of the product and the reason for adopting it. The user is authoritative for intent; code is authoritative for current behavior.

## Recover bounded evidence

Use `ai-development-brain` for any applicable global or canonical project context. Then use `navigate-codebase`: establish graph freshness, initialize only when absent, and retrieve the smallest entrypoint, dependency, test, and impact packets that answer the adoption questions. Verify every claim against source files and executable checks when safe.

Classify findings explicitly:

- **observed**: read from source, configuration, tests, or command output in this session
- **user-confirmed**: product purpose or preference supplied by the user
- **inferred**: the best explanation of observed structure, with its evidence
- **unknown**: missing intent or behavior that could change the architecture

Do not modernize, rename, refactor, add dependencies, or repair defects during adoption. Record discovered risks as risks, not as hidden scope.

## Reuse project shaping

Use `shape-software-project` to create the normal Intake, Architecture Draft, critical review, and Specification Draft for the existing repository. Preserve the user's adoption statement as the original idea. Describe the as-is system before any proposed evolution, identify uncertain boundaries, and keep recovered behavior separate from desired behavior.

Planning readiness still requires the existing structural check, current critical review, and explicit human decision. Adoption grants no implementation, acceptance, or canonical-memory authority.

## Return

Report the project ID, proposal path, observed system boundary, important unknowns, code-graph state, structural blockers, and available non-linear actions. Never claim the recovered architecture is complete merely because the proposal is structurally valid.
