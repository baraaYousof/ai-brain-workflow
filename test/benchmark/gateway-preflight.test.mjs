import { equal, match, ok, rejects, throws } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  loadGatewayPreflightPlan,
  runGatewayPreflight,
  verifyGatewayContainerInspect,
  verifyGatewayImageInspect,
  verifyGatewayPreflightRecord,
} from "../../src/benchmark/gateway-preflight.mjs";
import {
  buildContainerCreateArguments,
  containsGatewaySecret,
  gatewaySha256,
} from "../../src/benchmark/gateway-preflight-policy.mjs";
import { serializeCanonicalJson } from "../../src/benchmark/evidence-bundle.mjs";
import {
  parseGatewayPreflightArguments,
} from "../../src/benchmark/gateway-preflight-cli.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const imageId = `sha256:${"a".repeat(64)}`;
const runId = "gateway-20260720T000000Z-abcdefabcdef";

function gatewayInspectFixture() {
  const attempt = "brain-gw-attempt-abcdefabcdef";
  const upstream = "brain-gw-upstream-abcdefabcdef";
  const gatewayToken = resolve("D:/temporary/gateway-token");
  const gatewayCredential = resolve("D:/temporary/gateway-credential");
  const containerId = "b".repeat(64);
  const state = {
    addresses: { gateway: "172.30.0.10", gatewayUpstream: "172.31.0.11", upstream: "172.31.0.10" },
    containers: { gateway: containerId },
    images: { gateway: { id: imageId } },
    networks: { attempt: { name: attempt }, upstream: { name: upstream } },
    paths: { gatewayCredential, gatewayToken },
    runId,
  };
  const inspect = {
    Args: ["/opt/brain/gateway.mjs"],
    Config: {
      AttachStdin: false,
      Cmd: ["/opt/brain/gateway.mjs"],
      Entrypoint: ["/usr/local/bin/node"],
      Env: [
        "GATEWAY_ATTEMPT_TOKEN_FILE=/run/secrets/attempt-token",
        `GATEWAY_RUN_ID=${runId}`,
        "GATEWAY_UPSTREAM_CREDENTIAL_FILE=/run/secrets/upstream-credential",
        "GATEWAY_UPSTREAM_HOST=172.31.0.10",
        "HOME=/nonexistent",
        "LANG=C",
        "LC_ALL=C",
        "NODE_VERSION=22.23.1",
        "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "YARN_VERSION=1.22.22",
      ],
      ExposedPorts: null,
      Hostname: "gateway",
      Image: imageId,
      Labels: {
        "ai.dev-brain.gateway-preflight.policy": "offline-model-gateway-preflight-v1",
        "ai.dev-brain.gateway-preflight.role": "gateway",
        "ai.dev-brain.gateway-preflight.run-id": runId,
      },
      OpenStdin: false,
      StdinOnce: false,
      Tty: false,
      User: "65532:65532",
      Volumes: null,
      WorkingDir: "/opt/brain",
    },
    HostConfig: {
      AutoRemove: false,
      Binds: null,
      CapAdd: null,
      CapDrop: ["ALL"],
      DeviceRequests: null,
      Devices: null,
      IpcMode: "private",
      Links: null,
      Memory: 268_435_456,
      Mounts: [
        { ReadOnly: true, Source: gatewayToken, Target: "/run/secrets/attempt-token", Type: "bind" },
        { ReadOnly: true, Source: gatewayCredential, Target: "/run/secrets/upstream-credential", Type: "bind" },
      ],
      NanoCpus: 1_000_000_000,
      NetworkMode: attempt,
      PidMode: "",
      PidsLimit: 64,
      PortBindings: {},
      Privileged: false,
      PublishAllPorts: false,
      ReadonlyRootfs: true,
      RestartPolicy: { Name: "no" },
      Runtime: "runc",
      SecurityOpt: ["no-new-privileges=true"],
      Tmpfs: { "/tmp": "rw,noexec,nosuid,nodev,size=67108864,mode=1777" },
      UTSMode: "",
    },
    Id: containerId,
    Image: imageId,
    Mounts: [
      { Destination: "/run/secrets/attempt-token", RW: false, Source: gatewayToken, Type: "bind" },
      { Destination: "/run/secrets/upstream-credential", RW: false, Source: gatewayCredential, Type: "bind" },
    ],
    NetworkSettings: { Networks: {
      [attempt]: { IPAMConfig: { IPv4Address: "172.30.0.10" } },
      [upstream]: { IPAMConfig: { IPv4Address: "172.31.0.11" } },
    } },
    Path: "/usr/local/bin/node",
    State: { Status: "created" },
  };
  return { inspect, state };
}

