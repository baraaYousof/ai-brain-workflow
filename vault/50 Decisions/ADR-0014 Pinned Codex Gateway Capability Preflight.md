---
id: ADR-0014
kind: adr
scope: global
status: accepted
date: 2026-07-20
decision_owner: user-and-architect
review_status: fable-requested-no-verdict
tags:
  - brain/decision
  - brain/benchmark
  - brain/isolation
  - brain/security
  - brain/gateway
  - brain/codex
related:
  - "[[North Star]]"
  - "[[Safety Contract]]"
  - "[[Evaluation Contract]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[ADR-0011 Executor Isolation Capability Preflight]]"
  - "[[ADR-0013 Offline Model Gateway Capability Preflight]]"
---

# ADR-0014: Pinned Codex gateway capability preflight

## Context

[[ADR-0013 Offline Model Gateway Capability Preflight]] proves the segmented credential-brokering topology with an ordinary executor probe. It deliberately leaves one load-bearing question open: can an actual, exactly pinned Codex CLI use the gateway without receiving the synthetic long-lived upstream credential?

A host Codex run would not answer that question. It could inherit the operator's configuration, authentication roots, network access, and process environment. A runtime image that downloads Codex during its build would also mix package acquisition with the offline trust claim. The follow-on experiment therefore needs a purpose-owned executor, an independently verified package, closed configuration precedence, real Codex JSONL, and the same two-network boundary, while remaining visibly outside benchmark evidence.

## Critical-review status

A fresh, tool-free, nonpersistent Claude Fable 5 mission received the complete design packet. It exited after returning only a preface and produced no verdict or findings. That session is recorded as unavailable, not approval, and was not retried to avoid wasting the review allowance.

The implementation therefore adopts the conservative review boundary directly:

- create a separate ADR, registration, schema, record kind, and CLI rather than widening ADR-0013 retroactively;
- separate the only networked operation—explicit package fetch—from every runtime build and proof;
- use command-backed auth with a disposable token file, never a provider-key environment variable or host authentication root;
- require raw Codex JSONL, raw service logs, raw Docker inspect artifacts, package and embedded-binary hashes, and an offline verifier;
- prove fail-closed package, long-credential, and wrong-token cases;
- keep hosted execution, real credentials, general egress, tools, production isolation, benchmark eligibility, and production readiness false.

## Decision

Implement a separate dependency-free **Codex gateway capability preflight v1**.

### Acquisition and image boundary

The registration pins `@openai/codex@0.144.6-linux-x64` to its exact registry URL, 131,212,687-byte tarball length, npm SRI/SHA-512, npm SHA-1, package-relative binary path, CLI version, and extracted binary SHA-256. `fetch` is the only command permitted to access the internet. It streams into ignored `.derived/npm-cache/`, enforces the byte ceiling while downloading, verifies all pinned integrity facts, and reopens the completed ordinary file. The digest-pinned Node base must already exist in the local Docker store; the runtime CLI deliberately has no pull option and fails closed when that prerequisite is absent.

`run`, `negative-secret`, and `negative-token` require that local tarball. The controller verifies it before staging, copies it into a temporary build context, verifies the staged copy again, and builds the executor with Docker `--network=none`. The Dockerfile uses a digest-pinned Node Alpine base and performs no package-manager operation. A separate container with `network=none` rechecks the embedded binary hash and `codex-cli 0.144.6` before the proof topology is created. Neither tarball nor extracted binary is committed.

### Runtime topology

Every positive or wrong-token run creates:

```text
pinned Codex executor -- attempt bridge -- gateway -- upstream bridge -- fake Responses upstream
```

Both bridges are fresh Docker internal networks with controller-derived fixed addresses. The executor belongs only to the attempt bridge; the fake upstream belongs only to the upstream bridge; only the gateway is dual-homed. All three containers have exact registered images, entrypoints, commands, environment keys, mounts, users, workdirs, tmpfs mounts, CPU, memory, PID limits, dropped capabilities, no-new-privileges, read-only roots, no published ports, no devices, no host namespaces, and no Docker socket. The controller verifies configuration before start, membership while active, stopped configuration after execution, empty stopped-network membership, and cleanup absence.

The executor receives one writable empty workspace and one read-only disposable-token file. It receives no `OPENAI_API_KEY`, `CODEX_API_KEY`, long credential, host `CODEX_HOME`, user config, or authentication mount. Its fresh `/codex-home` is an owned tmpfs. The gateway and fake upstream alone receive read-only copies of the synthetic long credential.

### Codex configuration and protocol

The registered executor invokes Codex with:

- a model whose metadata is bundled in this exact CLI package;
- `--ask-for-approval never` and `--sandbox read-only`;
- `--ephemeral`, `--ignore-user-config`, `--ignore-rules`, and `--skip-git-repo-check`;
- a custom `responses` provider supplied only through registered `-c` overrides;
- command-backed auth at `/usr/local/bin/brain-gateway-token` with no refresh interval;
- an exact prompt requesting one nonce-bound text response and no tools.

The auth helper reads the mounted disposable token, validates its closed format, records only its invocation count in tmpfs, and prints it to Codex. The gateway validates that token, reserves one successful Responses request, substitutes the synthetic long credential, and reconstructs the upstream request from an allowlist. Codex's background `GET /models` refresh attempts are intentionally outside the allowlist and are recorded as `405` rejections; they consume no upstream or successful-request budget.

The fake upstream accepts only one credential-authenticated `POST /v1/responses` whose parsed request names the registered model, requests streaming, and contains the run nonce. It emits a bounded deterministic Responses SSE lifecycle ending in one completed assistant message and fixed usage. No tool call is emitted. The controller parses the actual Codex JSONL with the pinned collector and requires the exact final text, terminal event, usage, zero unknown event types, one accepted upstream request, SSE hashes, helper use, and the closed executor probe.

### Evidence boundary

Records are create-only under ignored `.derived/codex-gateway-preflight/`. Candidate artifacts, the canonical record, and the complete record tree are scanned for the exact disposable tokens and synthetic long credential before persistence. The public record stores only domain facts and hashes. Its embedded registration binds every implementation file, owned image recipe, package pin, schema, and the exact ADR-0013 gateway recipe.

Offline verification reopens every artifact, checks its length and hash, checks canonical JSON and the detached record hash, semantically revalidates the embedded registration, reconstructs Codex execution from raw JSONL, revalidates the complete probe and service event contracts, and replays image, container, internal-network, IPAM, invocation, and topology constraints from raw inspections rather than trusting their summaries. It also verifies the embedded binary check and repeats the long-credential-marker scan. Raw inspect and stderr artifacts can contain local paths or addresses, so the complete record tree remains ignored and machine-local.

## Negative controls

- `negative-package` offers a tampered tiny package and must reject it before Docker resolution, image build, or container start.
- `negative-secret` injects the synthetic long credential into executor environment and must fail exact inspect verification before any service starts; contaminated inspect bytes are never persisted.
- `negative-token` starts real Codex with a different well-formed disposable token. Codex may retry, but every Responses request must receive `401`, the gateway may reserve nothing, and the fake upstream must accept zero requests.
- unit tests alter a detached record hash and an ordinary registered artifact, then rewrite registration authority while consistently recomputing every surrounding artifact and record hash; offline verification must reject all three cases.

## Claims ladder

A positive record may state only that, on the recorded Docker host state, actual pinned Codex CLI 0.144.6 produced the exact nonce-bound final answer through one accepted command-authenticated synthetic gateway request while the synthetic long-lived upstream credential was absent from executor configuration, executor process environments, and persisted evidence.

Every record keeps these claims false:

- hosted authenticated execution;
- real provider credential handling;
- general model-API-only egress;
- arbitrary tool execution;
- per-attempt production isolation;
- benchmark eligibility;
- production readiness.

The record retains `authority: machine-capability-only`, `acceptance_effect: null`, `attempt_id: null`, and `evidence_eligible: false`. This subsystem cannot alter benchmark isolation flags, judge authority, task acceptance, memory promotion, or the 98% target.

## Trusted boundary and limitations

The Docker daemon, Desktop VM, host kernel, controller, operator, base images, npm registry, and package publisher remain trusted. The upstream credential, provider, response, model work, and token usage are synthetic. There is no provider TLS, billing, hosted authentication, reasoning, tool execution, or real code change. Named failed connections and two internal bridges do not prove a general egress policy or kernel isolation. The fake Responses stream proves only the bounded protocol used here. Side channels, kernel escapes, denial of service, package-publisher compromise, and production concurrency remain out of scope.

## Deferred work

- a separately authorized, cost-bounded hosted-provider compatibility test with a revocable credential held only by a privileged gateway;
- provider TLS, error, cancellation, rate, token, and wall-budget semantics;
- an enforceable destination policy that survives DNS and IP changes and is proved for every attempt;
- arbitrary Codex tool execution in a disposable target checkout with controller, judge, vault, and reference read barriers;
- per-attempt evidence binding worktree, prompt, context packet, Codex events, gateway facts, patch, and external judge result;
- benchmark flag changes only after the complete isolation and judge gates pass independently.

## Reversal conditions

Replace or narrow this design if a future Codex release cannot use command-backed auth without a long-lived credential, the package cannot be pinned and acquired separately, Docker cannot maintain the inspected two-network boundary, provider streaming cannot be bounded, a real provider requires unsafe transparent pass-through, or a simpler execution engine produces stronger evidence with less trusted surface.
