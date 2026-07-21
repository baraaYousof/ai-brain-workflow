import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import { CODEX_PREFLIGHT_PACKAGE } from "./codex-package.mjs";

export const CODEX_TOOL_LOOP_MODEL = "gpt-5.6-sol";
export const CODEX_TOOL_LOOP_REQUEST_BUDGET = 2;

export const CODEX_TOOL_LOOP_POLICY = Object.freeze({
  id: "codex-tool-loop-integration-preflight-v1",
  platform: "linux/amd64",
  node_base:
    "mirror.gcr.io/library/node:22-alpine@sha256:16e22a550f3863206a3f701448c45f7912c6896a62de43add43bb9c86130c3e2",
  runtime: "runc",
  user: "65532:65532",
  memory_bytes: 768 * 1024 * 1024,
  nano_cpus: 1_000_000_000,
  pids_limit: 96,
  tmpfs_bytes: 128 * 1024 * 1024,
  timeout_ms: 120_000,
  termination_grace_ms: 5_000,
  max_output_bytes: 2 * 1024 * 1024,
  max_record_bytes: 1024 * 1024,
  roles: Object.freeze({
    executor: Object.freeze({
      entrypoint: "/usr/local/bin/brain-codex-tool-loop-preflight",
      workdir: "/workspace",
    }),
    gateway: Object.freeze({
      entrypoint: "/usr/local/bin/node",
      entrypoint_args: Object.freeze(["/opt/brain/gateway.mjs"]),
      workdir: "/opt/brain",
    }),
    upstream: Object.freeze({
      entrypoint: "/usr/local/bin/node",
      entrypoint_args: Object.freeze(["/opt/brain/fake-tool-loop-upstream.mjs"]),
      workdir: "/opt/brain",
    }),
  }),
});

export const CODEX_TOOL_LOOP_LIMITATIONS = Object.freeze([
  "This is a dated integration-capability proof for one scripted synthetic tool loop, not benchmark evidence.",
  "The upstream dictated the exact shell command; Codex executed a script and did not independently solve a task.",
  "No hosted provider, real credential, provider TLS path, billing path, or provider-side authentication was exercised.",
  "The external judge proves pipeline compatibility only and retains executor_read_barrier_enforced false.",
  "Codex's built-in sandbox is disabled with danger-full-access because nested Bubblewrap cannot run inside the capability-free executor; Docker is the sole enforcement layer, not defense-in-depth or production isolation.",
  "Codex's workspace metadata carve-outs do not apply; post-run metadata integrity must match the pristine pre-execution baseline before Git output is trusted.",
  "The temporary workspace host bind has no hard disk quota; a four-megabyte post-run bound, exact root-entry check, exact patch check, and timeout constrain this scripted proof but do not establish adversarial disk-exhaustion resistance.",
  "A model-generated command can read the synthetic gateway token file, although the raw token is absent from its environment; the token reaches only the fake internal endpoint and is exhausted after two requests, so this design must not carry a real provider credential.",
  "Two named internal networks and direct-connection probes do not prove general model-API-only egress.",
  "Production isolation, arbitrary tools, retries, parallel calls, side channels, kernel escapes, supply-chain compromise, benchmark readiness, and any quality percentage remain out of scope.",
]);

const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const RUN_ID_PATTERN = /^codex-tool-loop-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;

export class CodexToolLoopPreflightError extends Error {
  constructor(code, message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "CodexToolLoopPreflightError";
    this.code = code;
    this.details = details;
  }
}

export function toolLoopSha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function toolLoopDomainHash(domain, value) {
  return toolLoopSha256(Buffer.concat([
    Buffer.from(`ai-dev-brain/codex-tool-loop-preflight/v1/${domain}\0`),
    Buffer.from(value),
  ]));
}

function requireString(value, label, maximum = 4_000) {
  if (
    typeof value !== "string" || value.length === 0 || value.length > maximum ||
    value.includes("\0") || value.includes("\r") || value.includes("\n")
  ) throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", `${label} is invalid`);
  return value;
}

function requireIpv4Literal(value, label) {
  requireString(value, label, 15);
  const octets = value.split(".");
  if (
    octets.length !== 4 ||
    octets.some((octet) => !/^(?:0|[1-9][0-9]{0,2})$/u.test(octet) || Number(octet) > 255)
  ) throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", `${label} is invalid`);
  return value;
}

function requireRunId(value) {
  if (!RUN_ID_PATTERN.test(value ?? "")) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "run id is invalid");
  }
  return value;
}

function requireImageId(value) {
  if (!IMAGE_ID_PATTERN.test(value ?? "")) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "image id is invalid");
  }
  return value;
}

function commonEnvironment() {
  return {
    HOME: "/tmp/brain-codex-home",
    LANG: "C",
    LC_ALL: "C",
    NODE_VERSION: "22.23.1",
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    YARN_VERSION: "1.22.22",
  };
}