function deterministicBytes() {
  let value = 1;
  return (size) => Buffer.alloc(size, value++);
}

async function temporaryRoot(context) {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-gateway-test-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "records"));
  await mkdir(join(root, "workspace"));
  return root;
}

test("static plan is capability-only and binds three immutable recipes", async () => {
  const plan = await loadGatewayPreflightPlan({ brainRoot: repositoryRoot });
  equal(plan.authority, "design-time-policy-only");
  equal(plan.evidence_eligible, false);
  equal(plan.policy.internal_networks, 2);
  equal(plan.policy.long_credential_transport, "read-only-file-mount");
  equal(Object.keys(plan.recipes).sort().join(","), "executor,gateway,upstream");
  for (const recipe of Object.values(plan.recipes)) {
    match(recipe.base_image, /@sha256:[a-f0-9]{64}$/u);
    match(recipe.recipe_sha256, /^[a-f0-9]{64}$/u);
  }
});

test("container argv exposes paths and fixed IPs but no long credential bytes", () => {
  const arguments_ = buildContainerCreateArguments({
    role: "gateway",
    imageId,
    name: "brain-gw-gateway-abcdefabcdef",
    network: "brain-gw-attempt-abcdefabcdef",
    ipAddress: "172.30.0.10",
    runId,
    attemptTokenPath: resolve("D:/temporary/gateway-token"),
    gatewayCredentialPath: resolve("D:/temporary/gateway-credential"),
    upstreamHost: "172.31.0.10",
  });
  equal(containsGatewaySecret(Buffer.from(JSON.stringify(arguments_))), false);
  equal(arguments_.includes("--ip"), true);
  equal(arguments_.includes("172.30.0.10"), true);
  equal(arguments_.filter((value) => value === "--mount").length, 2);
  equal(arguments_.some((value) => /docker\.sock/u.test(value) || ["--privileged", "--publish", "-p"].includes(value)), false);
  equal(arguments_.some((value) => value === "GATEWAY_UPSTREAM_HOST=172.31.0.10"), true);
});

test("image and container verification reject reordered or substituted execution configuration", () => {
  const recipe = { recipe_sha256: "c".repeat(64) };
  const image = [{
    Architecture: "amd64",
    Config: {
      Entrypoint: ["/usr/local/bin/node", "/opt/brain/gateway.mjs"],
      Labels: { "ai.dev-brain.gateway-preflight.recipe-sha256": recipe.recipe_sha256 },
      User: "65532:65532",
      WorkingDir: "/opt/brain",
    },
    Id: imageId,
    Os: "linux",
  }];
  equal(verifyGatewayImageInspect(Buffer.from(JSON.stringify(image)), "gateway", recipe).id, imageId);
  image[0].Config.Entrypoint.reverse();
  throws(
    () => verifyGatewayImageInspect(Buffer.from(JSON.stringify(image)), "gateway", recipe),
    (error) => error.code === "IMAGE_MISMATCH",
  );

  const { inspect, state } = gatewayInspectFixture();
  equal(verifyGatewayContainerInspect(inspect, "gateway", state).state, "created");
  inspect.Config.Cmd = ["/opt/brain/fake-upstream.mjs"];
  inspect.HostConfig.NetworkMode = state.networks.upstream.name;
  throws(
    () => verifyGatewayContainerInspect(inspect, "gateway", state),
    (error) => error.code === "CREATE_MISMATCH" && /command, primary-network/u.test(error.message),
  );
});

