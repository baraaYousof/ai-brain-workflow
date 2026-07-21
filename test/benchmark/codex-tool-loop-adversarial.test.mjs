import { ok, rejects, throws } from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { serializeCanonicalJson } from "../../src/benchmark/evidence-bundle.mjs";
import {
  CODEX_TOOL_LOOP_LIMITATIONS,
  CODEX_TOOL_LOOP_MODEL,
  codexToolLoopInvocationArguments,
  publicCodexToolLoopPolicy,
  toolLoopSha256,
} from "../../src/benchmark/codex-tool-loop-preflight-policy.mjs";
import {
  verifyCodexToolLoopPreflightRecord,
} from "../../src/benchmark/codex-tool-loop-preflight.mjs";

const nonce = "c".repeat(64);
const hash = "e".repeat(64);
const runId = "codex-tool-loop-20260720T000000Z-abcdefabcdef";
const recordName = "codex-tool-loop-preflight.json";
const checksumName = "codex-tool-loop-preflight.sha256";

function boundaryRecord() {
  return {
    schema_version: 1,
    kind: "codex-tool-loop-integration-capability",
    authority: "integration-capability-only",
    evidence_eligible: false,
    acceptance_effect: null,
    run_id: runId,
    recorded_at: "2026-07-20T00:00:00.000Z",
    registration_sha256: hash,
    claim: {
      statement: "Pinned Codex CLI rust-v0.144.6 completed one scripted synthetic two-request command-tool loop inside a Docker executor with Codex's built-in sandbox disabled (--sandbox danger-full-access); Docker was the sole filesystem and network enforcement boundary. Integration capability only, evidence_eligible:false; not defense-in-depth or production isolation.",
      scripted_tool_loop_completed: true,
      codex_solved_task: false,
      benchmark_eligible: false,
      hosted_provider_exercised: false,
      real_provider_credential: false,
      provider_tls_exercised: false,
      general_model_api_only_egress: false,
      production_ready: false,
      quality_percentage_supported: false,
    },
    limitations: [...CODEX_TOOL_LOOP_LIMITATIONS],
    source: {
      brain_commit: "e".repeat(40),
      task_id: "SYNTH-TOOL-LOOP",
      benchmark_id: "synthetic-tool-loop-v1",
      synthetic: true,
    },
    package: {
      name: "@openai/codex",
      package_version: "0.144.6-linux-x64",
      cli_version: "0.144.6",
      package_sha512: "e04ec49f30a0d0e9c1c42c989f027eaa767058761ed1849caf9b9c2966e7804f6ee3ed17ae95842eaab62a7f639791992bc3038d4ecfac9c05230bac1ce1e3bb",
      binary_sha256: "a31ae9450a26216eb1e7c53102fd42123dd675974310b0e2ca3aa4cb622a2c15",
    },
    engine: {
      architecture: "x86_64",
      executable_sha256: hash,
      kernel_version: "fixture",
      operating_system: "fixture",
      security_options: [],
      server_version: "fixture",
    },
    policy: publicCodexToolLoopPolicy(),
    configuration: {
      model: CODEX_TOOL_LOOP_MODEL,
      request_budget: 2,
      prompt_sha256: hash,
      config_sha256: hash,
      task_packet_sha256: hash,
      expected_patch_sha256: hash,
    },
    images: {},
    topology: {
      workspace_integrity: {
        git_unchanged: true,
        protected_metadata_paths_absent: true,
        root_entries_unchanged: true,
        workspace_post_run_bound_enforced: true,
        workspace_post_run_bound_bytes: 4 * 1024 * 1024,
        workspace_baseline_bytes: 1,
        workspace_post_run_bytes: 1,
        git_baseline_sha256: hash,
        git_post_run_sha256: hash,
      },
    },
    transcripts: {
      executor_jsonl_sha256: hash,
      gateway_log_sha256: hash,
      upstream_log_sha256: hash,
      gateway_request_sha256: [hash, hash],
      upstream_response_sha256: [hash, hash],
      call_id: "call_fixture",
      tool_command_sha256: hash,
      tool_output_sha256: hash,
      child_token_environment_absent: true,
      child_token_file_readable: true,
      worktree_witness_sha256: hash,
      tool_output_verified: true,
      final_output: `BRAIN_TOOL_LOOP_COMPLETE_${nonce}`,
      codex_event_count: 1,
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
    pipeline: {
      attempt_id: "attempt-fixture",
      attempt_manifest_sha256: hash,
      expected_patch_sha256: hash,
      patch_sha256: hash,
      replay_manifest_sha256: hash,
      judge_manifest_sha256: hash,
      judge_semantics: "pipeline-compatibility-only",
      judge_accepted: true,
      executor_read_barrier_enforced: false,
    },
    judge: {
      accepted: true,
      semantic_authority: "pipeline-compatibility-only",
      executor_read_barrier_enforced: false,
    },
    cleanup: { complete: true, errors: [] },
    artifacts: [],
  };
}

async function writeChecksummedRecord(directory, record) {
  const bytes = Buffer.from(serializeCanonicalJson(record), "utf8");
  await writeFile(join(directory, recordName), bytes);
  await writeFile(join(directory, checksumName), `${toolLoopSha256(bytes)}  ${recordName}\n`);
  return bytes;
}

function recordError(message) {
  return (error) => error?.code === "RECORD_INVALID" && error.message === message;
}

test("Codex configuration accepts one IPv4 host value and rejects TOML injection", () => {
  const arguments_ = codexToolLoopInvocationArguments("172.30.0.10");
  ok(arguments_.includes('model_providers.brain_gateway.base_url="http://172.30.0.10:8080/v1"'));

  for (const gatewayHost of [
    '172.30.0.10";model_provider="untrusted',
    "http://172.30.0.10",
    "172.30.0.10:8080",
    "999.30.0.10",
  ]) {
    throws(
      () => codexToolLoopInvocationArguments(gatewayHost),
      (error) => error?.code === "INVALID_ARGUMENT",
    );
  }
});

test("record verification separates stale checksums from rehashed claim and configuration tampering", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ai-brain-tool-loop-record-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const exact = boundaryRecord();
  await writeChecksummedRecord(directory, exact);
  await rejects(
    verifyCodexToolLoopPreflightRecord({ directory }),
    recordError("images has unexpected or missing fields"),
  );

  const staleChecksum = structuredClone(exact);
  staleChecksum.claim.codex_solved_task = true;
  await writeFile(join(directory, recordName), serializeCanonicalJson(staleChecksum));
  await rejects(
    verifyCodexToolLoopPreflightRecord({ directory }),
    recordError("record checksum sidecar is invalid"),
  );

  const widenedClaim = structuredClone(exact);
  widenedClaim.claim.codex_solved_task = true;
  await writeChecksummedRecord(directory, widenedClaim);
  await rejects(
    verifyCodexToolLoopPreflightRecord({ directory }),
    recordError("claim boundary is invalid"),
  );

  const widenedConfiguration = structuredClone(exact);
  widenedConfiguration.configuration.request_budget = 3;
  await writeChecksummedRecord(directory, widenedConfiguration);
  await rejects(
    verifyCodexToolLoopPreflightRecord({ directory }),
    recordError("capability assertions are inconsistent"),
  );
});
