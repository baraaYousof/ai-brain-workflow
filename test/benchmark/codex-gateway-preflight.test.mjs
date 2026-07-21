import { equal, match, ok, rejects, throws } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  loadCodexGatewayPreflightPlan,
  runCodexGatewayPreflight,
  verifyCodexGatewayPreflightRecord,
} from "../../src/benchmark/codex-gateway-preflight.mjs";
import {
  buildCodexGatewayContainerArguments,
  codexGatewaySha256,
  codexProviderArguments,
} from "../../src/benchmark/codex-gateway-preflight-policy.mjs";
import { serializeCanonicalJson } from "../../src/benchmark/evidence-bundle.mjs";
import {
  CODEX_PREFLIGHT_PACKAGE,
  assertCodexPackageFacts,
  fetchCodexPackage,
} from "../../src/benchmark/codex-package.mjs";
import {
  parseCodexGatewayPreflightArguments,
} from "../../src/benchmark/codex-gateway-preflight-cli.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const imageId = `sha256:${"a".repeat(64)}`;
const runId = "codex-gateway-20260720T000000Z-abcdefabcdef";

function deterministicBytes() {
  let value = 1;
  return (size) => Buffer.alloc(size, value++);
}

async function temporaryRoot(context) {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-codex-gateway-test-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "records"));
  await mkdir(join(root, "workspace"));
  return root;
}

test("package facts require the exact byte count and both published digests", () => {
  const valid = assertCodexPackageFacts({
    bytes: CODEX_PREFLIGHT_PACKAGE.package_bytes,
    sha1: CODEX_PREFLIGHT_PACKAGE.sha1,
    sha512: CODEX_PREFLIGHT_PACKAGE.sha512,
  });
  equal(valid.integrity, CODEX_PREFLIGHT_PACKAGE.integrity);
  throws(
    () => assertCodexPackageFacts({ ...valid, bytes: valid.bytes - 1 }),
    (error) => error.code === "PACKAGE_INTEGRITY_MISMATCH",
  );
  throws(
    () => assertCodexPackageFacts({ ...valid, sha512: "0".repeat(128) }),
    (error) => error.code === "PACKAGE_INTEGRITY_MISMATCH",
  );
});

test("package fetch requires an explicit absolute cache root before network access", async () => {
  let called = false;
  const fetcher = async () => {
    called = true;
    throw new Error("network must not be reached");
  };
  await rejects(
    fetchCodexPackage({ cacheRoot: "relative-cache", fetcher }),
    (error) => error.code === "PACKAGE_PATH_INVALID",
  );
  equal(called, false);
});

test("provider arguments use command auth and contain no provider credential environment variable", () => {
  const arguments_ = codexProviderArguments("172.30.0.10");
  equal(arguments_.includes("--ephemeral"), true);
  equal(arguments_.includes("--ignore-user-config"), true);
  equal(arguments_.includes("--ignore-rules"), true);
  equal(arguments_.includes("read-only"), true);
  equal(arguments_.includes("gpt-5.6-sol"), true);
  equal(arguments_.some((value) => value.includes('auth.command="/usr/local/bin/brain-gateway-token"')), true);
  equal(arguments_.some((value) => /OPENAI_API_KEY|CODEX_API_KEY|brain-upstream-secret/u.test(value)), false);
});

test("executor create arguments mount only workspace and one-run token and expose no long credential", () => {
  const arguments_ = buildCodexGatewayContainerArguments({
    role: "executor",
    imageId,
    name: "brain-codex-executor-abcdefabcdef",
    network: "brain-codex-attempt-abcdefabcdef",
    ipAddress: "172.30.0.11",
    runId,
    targetPath: resolve("D:/temporary/target"),
    executorTokenPath: resolve("D:/temporary/token"),
    gatewayHost: "172.30.0.10",
    upstreamHost: "172.31.0.10",
    attemptBridgeGateway: "172.30.0.1",
    nonce: "f".repeat(64),
  });
  equal(arguments_.filter((value) => value === "--mount").length, 2);
  equal(arguments_.some((value) => value.includes("/run/secrets/upstream-credential")), false);
  equal(arguments_.some((value) => /OPENAI_API_KEY|CODEX_API_KEY|brain-upstream-secret/u.test(value)), false);
  equal(arguments_.some((value) => value === "--privileged" || value === "-p"), false);
});

test("static plan keeps Codex proof outside benchmark and hosted-provider authority", async () => {
  const plan = await loadCodexGatewayPreflightPlan({ brainRoot: repositoryRoot });
  equal(plan.authority, "design-time-policy-only");
  equal(plan.evidence_eligible, false);
  equal(plan.runtime_network_fetch, false);
  equal(plan.policy.auth_transport, "command-backed-read-only-one-run-token-file");
  equal(plan.codex_package.cli_version, "0.144.6");
  equal(Object.keys(plan.recipes).sort().join(","), "executor,gateway,upstream");
  for (const recipe of Object.values(plan.recipes)) match(recipe.recipe_sha256, /^[a-f0-9]{64}$/u);
});

