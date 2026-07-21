# Production architecture map

This is the code-review map for AI Development Brain. Start with the entrypoint named by the task, then follow only the owning module and its tests.

| Area | Responsibility | Primary entrypoint | Tests |
| --- | --- | --- | --- |
| Context | Read-only governed retrieval and vault access | `bin/ai-brain.mjs` → `src/brain/` | `test/brain/brain-cli.test.mjs`, `test/brain/vault-access.test.mjs` |
| Project shaping | Intake, phase-isolated exact context, architecture, engineering constitution, critic record, specification, readiness | `scripts/project-draft.mjs` → `src/planning/` | `test/brain/project-draft.test.mjs` |
| Feature delivery | Exact task cards, implementation plans, nonce/evidence chains, validation, completion review, maintenance | `scripts/feature-work.mjs` → `src/delivery/feature-work.mjs` → `src/delivery/feature/` | `test/brain/feature-work.test.mjs` |
| Code navigation | Derived module graph, impact, and context packets | `scripts/code-nav.mjs` → `src/navigation/` | `test/brain/code-nav*.test.mjs` |
| Integrations | Working-vault routing and local adapter boundaries | callers → `src/integrations/` | focused tests under `test/brain/` |
| Repository engineering | Human-review surface and structural conformance | `scripts/check-repository-structure.mjs` → `src/engineering/` | `test/brain/repository-structure.test.mjs` |
| Benchmark | Isolated evaluation, preflight, and judge plumbing | registered scripts → `benchmark/`, benchmark source | `test/benchmark/` |

## Feature-delivery data flow

```text
Specification + Engineering Constitution
                 |
                 v
       immutable full Task notes
                 |
                 v
      reviewed Implementation Plan
                 |
                 v
        Execution evidence chain
                 |
                 v
       Test / Validation evidence
                 |
                 v
          Completion Review
                 |
                 v
       Maintenance + Human Handoff
```

The Contract binds the source, frozen constitution, task manifest, lifecycle, and authoritative evidence head. Execution and Verification are separate files but share one globally ordered chain. Human-facing production documentation stays in the repository; the vault remains governed AI memory.

Project shaping uses `src/planning/project-draft.mjs` for proposal storage and structural state, `src/planning/shaping-context.mjs` for exact phase packets, phase selection, and packet-only replay profiles, and `src/planning/cli.mjs` for the public command contract. A resume receipt binds `next_phase` and `source_fingerprint` to a complete self-hashed packet. Conversation history is deliberately not an input: each phase starts fresh, while exact durable notes preserve all requirements and critic decisions.

`src/delivery/feature-work.mjs` is the compatibility facade. `src/delivery/feature/service.mjs` owns the serial state machine and atomic record coordination; `src/delivery/feature/task-records.mjs` owns canonical task payloads, manifests, hashes, and legacy task conversion. CLI parsing remains in `src/delivery/cli.mjs`. Keeping those boundaries explicit prevents task semantics, command parsing, and canonical hashing from becoming one unreviewable entrypoint.

## Boundaries that must not blur

- Planning and delivery helpers record proposals; they do not execute production commands.
- Code navigation is derived and freshness-gated; source remains authoritative.
- Same-user reports are cooperative evidence and cannot become product acceptance by naming.
- Public raw Brain and private working vault have separate ownership and Git histories.
- Benchmark assets are not ordinary context and must not leak into product work.
