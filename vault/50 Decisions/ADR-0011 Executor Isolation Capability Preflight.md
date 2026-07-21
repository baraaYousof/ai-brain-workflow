---
id: ADR-0011
kind: adr
scope: global
status: accepted
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
tags:
  - brain/decision
  - brain/benchmark
  - brain/isolation
  - brain/security
related:
  - "[[North Star]]"
  - "[[Safety Contract]]"
  - "[[Evaluation Contract]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0004 Benchmark Harness Before Cognitive Runtime]]"
  - "[[ADR-0006 External Deterministic Judge Authority]]"
---

# ADR-0011: Executor isolation capability preflight

## Context

The benchmark can capture an executor attempt, replay its exact patch, and run hash-pinned external judges, but its native Codex child process has no host read barrier. Workspace-limited writes do not prevent reads of the vault, controller, judge assets, credentials, or unrelated host files. [[Runtime Architecture]] therefore keeps every result evidence-ineligible until a disposable executor environment is proven for each attempt.

Building judges first would not retire this environmental risk. Docker Desktop and WSL2 introduce host-path sharing, bind-mount, engine, and cleanup behavior that can force an architectural change. Before implementing authenticated hosted-model execution, the project needs the smallest honest experiment that can validate a target-only offline container profile without implying that the benchmark gate is closed.

## Decision

Implement a dependency-free **executor-isolation capability preflight v1** as a benchmark-side subsystem and separate CLI. It is not part of the read-only `ai-brain` context surface, does not run an agent, and cannot update the benchmark manifest.

The static policy uses a purpose-owned probe image built from the digest-pinned BusyBox 1.37.0 OCI index registered in `benchmark/preflight/registration.json`. The recipe binds the base reference, Dockerfile, probe script, platform, and record schema by SHA-256. A live run resolves the locally built image to its content-addressed image ID and creates containers only by that ID, never by a mutable tag.

For every run the controller creates a fresh empty target directory outside protected controller roots. The closed Docker argument vector allows exactly one writable bind at `/workspace`; a read-only root filesystem; one bounded `/tmp` tmpfs; numeric non-root user; no network attachment; all capabilities dropped; no-new-privileges; and bounded CPU, memory, PIDs, time, and output. No Docker socket, controller, vault, benchmark, judge, reference, evidence, or authentication path is mounted.

The lifecycle is create, inspect, verify, then start. A container with an extra mount, wrong image, unexpected environment, volume, entrypoint, privilege, device, resource limit, or network setting is removed before its entrypoint can run. After exit, the controller inspects it again, validates a nonce-bound probe report, independently validates the only target artifact, then removes the container and target. Cleanup failure prevents a proven result and preserves the orphan container ID for repair.

Raw engine and inspect artifacts remain in ignored, local, create-only run directories under `.derived/preflight/`; they may contain host paths. The canonical public record stores only relative artifact paths, hashes, a hash of the target path, and a redacted argument vector. A detached hash covers the canonical record. Verification reopens every artifact and rejects edits, links, size drift, noncanonical JSON, and detached-hash drift.

The CLI exposes:

```text
node scripts/preflight-executor.mjs plan
node scripts/preflight-executor.mjs run [--pull-base] [--keep] [--docker <absolute-path>]
node scripts/preflight-executor.mjs negative-control [--pull-base] [--docker <absolute-path>]
node scripts/preflight-executor.mjs verify --record <directory>
```

`plan` makes no Docker call. Pulling the base is always explicit. The controller never starts, stops, or reconfigures Docker Desktop. `negative-control` deliberately adds a second mount and succeeds only when pre-start inspection rejects it without starting the container.

## Claims ladder

Four evidence classes remain separate:

1. **Static policy validation** proves only that the implementation emits the registered closed profile.
2. **Machine capability evidence** can state that one recorded engine and host state created a container whose inspected configuration and nonce-bound observations matched the offline policy.
3. **Per-attempt isolation evidence** is not produced by this subsystem.
4. **Benchmark eligibility** remains false.