export function codexToolLoopEnvironment(role, dynamic) {
  const environment = commonEnvironment();
  if (role === "executor") {
    environment.HOME = "/codex-home";
    Object.assign(environment, {
      CODEX_CI: "1",
      CODEX_GATEWAY_TOKEN_FILE: "/run/secrets/attempt-token",
      CODEX_HOME: "/codex-home",
      NO_COLOR: "1",
      TOOL_LOOP_ATTEMPT_BRIDGE_GATEWAY: dynamic.attemptBridgeGateway,
      TOOL_LOOP_GATEWAY_HOST: dynamic.gatewayHost,
      TOOL_LOOP_NONCE: dynamic.nonce,
      TOOL_LOOP_UPSTREAM_DIRECT_HOST: dynamic.upstreamHost,
    });
  } else if (role === "gateway") {
    environment.HOME = "/nonexistent";
    Object.assign(environment, {
      GATEWAY_ATTEMPT_TOKEN_FILE: "/run/secrets/attempt-token",
      GATEWAY_REQUEST_BUDGET: String(CODEX_TOOL_LOOP_REQUEST_BUDGET),
      GATEWAY_RUN_ID: dynamic.runId,
      GATEWAY_UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
      GATEWAY_UPSTREAM_HOST: dynamic.upstreamHost,
    });
  } else if (role === "upstream") {
    environment.HOME = "/nonexistent";
    Object.assign(environment, {
      TOOL_LOOP_NONCE: dynamic.nonce,
      TOOL_LOOP_RUN_ID: dynamic.runId,
      TOOL_LOOP_WITNESS_FILE: "/run/fixtures/witness",
      UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
    });
  } else {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "role is invalid");
  }
  return environment;
}

function environmentArguments(environment) {
  return Object.entries(environment)
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, value]) => ["--env", `${key}=${value}`]);
}

function bind(source, target, readonly = true) {
  requireString(source, "mount source");
  if (!isAbsolute(source)) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "mount source must be absolute");
  }
  return `type=bind,src=${source},dst=${target},${readonly ? "readonly," : ""}bind-propagation=rprivate`;
}

function commonCreateArguments({ name, hostname, network, ipAddress, role, runId }) {
  return [
    "create",
    "--name", name,
    "--hostname", hostname,
    "--user", CODEX_TOOL_LOOP_POLICY.user,
    "--workdir", CODEX_TOOL_LOOP_POLICY.roles[role].workdir,
    "--network", network,
    "--network-alias", hostname,
    "--ip", ipAddress,
    "--runtime", CODEX_TOOL_LOOP_POLICY.runtime,
    "--read-only",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges=true",
    "--pids-limit", String(CODEX_TOOL_LOOP_POLICY.pids_limit),
    "--memory", String(CODEX_TOOL_LOOP_POLICY.memory_bytes),
    "--cpus", String(CODEX_TOOL_LOOP_POLICY.nano_cpus / 1_000_000_000),
    "--tmpfs", `/tmp:rw,noexec,nosuid,nodev,size=${CODEX_TOOL_LOOP_POLICY.tmpfs_bytes},mode=1777`,
    "--restart", "no",
    "--stop-timeout", "5",
    "--ulimit", "nofile=256:256",
    "--label", `ai.dev-brain.codex-tool-loop.policy=${CODEX_TOOL_LOOP_POLICY.id}`,
    "--label", `ai.dev-brain.codex-tool-loop.run-id=${runId}`,
    "--label", `ai.dev-brain.codex-tool-loop.role=${role}`,
  ];
}

export function buildCodexToolLoopContainerArguments({
  role,
  imageId,
  name,
  network,
  runId,
  ipAddress,
  targetPath,
  executorTokenPath,
  gatewayTokenPath,
  gatewayCredentialPath,
  upstreamCredentialPath,
  witnessPath,
  gatewayHost,
  upstreamHost,
  attemptBridgeGateway,
  nonce,
}) {
  if (!Object.hasOwn(CODEX_TOOL_LOOP_POLICY.roles, role)) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "role is invalid");
  }
  requireRunId(runId);
  requireImageId(imageId);
  requireString(name, "container name", 128);
  requireString(network, "network", 128);
  requireString(ipAddress, "container IP address", 64);
  const hostname = role === "upstream" ? "codex-tool-loop-upstream" : role;
  const dynamic = { attemptBridgeGateway, gatewayHost, nonce, runId, upstreamHost };
  const arguments_ = commonCreateArguments({ name, hostname, network, ipAddress, role, runId });
  if (role === "executor") {
    arguments_.push(
      "--tmpfs",
      `/codex-home:rw,noexec,nosuid,nodev,size=${CODEX_TOOL_LOOP_POLICY.tmpfs_bytes},uid=65532,gid=65532,mode=0700`,
    );
  }
  arguments_.push(...environmentArguments(codexToolLoopEnvironment(role, dynamic)));
  if (role === "executor") {
    arguments_.push("--mount", bind(targetPath, "/workspace", false));
    arguments_.push("--mount", bind(executorTokenPath, "/run/secrets/attempt-token"));
  } else if (role === "gateway") {
    arguments_.push("--mount", bind(gatewayTokenPath, "/run/secrets/attempt-token"));
    arguments_.push("--mount", bind(gatewayCredentialPath, "/run/secrets/upstream-credential"));
  } else {
    arguments_.push("--mount", bind(upstreamCredentialPath, "/run/secrets/upstream-credential"));
    arguments_.push("--mount", bind(witnessPath, "/run/fixtures/witness"));
  }
  arguments_.push("--entrypoint", CODEX_TOOL_LOOP_POLICY.roles[role].entrypoint, imageId);
  if (role !== "executor") arguments_.push(...CODEX_TOOL_LOOP_POLICY.roles[role].entrypoint_args);
  return arguments_;
}

