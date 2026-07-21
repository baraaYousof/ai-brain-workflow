---
name: release-software-product
description: Assess whole-product release readiness from bounded feature evidence, cross-feature checks, production configuration, migration order, observability, rollout, rollback, documentation, and unresolved risks. Use when the user asks whether a Brain-managed product is ready to publish, ship, deploy, launch, or hand to operators; this skill prepares a go/no-go proposal but never deploys or accepts the product.
---

# Release Software Product

Assemble a release decision packet without converting reported feature results into independent acceptance evidence.

## Establish release scope

Reuse the current `brain` orientation. If this skill was activated directly, run `brain` once for read-only orientation and return here without asking it to choose another route. Require the user to identify the intended version, environment, included features, excluded work, and desired release action. A release assessment is read-only by default. Deployment, publishing, spending, external communication, protected-branch merge, and irreversible migration require separate explicit authorization.

For a matched proposal, run its structural check and check only included feature records. For a canonical-only project, retrieve the bounded canonical project and feature records through `ai-development-brain`; do not pass a canonical project ID to the proposal helper. Label absent governed delivery evidence as a readiness gap. Preserve these distinctions:

- `handoff_declared_structural` is a human-declared feature handoff.
- `all_validations_reported_passing` describes cooperative recorded observations.
- `semantic_quality_verified` remains false unless a separate declared authority establishes it.
- Brain benchmark quality is unrelated to one product release.

## Build the readiness matrix

Use `assure-software-quality` at product scope. Reuse feature checks, then add only cross-feature and environment checks that are missing. Cover integration behavior, security/privacy, accessibility, performance, production configuration, secrets, data migration and rollback, monitoring and alerting, backup/recovery, compatibility, operator documentation, user-facing limitations, and support ownership as applicable.

Every readiness item is `ready`, `not-ready`, `blocked`, `accepted-risk`, or `not-applicable`, with evidence and an owner. Accepted risk requires the correct human. A green matrix with untested production assumptions is not a release recommendation.

## Recommend without acting

Return `go-proposal`, `no-go`, or `blocked`, the exact blockers, rollback triggers, residual risks, and the separate authorization needed for any external action. Re-read the requested release scope before reporting. Do not deploy, publish, merge, modify production data, or call external services.