Even a `capability: proven` record has `authority: machine-capability-only`, `acceptance_effect: null`, `evidence_eligible: false`, and `attempt_id: null`. `network=none` does not prove model-API-only egress, and this profile cannot run a hosted model. Credential-safe authentication and an attempt-bound executor profile require a later ADR and schema.

## Threat boundary

The preflight addresses controller misconfiguration, unexpected Docker configuration, mutable-tag substitution, stale or forged probe output, target-path/link mistakes, mount leakage, and incomplete cleanup. The controller, operator, Docker daemon/Desktop VM, host kernel, and other host processes remain trusted. Kernel or hypervisor escape, side channels, denial of service, and upstream supply-chain compromise behind the registered digest remain out of scope.

No local capability result is portable to another engine, machine, Desktop update, policy, image, or future attempt. A malicious daemon can forge inspect and probe observations; the record explicitly does not defend against it.

## Adversarial review

A fresh, non-persistent, tool-free Claude Fable 5 mission reviewed sequencing and the full proposed isolation boundary before implementation. It returned **REVISE** while selecting this preflight ahead of shakedown judges. Adopted blockers include controller-created empty targets, link/path checks, image-ID execution, create-inspect-before-start, exact mount verification, nonce-bound single-JSON output, controller-versus-probe authority separation, a failed cleanup veto, and a mandatory live negative control.

Repository-specific corrections preserve existing contracts: this decision uses ADR-0011 because ADR-0005 already exists; the CLI remains separate from read-only brain retrieval; and records use a detached digest rather than an impossible self-containing hash.

## Consequences

- Docker/WSL host-mount risk is tested before more benchmark assets depend on it.
- Static tests stay deterministic and Docker-independent; engine absence is `unavailable`, never a passing skip.
- A real positive run plus rejected negative control can demonstrate a narrow local capability without contaminating attempt evidence.
- The draft manifest and judge result v1 remain explicitly false for isolation and eligibility.
- The immediately following critical-path slice remains real shakedown judges and references, followed by credential-safe containerized model execution and per-attempt probes.

## Verification

- Deterministic tests cover the exact argument profile, image and inspect mismatches, injected mounts, closed nonce-bound output, engine absence, path overlap, cleanup failure, artifact tampering, detached-hash drift, and authority non-escalation.
- Release validation requires `npm test`, a live `run` record with `capability: proven`, a live `negative-control` record rejected before start, and successful `verify` for both records.
- Live evidence remains local and ignored by Git. Its hashes may be recorded here, but it never changes benchmark eligibility.
- On 2026-07-19 Docker Desktop produced final positive run `preflight-20260719T172803Z-7c2e1662a60e` with detached record SHA-256 `50b7f7bbf96f88ba8c1666dbc3fd6a70814972154121deead49d81f27b237b6c`; independent CLI verification returned `valid: true` and `capability: proven`.
- The same engine produced final negative control `preflight-20260719T172816Z-0c54dde90688` with detached record SHA-256 `883b0934ace3c36a5fb7f27509a52ca76a65c7660749c95cbfef9529e85c9e58`; it rejected the unexpected second mount before start, cleaned up, and independently re-verified. Both records remain local, machine-capability-only, and evidence-ineligible.

## Deferred decisions

- credential-safe Codex authentication without exposing secrets to agent tools
- model-API-only egress enforcement and an independently probed gateway
- attempt-bound executor image, prompt injection, event capture, and isolation record
- Docker Desktop update invalidation and capability-record retention policy
- rootless or non-Docker engines
- judge execution isolation

## Reversal conditions

Replace this approach if Docker Desktop cannot provide a stable target-only bind, a credential-safe hosted-model path requires a different execution topology, inspection cannot reliably detect the registered policy, cleanup leaves recurring resources, or another engine supplies a simpler measured boundary.
