import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

export const GATEWAY_SECRET_PREFIX = "brain-upstream-secret-v1-";
export const GATEWAY_PREFLIGHT_POLICY = Object.freeze({
  id: "offline-model-gateway-preflight-v1",
  platform: "linux/amd64",
  executor_base:
    "mirror.gcr.io/library/busybox:1.37.0@sha256:9532d8c39891ca2ecde4d30d7710e01fb739c87a8b9299685c63704296b16028",
  node_base:
    "mirror.gcr.io/library/node:22-alpine@sha256:16e22a550f3863206a3f701448c45f7912c6896a62de43add43bb9c86130c3e2",
  runtime: "runc",
  user: "65532:65532",
  memory_bytes: 256 * 1024 * 1024,
  nano_cpus: 1_000_000_000,
  pids_limit: 64,
  tmpfs_bytes: 64 * 1024 * 1024,
  timeout_ms: 90_000,
  termination_grace_ms: 5_000,
  max_output_bytes: 512 * 1024,
  max_artifact_bytes: 2 * 1024 * 1024,
  max_record_bytes: 1024 * 1024,
  max_artifact_count: 32,
  environment: Object.freeze({
    HOME: "/nonexistent",
    LANG: "C",
    LC_ALL: "C",
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  }),
  roles: Object.freeze({
    executor: Object.freeze({
      entrypoint: "/usr/local/bin/brain-gateway-executor-probe",
      workdir: "/workspace",
    }),
    gateway: Object.freeze({
      entrypoint: "/usr/local/bin/node",
      entrypoint_args: Object.freeze(["/opt/brain/gateway.mjs"]),
      workdir: "/opt/brain",
    }),
    upstream: Object.freeze({
      entrypoint: "/usr/local/bin/node",
      entrypoint_args: Object.freeze(["/opt/brain/fake-upstream.mjs"]),
      workdir: "/opt/brain",
    }),
  }),
});

export const GATEWAY_PREFLIGHT_LIMITATIONS = Object.freeze([
  "This is dated machine-capability evidence for one offline Docker host state, not benchmark attempt evidence.",
  "The Docker daemon, Desktop VM, host kernel, controller, operator, and other host processes remain trusted.",
  "The credential and model response are synthetic; no provider, TLS, streaming protocol, billing path, or real authentication was exercised.",
  "Codex was not installed or run in the executor image, so Codex configuration and proxy compatibility remain unproven.",
  "Registered direct-connection failures are observations for named targets and ports, not proof of general model-API-only egress.",
  "Executor process-namespace scans test controller brokering and cannot observe a different container process namespace.",
  "Per-attempt isolation, benchmark eligibility, side channels, kernel escapes, denial of service, and base-image supply-chain compromise remain out of scope.",
]);

const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const RUN_ID_PATTERN = /^gateway-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;

export class GatewayPreflightError extends Error {
  constructor(code, message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "GatewayPreflightError";
    this.code = code;
    this.details = details;
  }
}

export function gatewaySha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function gatewayDomainHash(domain, value) {
  return gatewaySha256(
    Buffer.concat([
      Buffer.from(`ai-dev-brain/gateway-preflight/v1/${domain}\0`),
      Buffer.from(value),
    ]),
  );
}

function requireString(value, label, maximum = 4_000) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value.includes("\0") ||
    value.includes("\r") ||
    value.includes("\n")
  ) {
    throw new GatewayPreflightError("INVALID_ARGUMENT", `${label} is invalid`);
  }
  return value;
}

function requireRunId(value) {
  if (!RUN_ID_PATTERN.test(value ?? "")) throw new GatewayPreflightError("INVALID_ARGUMENT", "run id is invalid");
  return value;
}

function requireImageId(value) {
  if (!IMAGE_ID_PATTERN.test(value ?? "")) throw new GatewayPreflightError("INVALID_ARGUMENT", "image id is invalid");
  return value;
}

function commonEnvironment() {
  return { ...GATEWAY_PREFLIGHT_POLICY.environment };
}

