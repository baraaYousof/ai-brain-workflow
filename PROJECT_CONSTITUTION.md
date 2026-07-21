# AI Development Brain project constitution

This file is the engineering contract for the production repository. Human reviewers should read this after [README.md](README.md), then use [docs/architecture.md](docs/architecture.md) to locate the relevant module. The Obsidian vault contains governed product memory; it is not a substitute for clear production code.

## Technology stack

- Node.js 22 or newer.
- Dependency-free ECMAScript modules for production CLIs and validators.
- Node's built-in test runner.
- Obsidian-flavored Markdown for governed records and templates.
- PowerShell examples are documentation only; runtime modules remain cross-platform Node.js.

## Repository layout

```json brain-repository-layout
{
  "version": 1,
  "technology_stack": [
    {
      "name": "Node.js",
      "role": "Dependency-free CLI and validation runtime",
      "version_policy": ">=22"
    },
    {
      "name": "Obsidian Markdown",
      "role": "Inspectable governed memory and workflow records",
      "version_policy": "Repository-validated syntax"
    }
  ],
  "reviewer_files": [
    "README.md",
    "AGENTS.md",
    "PROJECT_CONSTITUTION.md",
    "docs/architecture.md"
  ],
  "source_roots": [
    "src",
    "bin",
    "scripts"
  ],
  "test_roots": [
    "test"
  ],
  "frontend": {
    "applicable": false,
    "root": null,
    "not_applicable_reason": "The Brain is a local CLI and Obsidian-record system; it has no production frontend runtime."
  },
  "backend": {
    "applicable": false,
    "root": null,
    "not_applicable_reason": "The Brain has no server or remote service; its local application modules are declared under source_roots."
  },
  "architecture_map": "docs/architecture.md",
  "entrypoints": [
    {
      "name": "Brain context CLI",
      "path": "bin/ai-brain.mjs",
      "purpose": "Retrieve bounded governed context."
    },
    {
      "name": "Project shaping CLI",
      "path": "scripts/project-draft.mjs",
      "purpose": "Create and validate project proposals."
    },
    {
      "name": "Feature delivery CLI",
      "path": "scripts/feature-work.mjs",
      "purpose": "Record task, plan, execution, verification, review, and maintenance phases."
    },
    {
      "name": "Code Navigator CLI",
      "path": "scripts/code-nav.mjs",
      "purpose": "Build and query the derived repository graph."
    }
  ],
  "commands": [
    {
      "kind": "structure",
      "applicable": true,
      "command": "npm run check:structure",
      "not_applicable_reason": null
    },
    {
      "kind": "test",
      "applicable": true,
      "command": "npm test",
      "not_applicable_reason": null
    },
    {
      "kind": "lint",
      "applicable": false,
      "command": null,
      "not_applicable_reason": "The dependency-free repository currently relies on parser checks, structural validation, and tests; adding a linter is a governed dependency decision."
    },
    {
      "kind": "typecheck",
      "applicable": false,
      "command": null,
      "not_applicable_reason": "Production modules are JavaScript without a separate static type layer."
    },
    {
      "kind": "build",
      "applicable": false,
      "command": null,
      "not_applicable_reason": "The distributed source runs directly on Node.js and has no build artifact."
    },
    {
      "kind": "format",
      "applicable": false,
      "command": null,
      "not_applicable_reason": "Formatting is review-enforced until a formatter dependency is governed."
    }
  ]
}
```

## Module rules

- `src/brain/` owns read-only context access and retrieval.
- `src/planning/` owns project shaping proposals.
- `src/delivery/` owns feature task, plan, evidence, review, and maintenance records.
- `src/navigation/` owns derived code-graph behavior.
- `src/integrations/` owns provider-neutral local adapters such as vault routing.
- `src/engineering/` owns production-repository structural checks.
- `benchmark/` and benchmark-specific source remain isolated from ordinary retrieval and feature work.
- `bin/` and `scripts/` are thin entrypoints; domain behavior belongs in `src/`.

Dependencies flow from entrypoints to domain modules and from domain modules to small shared adapters. Domain modules do not import scripts, tests, provider SDKs, or network clients. A feature helper may record commands but never execute them.

## Naming and code shape

- Use descriptive kebab-case file names and stable domain nouns.
- Keep public CLI commands and JSON fields explicit and versioned when compatibility changes.
- Prefer one responsibility per module. Extract reusable canonicalization, schema, migration, or storage behavior instead of adding unrelated branches to an entrypoint.
- Avoid `utils` and `helpers` dumping grounds; name modules after the rule they own.
- Comments explain invariants and non-obvious safety boundaries, not line-by-line mechanics.

## Tests and review

- Every behavior change needs proportional positive, negative, tamper, and regression coverage.
- Run `npm run check:structure` and `npm test` before handoff.
- Hash, nonce, migration, privacy, and authority claims need adversarial tests.
- A structural pass never means semantic acceptance, release readiness, or deployment authority.
- Reviewer-facing changes update README, this constitution, and the architecture map when their statements would otherwise drift.

## Errors, security, and configuration

- Emit typed, bounded errors. Do not leak secrets, full private paths, or unbounded transcripts.
- No production module may add hidden network behavior, provider clients, child-process execution, or new runtime packages without an ADR and review.
- Configuration precedence and fail-closed boundaries are explicit and tested.
- Generated graphs and proposal evidence remain derived or private according to their contracts.

## Maintenance

Each completed feature records boundaries, invariants, known limits and risks, regression commands, reviewer/maintainer entrypoints, extension points, rollback, and what was not verified. Durable architecture changes require an ADR under `vault/50 Decisions/`.
