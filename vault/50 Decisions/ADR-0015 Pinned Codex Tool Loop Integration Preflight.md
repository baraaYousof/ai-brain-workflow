---
id: ADR-0015
kind: adr
scope: global
status: accepted
date: 2026-07-20
decision_owner: user-and-architect
review_status: fable-revise-incorporated
tags:
  - brain/decision
  - brain/benchmark
  - brain/isolation
  - brain/security
  - brain/gateway
  - brain/codex
  - brain/tools
related:
  - "[[North Star]]"
  - "[[Safety Contract]]"
  - "[[Evaluation Contract]]"
  - "[[Runtime Architecture]]"
  - "[[ADR-0006 External Deterministic Judge Authority]]"
  - "[[ADR-0011 Executor Isolation Capability Preflight]]"
  - "[[ADR-0013 Offline Model Gateway Capability Preflight]]"
  - "[[ADR-0014 Pinned Codex Gateway Capability Preflight]]"
---

# ADR-0015: Pinned Codex tool-loop integration preflight

## Context

[[ADR-0014 Pinned Codex Gateway Capability Preflight]] proves that actual, exactly pinned Codex CLI 0.144.6 can complete one synthetic text-only Responses request through the segmented gateway without receiving the synthetic long-lived upstream credential. It deliberately proves no tool use. The next unresolved integration question is narrower than autonomous coding: can that same CLI receive one command-tool call, execute it in a target-only Docker workspace, return the matching tool output in a second Responses request, produce a deterministic patch, and traverse the existing capture, replay, and external-judge pipeline without widening any benchmark claim?

A successful edit alone would be weak evidence. A fixed command and patch could be preconstructed without proving that the returned tool output came from this worktree, transcript summaries could omit a mismatched request, or the executor could alter Git metadata to hide output. The proof therefore needs an unpredictable witness exposed to the executor only through its worktree, independent gateway and upstream transcript hashes, exact post-run metadata checks, and a precommitted judge that remains explicitly outside semantic authority.

## Fable critical review

A fresh, tool-free, nonpersistent Claude Fable 5 mission returned `REVISE` while identifying this as the correct next causal gap. The design incorporated its load-bearing closures before the positive run:

- keep the shared gateway's ordinary default at one accepted request, permit a hard maximum of two only for this registered loop, and reject any third request;
- bind independent gateway request hashes and upstream response hashes rather than trusting one service's summary;
- require a random witness exposed to the executor only through the prepared worktree and make the upstream withhold completion until the returned output contains it;
- pin the complete Codex invocation, use a fresh tmpfs `CODEX_HOME`, and persist a canonical detached-hash capability record only after cleanup is verified;
- label the external judge `pipeline-compatibility-only` and retain `executor_read_barrier_enforced: false`;
- claim only one upstream-scripted synthetic command loop, never that Codex solved a task or that the benchmark, hosted path, production isolation, or quality target passed.

Provider TLS, real credentials, general egress, retries, multiple or parallel tools, arbitrary patches, and a read-barrier upgrade remain separate gates.

## Decision

Implement a separate dependency-free **Codex tool-loop integration preflight v1** with its own registration, schema, policy, CLI, fixtures, expected patch, and judge. It reuses the pinned `@openai/codex@0.144.6-linux-x64` acquisition boundary and the dual-homed gateway design without changing the authority of ADR-0013 or ADR-0014.

### Scripted two-request protocol

The registered topology contains a pinned Codex executor, the gateway, and a stateful fake Responses upstream on two fresh Docker internal networks. The executor receives only its writable synthetic workspace and one read-only disposable gateway-token file. The gateway alone joins both networks and holds the synthetic upstream credential. The fake upstream receives that credential and a read-only copy of the worktree witness. No real provider, provider credential, TLS path, billing path, or hosted authentication is involved.

The first accepted Responses Lite request causes the fake upstream to emit one `custom_tool_call` named `exec` with a run-bound call ID. Its exact JavaScript invokes the nested `exec_command` runtime. The command proves the disposable token file is readable but its value is absent from the child environment, reads the unpredictable `.brain-witness`, changes only `message.txt` from `before` to `after`, and prints the witness marker. Actual Codex executes the command and sends the observed output back in a second request under the matching call ID. The upstream accepts that request only when the witness marker is present, then returns the exact nonce-bound final message. Each accepted request is reserved synchronously before forwarding; the hard budget is two and request three is rejected.

The upstream dictates the complete command. This demonstrates one client/runtime integration path, not planning, reasoning, task discovery, autonomous repair, or arbitrary tool support.

### Inner-sandbox incompatibility and enforcement boundary

Live preflight diagnostics showed that Codex 0.144.6's default Linux Bubblewrap path could not nest inside the deliberately capability-free executor: `bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces.` Relaxing `cap-drop=ALL`, `no-new-privileges`, or the outer container boundary merely to make a nested sandbox start would weaken the layer this experiment was designed to inspect.