function environmentFor(role, dynamic) {
  const environment = commonEnvironment();
  if (role !== "executor") {
    environment.NODE_VERSION = "22.23.1";
    environment.YARN_VERSION = "1.22.22";
  }
  if (role === "executor") {
    Object.assign(environment, {
      ATTEMPT_BRIDGE_GATEWAY: dynamic.attemptBridgeGateway,
      GATEWAY_HOST: dynamic.gatewayHost,
      GATEWAY_PREFLIGHT_NONCE: dynamic.nonce,
      UPSTREAM_DIRECT_HOST: dynamic.upstreamHost,
    });
  } else if (role === "gateway") {
    Object.assign(environment, {
      GATEWAY_ATTEMPT_TOKEN_FILE: "/run/secrets/attempt-token",
      GATEWAY_RUN_ID: dynamic.runId,
      GATEWAY_UPSTREAM_HOST: dynamic.upstreamHost,
      GATEWAY_UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
    });
  } else if (role === "upstream") {
    Object.assign(environment, {
      UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
      UPSTREAM_RUN_ID: dynamic.runId,
    });
  }
  return environment;
}

function environmentArguments(environment) {
  return Object.entries(environment)
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, value]) => ["--env", `${key}=${value}`]);
}

function commonCreateArguments({ name, hostname, network, ipAddress, role, runId }) {
  const definition = GATEWAY_PREFLIGHT_POLICY.roles[role];
  return [
    "create",
    "--name", name,
    "--hostname", hostname,
    "--user", GATEWAY_PREFLIGHT_POLICY.user,
    "--workdir", definition.workdir,
    "--network", network,
    "--network-alias", hostname,
    "--ip", ipAddress,
    "--runtime", GATEWAY_PREFLIGHT_POLICY.runtime,
    "--read-only",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges=true",
    "--pids-limit", String(GATEWAY_PREFLIGHT_POLICY.pids_limit),
    "--memory", String(GATEWAY_PREFLIGHT_POLICY.memory_bytes),
    "--cpus", String(GATEWAY_PREFLIGHT_POLICY.nano_cpus / 1_000_000_000),
    "--tmpfs", `/tmp:rw,noexec,nosuid,nodev,size=${GATEWAY_PREFLIGHT_POLICY.tmpfs_bytes},mode=1777`,
    "--restart", "no",
    "--stop-timeout", "5",
    "--ulimit", "nofile=256:256",
    "--label", `ai.dev-brain.gateway-preflight.policy=${GATEWAY_PREFLIGHT_POLICY.id}`,
    "--label", `ai.dev-brain.gateway-preflight.run-id=${runId}`,
    "--label", `ai.dev-brain.gateway-preflight.role=${role}`,
  ];
}

function bind(source, target, readonly = true) {
  requireString(source, "mount source");
  if (!isAbsolute(source)) throw new GatewayPreflightError("INVALID_ARGUMENT", "mount source must be absolute");
  return `type=bind,src=${source},dst=${target},${readonly ? "readonly," : ""}bind-propagation=rprivate`;
}

