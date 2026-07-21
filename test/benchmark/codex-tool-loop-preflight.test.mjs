import { deepEqual, equal, match, ok, rejects, throws } from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

import {
  CODEX_TOOL_LOOP_POLICY,
  buildCodexToolLoopContainerArguments,
  codexToolLoopEnvironment,
  codexToolLoopInvocationArguments,
  computeCodexToolLoopRecipe,
  publicCodexToolLoopPolicy,
} from "../../src/benchmark/codex-tool-loop-preflight-policy.mjs";
import {
  loadCodexToolLoopPreflightPlan,
  runCodexToolLoopPreflight,
} from "../../src/benchmark/codex-tool-loop-preflight.mjs";
import {
  runCodexToolLoopPreflightCli,
} from "../../src/benchmark/codex-tool-loop-preflight-cli.mjs";

const brainRoot = resolve(import.meta.dirname, "../..");
const imageId = `sha256:${"a".repeat(64)}`;
const runId = "codex-tool-loop-20260720T000000Z-abcdefabcdef";
const nonce = "b".repeat(64);

test("tool-loop policy keeps a hard two-request ceiling and target-only writable bind", () => {
  const dynamic = {
    attemptBridgeGateway: "172.30.0.1",
    gatewayHost: "172.30.0.10",
    nonce,
    runId,
    upstreamHost: "172.31.0.10",
  };
  equal(codexToolLoopEnvironment("gateway", dynamic).GATEWAY_REQUEST_BUDGET, "2");
  const arguments_ = buildCodexToolLoopContainerArguments({
    role: "executor",
    imageId,
    name: "executor",
    network: "attempt-network",
    runId,
    ipAddress: "172.30.0.11",
    targetPath: resolve(brainRoot, ".derived", "fixture-target"),
    executorTokenPath: resolve(brainRoot, ".derived", "fixture-token"),
    gatewayHost: dynamic.gatewayHost,
    upstreamHost: dynamic.upstreamHost,
    attemptBridgeGateway: dynamic.attemptBridgeGateway,
    nonce,
  });
  const mounts = arguments_.filter((value, index) => arguments_[index - 1] === "--mount");
  equal(mounts.length, 2);
  ok(mounts.some((value) => value.includes("dst=/workspace") && !value.includes("readonly")));
  ok(mounts.some((value) => value.includes("dst=/run/secrets/attempt-token") && value.includes("readonly")));
  equal(publicCodexToolLoopPolicy().request_budget, 2);
  equal(publicCodexToolLoopPolicy().sandbox, "docker-target-only-writable");
  equal(publicCodexToolLoopPolicy().codex_inner_sandbox, "disabled-danger-full-access");
  equal(publicCodexToolLoopPolicy().enforcement_boundary, "docker-executor-only");
  equal(publicCodexToolLoopPolicy().workspace_hard_quota, false);
  equal(publicCodexToolLoopPolicy().workspace_post_run_bound_bytes, 4 * 1024 * 1024);
  deepEqual(codexToolLoopInvocationArguments(dynamic.gatewayHost), [
    "--ask-for-approval", "never",
    "--model", "gpt-5.6-sol",
    "--sandbox", "danger-full-access",
    "--cd", "/workspace",
    "--strict-config",
    "-c", 'model_provider="brain_gateway"',
    "-c", 'model_reasoning_effort="minimal"',
    "-c", 'model_providers.brain_gateway.name="AI Development Brain synthetic tool-loop gateway"',
    "-c", `model_providers.brain_gateway.base_url="http://${dynamic.gatewayHost}:8080/v1"`,
    "-c", 'model_providers.brain_gateway.wire_api="responses"',
    "-c", 'model_providers.brain_gateway.auth.command="/usr/local/bin/brain-gateway-token"',
    "-c", "model_providers.brain_gateway.auth.args=[]",
    "-c", "model_providers.brain_gateway.auth.timeout_ms=1000",
    "-c", "model_providers.brain_gateway.auth.refresh_interval_ms=0",
    "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules",
    "--skip-git-repo-check", "-",
  ]);
});

test("tool-loop recipes are role-separated and malformed policy inputs fail closed", () => {
  const executor = computeCodexToolLoopRecipe({
    role: "executor",
    dockerfileSha256: "c".repeat(64),
    programHashes: ["d".repeat(64)],
  });
  const upstream = computeCodexToolLoopRecipe({
    role: "upstream",
    dockerfileSha256: "c".repeat(64),
    programHashes: ["d".repeat(64)],
  });
  match(executor.tag, /^ai-dev-brain\/codex-tool-loop-executor:/u);
  equal(executor.recipe_sha256 === upstream.recipe_sha256, false);
  throws(() => computeCodexToolLoopRecipe({
    role: "judge",
    dockerfileSha256: "c".repeat(64),
    programHashes: ["d".repeat(64)],
  }), /role/u);
  throws(() => buildCodexToolLoopContainerArguments({ role: "executor", imageId: "latest" }), /image id|run id/u);
});

test("the registered plan remains explicitly synthetic and non-evidence", async () => {
  const plan = await loadCodexToolLoopPreflightPlan({ brainRoot });
  equal(plan.kind, "codex-tool-loop-integration-preflight-plan");
  equal(plan.authority, "design-time-policy-only");
  equal(plan.evidence_eligible, false);
  equal(plan.acceptance_effect, null);
  equal(plan.policy.id, CODEX_TOOL_LOOP_POLICY.id);
  deepEqual(Object.keys(plan.recipes).sort(), ["executor", "gateway", "upstream"]);
});

test("CLI parsing is bounded and never infers package or record paths", async () => {
  const calls = [];
  let output = "";
  const operations = {
    plan: async (options) => (calls.push(["plan", options]), { kind: "plan" }),
    fetch: async (options) => (calls.push(["fetch", options]), { kind: "fetch" }),
    run: async (options) => (calls.push(["run", options]), { kind: "run" }),
    verify: async (options) => (calls.push(["verify", options]), { kind: "verify" }),
  };
  await runCodexToolLoopPreflightCli({
    argv: ["run", "--package", resolve(brainRoot, "fixture.tgz")],
    brainRoot,
    operations,
    writeOut: (value) => { output += value; },
  });
  equal(calls[0][0], "run");
  equal(calls[0][1].packagePath, resolve(brainRoot, "fixture.tgz"));
  match(output, /"kind": "run"/u);
  await rejects(
    runCodexToolLoopPreflightCli({ argv: ["run"], brainRoot, operations, writeOut: () => {} }),
    /Usage/u,
  );
  await rejects(
    runCodexToolLoopPreflight({ brainRoot, packagePath: "relative.tgz" }),
    /absolute/u,
  );
});
