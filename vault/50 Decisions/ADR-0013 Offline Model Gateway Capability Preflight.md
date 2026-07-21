---
id: ADR-0013
kind: adr
scope: global
status: accepted
date: 2026-07-20
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
tags:
  - brain/decision
  - brain/benchmark
  - brain/isolation
  - brain/security
  - brain/gateway
related:
  - "[[North Star]]"
  - "[[Safety Contract]]"
  - "[[Evaluation Contract]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[ADR-0011 Executor Isolation Capability Preflight]]"
  - "[[ADR-0014 Pinned Codex Gateway Capability Preflight]]"
---

# ADR-0013: Offline model gateway capability preflight

## Context

[[ADR-0011 Executor Isolation Capability Preflight]] proves that one dated Docker host can create and inspect an offline target-only container profile. That profile uses `network=none`, so it cannot retire the next architecture risk: a hosted model needs a network path, while placing a long-lived provider credential inside an untrusted executor would expose it to target code and same-namespace process inspection.

Environment minimization is not a credential boundary. Even if Codex removes an API key from tool subprocess environments, target code running as the same user may inspect the parent process environment. A real provider call would also use a secret and incur external cost, neither of which is authorized for this slice. The next experiment must therefore exercise the network and brokering topology with synthetic material while remaining visibly outside benchmark evidence.

## Fable critical review

A fresh, tool-free, nonpersistent Claude Fable 5 mission returned `REVISE`. The accepted closures were:

- put the synthetic long credential in read-only mounted files rather than container environment, because environment values appear in Docker inspect;
- scan every artifact and canonical record before persistence, and prove the scanner with a planted-leak negative control;
- construct a new allowlisted upstream request instead of forwarding or deny-listing inbound headers;
- reserve the one-request budget synchronously and prove concurrent requests cannot double-spend it.

Fable also confirmed that the fake upstream is load-bearing: without a second hop, the segmentation claim would be vacuous. These findings changed the implementation before execution.

## Decision

Implement a separate dependency-free **offline model-gateway capability preflight v1**. It does not replace or change ADR-0011.

Every positive run creates two fresh Docker internal bridge networks and three purpose-owned containers:

```text
executor probe -- attempt bridge -- gateway -- upstream bridge -- fake upstream
```

The executor is attached only to the attempt bridge. The fake upstream is attached only to the upstream bridge. The gateway is the only dual-homed container. The controller derives fixed one-run IPv4 addresses from the fresh bridge subnets, declares them before start, and verifies them through Docker inspect. This preserves inspect-before-start and removes Docker DNS from the allowed request path.

The BusyBox executor image and shared Node Alpine base are digest-pinned. Gateway and fake-upstream services use Node's built-in HTTP implementation and no npm packages. Every image recipe binds its base, platform, Dockerfile, program, and SHA-256 registration. Builds run with network disabled and use only locally available pinned bases unless the operator explicitly requests a pull.

All containers use numeric non-root users, read-only root filesystems, bounded tmpfs, CPU, memory, PIDs, time, and output, `cap-drop ALL`, no-new-privileges, no published ports, no host PID/IPC/UTS, no devices, no Docker socket, and no controller, vault, judge, reference, or authentication mount. The executor receives one writable target plus one read-only one-run token file. The gateway receives read-only token and synthetic-credential files. The fake upstream receives its own read-only copy of the synthetic credential. Secret values never appear in Docker argv or `Config.Env`.

Before any start, the controller verifies the exact images, environment, mounts, resource policy, static addresses, declared network membership, and zero port bindings. It then starts fake upstream and gateway, waits for bounded structured readiness, starts the executor, and independently records live bridge membership while all endpoints are active. Configuration and inactive network state are checked again after exit.

The gateway accepts only `POST /v1/responses`, exact JSON content type, a bounded exact `Content-Length`, no transfer encoding, one one-run token, and one successful reservation. It parses a bounded JSON object, reserves the budget synchronously before forwarding, and creates a fresh upstream request containing only content type, content length, and the injected synthetic credential. The upstream host, port, method, and path are fixed by the controller and service. Invalid requests do not consume the reservation; a replay after success is rejected. The fake upstream rejects a missing or wrong credential and emits a fixed synthetic response.

