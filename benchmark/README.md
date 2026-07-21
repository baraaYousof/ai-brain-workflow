# Benchmark controller

This directory contains the executable registration and controller-only inputs for AI Development Brain evaluations. It is never mounted into an executor's task container.

The current manifest is a **draft engineering shakedown**, not a held-out causal pilot, a frozen result, or evidence for a 98% claim. Its four prompts were used to calibrate deterministic retrieval and are permanently ineligible for a memory-effect claim. A later evidence manifest must be authored after the mapper/retriever lock.

## Boundary

- The executor sees only a fresh target checkout plus its task prompt and, for condition B, the deterministic memory packet.
- Judges, reference patches, mutations, registration files, and evidence ledgers remain controller-owned.
- Judges and references are authored and hash-pinned before execution, but are materialized into a clean judge worktree only after the executor exits.
- The model endpoint is the only permitted network destination during a run. "No network" is not claimed for a hosted-model execution.

## Current commands

```powershell
npm run validate:benchmark
node scripts/build-orientation-map.mjs --repo <repository> --output benchmark/runtime/orientation.json
node scripts/retrieve-orientation.mjs --map benchmark/runtime/orientation.json --query-file <task-prompt> --output benchmark/runtime/context.json
node scripts/preflight-executor.mjs plan
node scripts/preflight-executor.mjs run --pull-base
node scripts/preflight-executor.mjs negative-control
node scripts/preflight-executor.mjs verify --record .derived/preflight/records/<run-id>
node scripts/preflight-gateway.mjs plan
node scripts/preflight-gateway.mjs run --pull-base
node scripts/preflight-gateway.mjs negative-network
node scripts/preflight-gateway.mjs negative-secret
node scripts/preflight-gateway.mjs negative-artifact
node scripts/preflight-gateway.mjs verify --record .derived/gateway-preflight/records/<run-id>
node scripts/preflight-codex-gateway.mjs plan
node scripts/preflight-codex-gateway.mjs fetch
node scripts/preflight-codex-gateway.mjs run
node scripts/preflight-codex-gateway.mjs negative-package
node scripts/preflight-codex-gateway.mjs negative-secret
node scripts/preflight-codex-gateway.mjs negative-token
node scripts/preflight-codex-gateway.mjs verify --record .derived/codex-gateway-preflight/records/<run-id>
node scripts/preflight-codex-tool-loop.mjs plan
node scripts/preflight-codex-tool-loop.mjs run --package <absolute-verified-tarball>
node scripts/preflight-codex-tool-loop.mjs verify --record <absolute-record-directory>
node scripts/qualify-shakedown.mjs plan --task DC-02 --target-repo <clean-repository>
node scripts/qualify-shakedown.mjs qualify --task DC-02 --target-repo <clean-repository>
node scripts/qualify-shakedown.mjs verify --task DC-02 --target-repo <clean-repository> --record <directory>
```

The orientation artifact is a uniform, task-blind repository map. It is a benchmark precursor to the future Code Layer Navigator, not that subsystem's final schema.

The executor preflight is a separate offline machine-capability check governed by `ADR-0011`. It never changes this draft manifest, runs Codex, carries an attempt ID, proves credential safety, or makes evidence eligible. Docker Desktop remains operator-managed; engine absence is unavailable rather than a passing skip.

The model-gateway preflight is a separate offline machine-capability check governed by `ADR-0013`. It uses two internal bridges, a purpose-owned executor probe, a one-request gateway, a fake upstream, synthetic credential files, exact inspect facts, live membership checks, secret scans, and three fail-closed controls. It does not run Codex, contact a provider, use a real credential, prove TLS, streaming, general egress policy, or per-attempt isolation, and it cannot change this manifest or make evidence eligible.

The pinned-Codex gateway preflight is another separate machine-capability check governed by `ADR-0014`. Its explicit `fetch` command pins and verifies the Linux package; the digest-pinned Node base must already be in the local Docker store, because runtime has no pull option and every image build and container remains offline. Real Codex uses a disposable command-auth token to obtain one deterministic SSE answer through the segmented synthetic gateway. Package tampering, executor long-credential injection, and wrong-token retries fail at registered boundaries. It proves no hosted execution, real credential handling, general egress policy, arbitrary tools, per-attempt isolation, benchmark eligibility, or production readiness, and it cannot change this manifest.

The pinned-Codex tool-loop preflight is the bounded next integration gate governed by `ADR-0015`. A synthetic Responses upstream supplies one Code Mode `exec` call, the exact JavaScript invokes a nested command tool, and a second request returns the matching tool result. The controller checks a fresh witness, exact workspace patch, replay, precommitted external judge, transcript hashes, two-request ceiling, metadata integrity, workspace size, secret absence, and cleanup. Codex runs with its inner sandbox disabled inside a capability-free Docker executor, making Docker the sole enforcement boundary. The result is integration-capability-only: the upstream scripted the command, and no hosted provider, real credential, production isolation, benchmark acceptance, independent task solving, or quality percentage is claimed.

The public DC-02 shakedown package and qualifier are governed by `ADR-0012`. They require base rejection, reference passage, and rejection of three representative cheats in fresh worktrees. Generated controllers and records stay under ignored `.derived/shakedown/`; the public reference is calibration material and must never be mounted into an evidence executor. Qualification cannot mutate this manifest, assign an attempt ID, accept a task, freeze the benchmark, or support a quality claim.