export function buildCodexToolLoopNetworkArguments({ name, runId, role }) {
  requireRunId(runId);
  requireString(name, "network name", 128);
  if (!new Set(["attempt", "upstream"]).has(role)) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "network role is invalid");
  }
  return [
    "network", "create",
    "--driver", "bridge",
    "--internal",
    "--label", `ai.dev-brain.codex-tool-loop.policy=${CODEX_TOOL_LOOP_POLICY.id}`,
    "--label", `ai.dev-brain.codex-tool-loop.run-id=${runId}`,
    "--label", `ai.dev-brain.codex-tool-loop.role=${role}`,
    name,
  ];
}

export function computeCodexToolLoopRecipe({ role, dockerfileSha256, programHashes }) {
  if (!new Set(["executor", "gateway", "upstream"]).has(role)) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "recipe role is invalid");
  }
  if (!HASH_PATTERN.test(dockerfileSha256 ?? "") || !Array.isArray(programHashes) ||
      programHashes.length === 0 || programHashes.some((value) => !HASH_PATTERN.test(value))) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "recipe hashes are invalid");
  }
  const input = {
    base_image: CODEX_TOOL_LOOP_POLICY.node_base,
    codex_package_sha512: role === "executor" ? CODEX_PREFLIGHT_PACKAGE.sha512 : null,
    dockerfile_sha256: dockerfileSha256,
    platform: CODEX_TOOL_LOOP_POLICY.platform,
    program_hashes: programHashes,
    role,
  };
  const recipeSha256 = toolLoopDomainHash("image-recipe", JSON.stringify(input));
  return {
    ...input,
    recipe_sha256: recipeSha256,
    tag: `ai-dev-brain/codex-tool-loop-${role}:${recipeSha256.slice(0, 20)}`,
  };
}

export function codexToolLoopInvocationArguments(gatewayHost) {
  requireIpv4Literal(gatewayHost, "gateway host");
  return [
    "--ask-for-approval", "never",
    "--model", CODEX_TOOL_LOOP_MODEL,
    "--sandbox", "danger-full-access",
    "--cd", "/workspace",
    "--strict-config",
    "-c", 'model_provider="brain_gateway"',
    "-c", 'model_reasoning_effort="minimal"',
    "-c", 'model_providers.brain_gateway.name="AI Development Brain synthetic tool-loop gateway"',
    "-c", `model_providers.brain_gateway.base_url="http://${gatewayHost}:8080/v1"`,
    "-c", 'model_providers.brain_gateway.wire_api="responses"',
    "-c", 'model_providers.brain_gateway.auth.command="/usr/local/bin/brain-gateway-token"',
    "-c", "model_providers.brain_gateway.auth.args=[]",
    "-c", "model_providers.brain_gateway.auth.timeout_ms=1000",
    "-c", "model_providers.brain_gateway.auth.refresh_interval_ms=0",
    "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules",
    "--skip-git-repo-check", "-",
  ];
}

export function publicCodexToolLoopPolicy() {
  return {
    auth_transport: "command-backed-single-run-two-request-model-endpoint-token-file",
    cap_drop_all: true,
    id: CODEX_TOOL_LOOP_POLICY.id,
    internal_networks: 2,
    codex_inner_sandbox: "disabled-danger-full-access",
    enforcement_boundary: "docker-executor-only",
    memory_bytes_per_container: CODEX_TOOL_LOOP_POLICY.memory_bytes,
    nano_cpus_per_container: CODEX_TOOL_LOOP_POLICY.nano_cpus,
    no_new_privileges: true,
    no_published_ports: true,
    pids_limit_per_container: CODEX_TOOL_LOOP_POLICY.pids_limit,
    read_only_roots: true,
    request_budget: CODEX_TOOL_LOOP_REQUEST_BUDGET,
    runtime: CODEX_TOOL_LOOP_POLICY.runtime,
    runtime_network_access: "two-internal-docker-networks-only",
    sandbox: "docker-target-only-writable",
    secret_artifact_scan: true,
    timeout_ms: CODEX_TOOL_LOOP_POLICY.timeout_ms,
    user: CODEX_TOOL_LOOP_POLICY.user,
    workspace_hard_quota: false,
    workspace_post_run_bound_bytes: 4 * 1024 * 1024,
  };
}