The executor probe checks its own environment and readable process namespace for provider-secret names and the registered synthetic-secret marker, confirms credential roots and forbidden sentinels are absent, tests its target and token mounts, and runs method, path, token, size, transfer-encoding, direct-upstream, named public-IP, host-alias, bridge-gateway, successful-request, and replay cases. Its report is closed and nonce-bound. The controller cross-checks it against exact service logs, one upstream acceptance, the upstream credential hash, the allowlisted received-header set, target bytes, and inspect facts.

All candidate artifact bytes are scanned before create-only persistence. The canonical record is scanned before write, the complete record tree is rescanned after its detached hash is written, and verification repeats the scan while reopening every artifact. Verification also replays the registered image and container checks against raw inspect data and cross-links engine facts, active and inactive network membership, the closed probe, service logs, and the nonce-bound target artifact to the canonical record. The synthetic credential itself is never an artifact. Raw inspect data may still contain local host paths and remains ignored under `.derived/gateway-preflight/`.

## Negative controls

The CLI exposes independent controls:

- `negative-network` attaches the executor to the upstream bridge and must be rejected by inspect before any container starts;
- `negative-secret` injects a synthetic provider credential into executor environment and must be rejected before start without persisting the contaminated inspect output;
- `negative-artifact` offers secret-bearing bytes to the artifact writer and must be rejected before persistence;
- record tests alter an ordinary persisted artifact and detached hash and require verification failure.

Concurrent host-side tests send twelve valid requests and require exactly one success and eleven budget rejections. Other tests cover chunked input, oversized declared bodies, arbitrary inbound headers, invalid tokens, replay, credential-less startup, and wrong upstream credentials.

## Claims ladder

A positive record may state only that, on the recorded Docker host state, the inspected offline segmented topology completed exactly one token-bound request through the gateway to the fake upstream; the synthetic long credential was absent from executor configuration, readable process environments, and every persisted artifact; registered abuse, replay, and named direct-connection cases failed; and cleanup absence was verified.

Every record fixes these fields to false:

- authenticated hosted-model execution;
- real provider credential;
- Codex execution;
- model-API-only egress;
- per-attempt isolation;
- benchmark eligibility.

Records retain `authority: machine-capability-only`, `acceptance_effect: null`, `attempt_id: null`, and `evidence_eligible: false`. The subsystem cannot change benchmark manifest isolation flags or task acceptance.

## Trusted boundary and limitations

The Docker daemon, Desktop VM, host kernel, controller, operator, and other host processes remain trusted. The model endpoint, credential, and HTTP response are synthetic; provider TLS, streaming, authentication semantics, billing, and Codex proxy/config compatibility are not exercised. Named failed connections do not prove general egress control. Executor process scans validate this controller's brokering but cannot observe another container's process namespace. Side channels, kernel escapes, denial of service, and upstream image compromise remain out of scope.

## Deferred work

- a purpose-owned executor image containing a pinned Codex CLI and controlled configuration (implemented as the separate machine-capability boundary in [[ADR-0014 Pinned Codex Gateway Capability Preflight]]);
- an authorized real-provider compatibility test with bounded cost and a revocable credential;
- TLS and streaming translation, complete request/token/wall budgets, cancellation, and provider error semantics;
- per-attempt records that bind gateway, executor, worktree, prompt, events, patch, and isolation facts;
- evidence-manifest changes only after every registered isolation and judge gate is independently satisfied.

## Reversal conditions

Replace the topology if Codex cannot use a bounded proxy without receiving a long-lived credential, Docker Desktop cannot preserve the declared two-network boundary, provider streaming cannot be bounded without unsafe pass-through, secret files cannot be kept outside evidence, or a simpler engine supplies a stronger measured boundary.