The explicit legacy fallback was not an equivalent escape hatch. The registered permission profile requires the newer direct runtime enforcement, and Codex rejected the fallback with `permission profiles requiring direct runtime enforcement are incompatible with --use-legacy-landlock`.

The bounded proof therefore runs Codex with `--sandbox danger-full-access` while retaining the hardened Docker profile. Codex's inner sandbox is disabled; Docker is the sole filesystem, process, and network enforcement layer. This is an explicit integration-test compromise, not defense in depth and not a production executor design. A later real-attempt design must restore a compatible inner boundary or independently prove an equivalent layered control without weakening the outer one.

### Evidence and integrity

Before start, the controller verifies exact images, arguments, environment keys, mounts, users, workdirs, resources, dropped capabilities, no-new-privileges, read-only roots, fixed network membership, and absence of the Docker socket and forbidden mounts. The executor's only writable bind is `/workspace`; `CODEX_HOME` is a fresh tmpfs. The controller also requires closed probes for credential roots, secret-prefixed environments, root writes, direct upstream access, public access, host-gateway access, and bridge-gateway access.

After Codex exits, the controller requires:

- exact real Codex JSONL for one completed command and one final agent message;
- matching call ID, command hash, tool-output hash, worktree-witness hash, two gateway request hashes, and two upstream response hashes;
- the exact registered patch and no unexpected root entry;
- unchanged pristine Git metadata, absence of protected metadata paths, and a bounded workspace size before Git output is trusted;
- a canonical unjudged attempt bundle, byte-identical clean-worktree patch replay, and the precommitted external judge result;
- secret scans over every persisted artifact;
- removal of all purpose-owned containers, networks, secrets, and temporary files before the canonical detached-hash record is written.

The representative positive record is `codex-tool-loop-20260720T060752Z-13d0f9fc8358`, recorded against source commit `ba9b825a20a77ae824ef232564b12e81ef76c51c`. Its exact patch, replay, and judge all agree, but the judge is intentionally `pipeline-compatibility-only` and records `executor_read_barrier_enforced: false`. The ignored machine-local record is capability evidence, not a portable certification artifact.

## Claims ladder

A verified positive record may state only that pinned Codex CLI 0.144.6 completed one upstream-scripted synthetic two-request command-tool loop inside the inspected Docker topology, returned a worktree-bound tool output, produced the exact registered patch, and passed metadata integrity, replay, pipeline-compatibility judge, secret-scan, and cleanup checks.

It must retain all of these boundaries:

- `authority: integration-capability-only`;
- `evidence_eligible: false` and no benchmark-manifest effect;
- Codex inner sandbox disabled with `danger-full-access`, with Docker as the sole enforcement layer;
- fake upstream, synthetic credentials and usage, and no provider TLS;
- no claim that Codex solved a task or that the judge established semantic correctness;
- no production-readiness, general egress, arbitrary-tool, hosted-provider, real-credential, quality-percentage, or 98% claim.

The temporary workspace bind also has no hard disk quota. The exact patch, root-entry check, four-megabyte post-run bound, and timeout constrain this script but do not prove resistance to an adversarial disk-exhaustion attempt.

## Alternatives considered

- **Run the tool loop on the host:** simpler, but unable to prove target-only mounts, credential separation, network topology, or cleanup.
- **Extend ADR-0014's text-only record:** fewer files, but it would hide a materially different request budget, tool protocol, write surface, patch, and judge boundary.
- **Grant namespace capabilities for nested Bubblewrap:** would preserve an inner sandbox label by weakening the inspected outer profile; rejected for this proof.
- **Force legacy Landlock:** rejected by the pinned CLI for the required direct-runtime permission profile and therefore not an available equivalent control.
- **Treat the external judge as product acceptance:** rejected because the scripted fixture proves pipeline wiring only and the executor read barrier remains false.

## Consequences

- The project now has reproducible evidence that its pinned Codex client, gateway, command event stream, workspace mutation, attempt capture, patch replay, and external-judge plumbing can interoperate in one bounded synthetic loop.
- The proof closes a protocol-integration uncertainty without spending provider tokens or exposing a real credential.
- The Docker-only enforcement choice is visible in policy, record, and documentation; downstream work cannot honestly infer defense in depth.
- The next meaningful gate is not a larger fake task. It is separately authorized, cost-bounded real-provider execution with per-attempt controller, vault, judge, reference, credential, and egress barriers, followed by held-out benchmark evidence.

## Reversal conditions

Replace or narrow this design if a future pinned Codex release changes its Responses tool protocol, can safely restore a compatible nested sandbox under the unchanged outer profile, cannot use the two-request command-auth flow, or if offline verification no longer reconstructs the transcript, workspace integrity, replay, judge, and cleanup facts from raw artifacts.