test("artifact leak negative control writes a verifiable failed record without leaked bytes", async (context) => {
  const root = await temporaryRoot(context);
  const result = await runGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-artifact",
    recordsRoot: join(root, "records"),
    workspaceRoot: join(root, "workspace"),
    clock: () => new Date("2026-07-20T00:00:00.000Z"),
    randomBytes: deterministicBytes(),
  });
  equal(result.record.capability, "failed");
  equal(result.record.failure.code, "NEGATIVE_ARTIFACT_REJECTED");
  equal(result.record.failure.expected, true);
  equal(result.record.artifacts.length, 1);
  equal(result.record.artifacts[0].label, "scanner-control");
  equal(containsGatewaySecret(await readFile(join(result.directory, "gateway-preflight.json"))), false);
  equal((await verifyGatewayPreflightRecord({ directory: result.directory })).valid, true);
});

test("record verifier rejects artifact and detached-hash tampering", async (context) => {
  const root = await temporaryRoot(context);
  const first = await runGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-artifact",
    recordsRoot: join(root, "records"),
    workspaceRoot: join(root, "workspace"),
    clock: () => new Date("2026-07-20T00:00:01.000Z"),
    randomBytes: deterministicBytes(),
  });
  const artifactPath = join(first.directory, first.record.artifacts[0].path);
  await writeFile(artifactPath, "tampered\n");
  await rejects(verifyGatewayPreflightRecord({ directory: first.directory }), /artifact scanner-control failed verification/u);

  const secondRoot = await temporaryRoot(context);
  const second = await runGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-artifact",
    recordsRoot: join(secondRoot, "records"),
    workspaceRoot: join(secondRoot, "workspace"),
    clock: () => new Date("2026-07-20T00:00:02.000Z"),
    randomBytes: deterministicBytes(),
  });
  await writeFile(join(second.directory, "gateway-preflight.sha256"), `${"0".repeat(64)}  gateway-preflight.json\n`);
  await rejects(verifyGatewayPreflightRecord({ directory: second.directory }), /detached hash is invalid/u);
});

test("record verifier rejects a recomputed hash around altered nested evidence", async (context) => {
  const root = await temporaryRoot(context);
  const result = await runGatewayPreflight({
    brainRoot: repositoryRoot,
    mode: "negative-artifact",
    recordsRoot: join(root, "records"),
    workspaceRoot: join(root, "workspace"),
    clock: () => new Date("2026-07-20T00:00:03.000Z"),
    randomBytes: deterministicBytes(),
  });
  const recordPath = join(result.directory, "gateway-preflight.json");
  const record = JSON.parse(await readFile(recordPath, "utf8"));
  record.policy.timeout_ms += 1;
  const bytes = Buffer.from(serializeCanonicalJson(record));
  await writeFile(recordPath, bytes);
  await writeFile(
    join(result.directory, "gateway-preflight.sha256"),
    `${gatewaySha256(bytes)}  gateway-preflight.json\n`,
  );
  await rejects(
    verifyGatewayPreflightRecord({ directory: result.directory }),
    /policy differs from the registered v1 policy/u,
  );
});

test("CLI parser is closed around explicit pull and verification operations", () => {
  equal(parseGatewayPreflightArguments(["run", "--pull-base"]).pullBase, true);
  equal(parseGatewayPreflightArguments(["negative-artifact"]).command, "negative-artifact");
  ok(parseGatewayPreflightArguments(["verify", "--record", resolve("D:/record")]).record);
  rejects(async () => parseGatewayPreflightArguments(["verify"]), /requires --record/u);
});

test("gateway preflight source cannot mutate benchmark authority or use a real provider client", async () => {
  const paths = [
    "src/benchmark/gateway-preflight-policy.mjs",
    "src/benchmark/gateway-preflight.mjs",
    "src/benchmark/gateway-preflight-cli.mjs",
    "scripts/preflight-gateway.mjs",
  ];
  const source = (await Promise.all(paths.map((path) => readFile(join(repositoryRoot, path), "utf8")))).join("\n");
  equal(/writeFile\([^\n]*(?:manifest\.json|judge-result)/u.test(source), false);
  equal(/@anthropic|openai\b|google-generative|CODEX_API_KEY|OPENAI_API_KEY/u.test(source), false);
  const schema = JSON.parse(await readFile(join(repositoryRoot, "benchmark/schemas/gateway-capability-preflight.schema.json"), "utf8"));
  equal(schema.properties.evidence_eligible.const, false);
  equal(schema.properties.attempt_id.const, null);
  equal(schema.properties.claim.properties.benchmark_eligible.const, false);
  equal(schema.properties.claim.properties.real_provider_credential.const, false);
});