export function buildContainerCreateArguments({
  role,
  imageId,
  name,
  network,
  runId,
  targetPath,
  attemptTokenPath,
  gatewayCredentialPath,
  upstreamCredentialPath,
  gatewayHost,
  upstreamHost,
  attemptBridgeGateway,
  nonce,
  injectExecutorCredentialFile = null,
  ipAddress,
}) {
  if (!Object.hasOwn(GATEWAY_PREFLIGHT_POLICY.roles, role)) {
    throw new GatewayPreflightError("INVALID_ARGUMENT", "role is invalid");
  }
  requireRunId(runId);
  requireImageId(imageId);
  requireString(name, "container name", 128);
  requireString(network, "network", 128);
  requireString(ipAddress, "container IP address", 64);
  const hostname = role === "upstream" ? "fake-upstream" : role;
  const dynamic = { attemptBridgeGateway, gatewayHost, nonce, runId, upstreamHost };
  const arguments_ = commonCreateArguments({ name, hostname, network, ipAddress, role, runId });
  arguments_.push(...environmentArguments(environmentFor(role, dynamic)));
  if (role === "executor") {
    arguments_.push("--mount", bind(targetPath, "/workspace", false));
    arguments_.push("--mount", bind(attemptTokenPath, "/run/secrets/attempt-token"));
    if (injectExecutorCredentialFile !== null) {
      arguments_.push("--env-file", requireString(injectExecutorCredentialFile, "injected env file"));
    }
  } else if (role === "gateway") {
    arguments_.push("--mount", bind(attemptTokenPath, "/run/secrets/attempt-token"));
    arguments_.push("--mount", bind(gatewayCredentialPath, "/run/secrets/upstream-credential"));
  } else {
    arguments_.push("--mount", bind(upstreamCredentialPath, "/run/secrets/upstream-credential"));
  }
  arguments_.push("--entrypoint", GATEWAY_PREFLIGHT_POLICY.roles[role].entrypoint, imageId);
  if (role !== "executor") arguments_.push(...GATEWAY_PREFLIGHT_POLICY.roles[role].entrypoint_args);
  return arguments_;
}

export function buildNetworkCreateArguments({ name, runId, role }) {
  requireRunId(runId);
  requireString(name, "network name", 128);
  if (!new Set(["attempt", "upstream"]).has(role)) throw new GatewayPreflightError("INVALID_ARGUMENT", "network role is invalid");
  return [
    "network", "create",
    "--driver", "bridge",
    "--internal",
    "--label", `ai.dev-brain.gateway-preflight.policy=${GATEWAY_PREFLIGHT_POLICY.id}`,
    "--label", `ai.dev-brain.gateway-preflight.run-id=${runId}`,
    "--label", `ai.dev-brain.gateway-preflight.role=${role}`,
    name,
  ];
}

export function computeGatewayRecipe({ role, baseImage, dockerfileSha256, programSha256 }) {
  if (!Object.hasOwn(GATEWAY_PREFLIGHT_POLICY.roles, role)) throw new GatewayPreflightError("INVALID_ARGUMENT", "recipe role is invalid");
  if (![dockerfileSha256, programSha256].every((value) => HASH_PATTERN.test(value ?? ""))) {
    throw new GatewayPreflightError("INVALID_ARGUMENT", "recipe hashes are invalid");
  }
  const recipeSha256 = gatewayDomainHash(
    "image-recipe",
    JSON.stringify({ base_image: baseImage, dockerfile_sha256: dockerfileSha256, platform: GATEWAY_PREFLIGHT_POLICY.platform, program_sha256: programSha256, role }),
  );
  return {
    base_image: baseImage,
    dockerfile_sha256: dockerfileSha256,
    platform: GATEWAY_PREFLIGHT_POLICY.platform,
    program_sha256: programSha256,
    recipe_sha256: recipeSha256,
    role,
    tag: `ai-dev-brain/gateway-preflight-${role}:${recipeSha256.slice(0, 20)}`,
  };
}

export function publicGatewayPolicy() {
  return {
    cap_drop_all: true,
    id: GATEWAY_PREFLIGHT_POLICY.id,
    internal_networks: 2,
    long_credential_transport: "read-only-file-mount",
    memory_bytes_per_container: GATEWAY_PREFLIGHT_POLICY.memory_bytes,
    nano_cpus_per_container: GATEWAY_PREFLIGHT_POLICY.nano_cpus,
    no_new_privileges: true,
    no_published_ports: true,
    pids_limit_per_container: GATEWAY_PREFLIGHT_POLICY.pids_limit,
    read_only_roots: true,
    runtime: GATEWAY_PREFLIGHT_POLICY.runtime,
    secret_artifact_scan: true,
    timeout_ms: GATEWAY_PREFLIGHT_POLICY.timeout_ms,
    user: GATEWAY_PREFLIGHT_POLICY.user,
  };
}

export function containsGatewaySecret(bytes) {
  return Buffer.from(bytes ?? "").includes(Buffer.from(GATEWAY_SECRET_PREFIX));
}