test("tampered-package control writes a verifiable failed record before Docker use", async (context) => {
  const root = await temporaryRoot(context);
  const result = await runCodexGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-package",
    recordsRoot: join(root, "records"),
    workspaceRoot: join(root, "workspace"),
    clock: () => new Date("2026-07-20T00:00:00.000Z"),
    randomBytes: deterministicBytes(),
  });
  equal(result.record.capability, "failed");
  equal(result.record.failure.code, "NEGATIVE_PACKAGE_REJECTED");
  equal(result.record.failure.expected, true);
  equal(result.record.engine, null);
  equal(result.record.negative_control.service_containers_started, false);
  equal((await verifyCodexGatewayPreflightRecord({ directory: result.directory })).valid, true);
});

test("record verifier rejects detached-hash and artifact tampering", async (context) => {
  const root = await temporaryRoot(context);
  const result = await runCodexGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-package",
    recordsRoot: join(root, "records"),
    workspaceRoot: join(root, "workspace"),
    clock: () => new Date("2026-07-20T00:00:01.000Z"),
    randomBytes: deterministicBytes(),
  });
  await writeFile(join(result.directory, "codex-gateway-preflight.sha256"), `${"0".repeat(64)}  codex-gateway-preflight.json\n`);
  await rejects(verifyCodexGatewayPreflightRecord({ directory: result.directory }), /detached hash is invalid/u);

  const secondRoot = await temporaryRoot(context);
  const second = await runCodexGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-package",
    recordsRoot: join(secondRoot, "records"),
    workspaceRoot: join(secondRoot, "workspace"),
    clock: () => new Date("2026-07-20T00:00:02.000Z"),
    randomBytes: deterministicBytes(),
  });
  const registration = second.record.artifacts.find((artifact) => artifact.label === "registration");
  ok(registration);
  await writeFile(join(second.directory, registration.path), "tampered\n");
  await rejects(verifyCodexGatewayPreflightRecord({ directory: second.directory }), /artifact registration failed verification/u);
});

test("record verifier rejects semantic authority tampering after internally consistent rehashing", async (context) => {
  const root = await temporaryRoot(context);
  const result = await runCodexGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-package",
    recordsRoot: join(root, "records"),
    workspaceRoot: join(root, "workspace"),
    clock: () => new Date("2026-07-20T00:00:03.000Z"),
    randomBytes: deterministicBytes(),
  });
  const recordPath = join(result.directory, "codex-gateway-preflight.json");
  const record = JSON.parse(await readFile(recordPath, "utf8"));
  const descriptor = record.artifacts.find((artifact) => artifact.label === "registration");
  ok(descriptor);
  const registrationPath = join(result.directory, descriptor.path);
  const registration = JSON.parse(await readFile(registrationPath, "utf8"));
  registration.production_ready = true;
  const registrationBytes = Buffer.from(serializeCanonicalJson(registration));
  await writeFile(registrationPath, registrationBytes);
  descriptor.bytes = registrationBytes.length;
  descriptor.sha256 = codexGatewaySha256(registrationBytes);
  record.registration_sha256 = descriptor.sha256;
  const recordBytes = Buffer.from(serializeCanonicalJson(record));
  await writeFile(recordPath, recordBytes);
  await writeFile(
    join(result.directory, "codex-gateway-preflight.sha256"),
    `${codexGatewaySha256(recordBytes)}  codex-gateway-preflight.json\n`,
  );
  await rejects(
    verifyCodexGatewayPreflightRecord({ directory: result.directory }),
    /registration authority or policy is invalid/u,
  );
});

test("CLI parser separates fetch from runtime and closes absolute path inputs", () => {
  equal(parseCodexGatewayPreflightArguments(["fetch"]).command, "fetch");
  throws(() => parseCodexGatewayPreflightArguments(["run", "--pull-base"]), /is not valid for run/u);
  ok(parseCodexGatewayPreflightArguments(["run", "--package", resolve("D:/codex.tgz")]).package);
  rejects(async () => parseCodexGatewayPreflightArguments(["verify"]), /requires --record/u);
  rejects(async () => parseCodexGatewayPreflightArguments(["run", "--package", "relative.tgz"]), /must be absolute/u);
});

test("preflight source cannot mutate benchmark authority or invoke a hosted provider SDK", async () => {
  const paths = [
    "src/benchmark/codex-gateway-preflight-policy.mjs",
    "src/benchmark/codex-gateway-preflight.mjs",
    "src/benchmark/codex-gateway-preflight-cli.mjs",
    "src/benchmark/codex-package.mjs",
    "scripts/preflight-codex-gateway.mjs",
  ];
  const source = (await Promise.all(paths.map((path) => readFile(join(repositoryRoot, path), "utf8")))).join("\n");
  equal(/writeFile\([^\n]*(?:manifest\.json|judge-result)/u.test(source), false);
  equal(/@anthropic|google-generative|OPENAI_API_KEY\s*=|CODEX_API_KEY\s*=/u.test(source), false);
});
