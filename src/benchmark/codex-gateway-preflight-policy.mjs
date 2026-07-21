import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import { CODEX_PREFLIGHT_PACKAGE } from "./codex-package.mjs";

export const CODEX_GATEWAY_PREFLIGHT_MODEL = "gpt-5.6-sol";

export const CODEX_GATEWAY_PREFLIGHT_POLICY = Object.freeze({
  id: "codex-gateway-capability-preflight-v1",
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
  max_artifact_bytes: 4 * 1024 * 1024,
  max_artifact_count: 48,
  max_record_bytes: 1024 * 1024,
  roles: Object.freeze({
    executor: Object.freeze({
      entrypoint: "/usr/local/bin/brain-codex-gateway-preflight",
      workdir: "/workspace",
    }),
    gateway: Object.freeze({
      entrypoint: "/usr/local/bin/node",
      entrypoint_args: Object.freeze(["/opt/brain/gateway.mjs"]),
      workdir: "/opt/brain",
    }),
    upstream: Object.freeze({
      entrypoint: "/usr/local/bin/node",
      entrypoint_args: Object.freeze(["/opt/brain/fake-responses-upstream.mjs"]),
      workdir: "/opt/brain",
    }),
  }),
});

export const CODEX_GATEWAY_PREFLIGHT_LIMITATIONS = Object.freeze([
  "This is dated machine-capability evidence for one synthetic offline Docker run, not benchmark attempt evidence.",
  "The Docker daemon, Desktop VM, host kernel, controller, operator, base images, npm registry, and package publisher remain trusted.",
  "No hosted provider, real provider credential, TLS path, billing path, or provider-side authentication was exercised.",
  "The fake upstream implements only the bounded Responses stream required by the pinned Codex proof; general provider compatibility is not claimed.",
  "The executor made no tool calls and used a read-only Codex sandbox inside a hardened container; arbitrary agent tools and production workloads remain unproven.",
  "Named direct-connection failures and two internal networks are observations, not proof of general model-only egress or kernel-level isolation.",
  "Per-attempt benchmark isolation, benchmark eligibility, production readiness, side channels, kernel escapes, denial of service, and supply-chain compromise remain out of scope.",
]);

const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const RUN_ID_PATTERN = /^codex-gateway-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;

export class CodexGatewayPreflightError extends Error {
  constructor(code, message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "CodexGatewayPreflightError";
    this.code = code;
    this.details = details;
  }
}

export function codexGatewaySha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function codexGatewayDomainHash(domain, value) {
  return codexGatewaySha256(Buffer.concat([
    Buffer.from(`ai-dev-brain/codex-gateway-preflight/v1/${domain}\0`),
    Buffer.from(value),
  ]));
}

function requireString(value, label, maximum = 4_000) {
  if (
    typeof value !== "string" || value.length === 0 || value.length > maximum ||
    value.includes("\0") || value.includes("\r") || value.includes("\n")
  ) throw new CodexGatewayPreflightError("INVALID_ARGUMENT", `${label} is invalid`);
  return value;
}

function requireRunId(value) {
  if (!RUN_ID_PATTERN.test(value ?? "")) throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "run id is invalid");
  return value;
}

function requireImageId(value) {
  if (!IMAGE_ID_PATTERN.test(value ?? "")) throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "image id is invalid");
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

export function codexGatewayEnvironment(role, dynamic) {
  const environment = commonEnvironment();
  if (role === "executor") {
    environment.HOME = "/codex-home";
    Object.assign(environment, {
      CODEX_ATTEMPT_BRIDGE_GATEWAY: dynamic.attemptBridgeGateway,
      CODEX_CI: "1",
      CODEX_GATEWAY_HOST: dynamic.gatewayHost,
      CODEX_GATEWAY_TOKEN_FILE: "/run/secrets/attempt-token",
      CODEX_HOME: "/codex-home",
      CODEX_PREFLIGHT_NONCE: dynamic.nonce,
      CODEX_UPSTREAM_DIRECT_HOST: dynamic.upstreamHost,
      NO_COLOR: "1",
    });
  } else {
    environment.HOME = "/nonexistent";
    if (role === "gateway") {
      Object.assign(environment, {
        GATEWAY_ATTEMPT_TOKEN_FILE: "/run/secrets/attempt-token",
        GATEWAY_RUN_ID: dynamic.runId,
        GATEWAY_UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
        GATEWAY_UPSTREAM_HOST: dynamic.upstreamHost,
      });
    } else if (role === "upstream") {
      Object.assign(environment, {
        CODEX_PREFLIGHT_NONCE: dynamic.nonce,
        CODEX_PREFLIGHT_RUN_ID: dynamic.runId,
        UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
      });
    }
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
  if (!isAbsolute(source)) throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "mount source must be absolute");
  return `type=bind,src=${source},dst=${target},${readonly ? "readonly," : ""}bind-propagation=rprivate`;
}

function commonCreateArguments({ name, hostname, network, ipAddress, role, runId }) {
  const definition = CODEX_GATEWAY_PREFLIGHT_POLICY.roles[role];
  return [
    "create",
    "--name", name,
    "--hostname", hostname,
    "--user", CODEX_GATEWAY_PREFLIGHT_POLICY.user,
    "--workdir", definition.workdir,
    "--network", network,
    "--network-alias", hostname,
    "--ip", ipAddress,
    "--runtime", CODEX_GATEWAY_PREFLIGHT_POLICY.runtime,
    "--read-only",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges=true",
    "--pids-limit", String(CODEX_GATEWAY_PREFLIGHT_POLICY.pids_limit),
    "--memory", String(CODEX_GATEWAY_PREFLIGHT_POLICY.memory_bytes),
    "--cpus", String(CODEX_GATEWAY_PREFLIGHT_POLICY.nano_cpus / 1_000_000_000),
    "--tmpfs", `/tmp:rw,noexec,nosuid,nodev,size=${CODEX_GATEWAY_PREFLIGHT_POLICY.tmpfs_bytes},mode=1777`,
    "--restart", "no",
    "--stop-timeout", "5",
    "--ulimit", "nofile=256:256",
    "--label", `ai.dev-brain.codex-gateway-preflight.policy=${CODEX_GATEWAY_PREFLIGHT_POLICY.id}`,
    "--label", `ai.dev-brain.codex-gateway-preflight.run-id=${runId}`,
    "--label", `ai.dev-brain.codex-gateway-preflight.role=${role}`,
  ];
}

export function buildCodexGatewayContainerArguments({
  role,
  imageId,
  name,
  network,
  runId,
  targetPath,
  executorTokenPath,
  gatewayTokenPath,
  gatewayCredentialPath,
  upstreamCredentialPath,
  gatewayHost,
  upstreamHost,
  attemptBridgeGateway,
  nonce,
  injectedCredentialEnv = null,
  ipAddress,
}) {
  if (!Object.hasOwn(CODEX_GATEWAY_PREFLIGHT_POLICY.roles, role)) {
    throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "role is invalid");
  }
  requireRunId(runId);
  requireImageId(imageId);
  requireString(name, "container name", 128);
  requireString(network, "network", 128);
  requireString(ipAddress, "container IP address", 64);
  const hostname = role === "upstream" ? "codex-fake-upstream" : role;
  const dynamic = { attemptBridgeGateway, gatewayHost, nonce, runId, upstreamHost };
  const arguments_ = commonCreateArguments({ name, hostname, network, ipAddress, role, runId });
  if (role === "executor") {
    arguments_.push("--tmpfs", `/codex-home:rw,noexec,nosuid,nodev,size=${CODEX_GATEWAY_PREFLIGHT_POLICY.tmpfs_bytes},uid=65532,gid=65532,mode=0700`);
  }
  arguments_.push(...environmentArguments(codexGatewayEnvironment(role, dynamic)));
  if (role === "executor") {
    arguments_.push("--mount", bind(targetPath, "/workspace", false));
    arguments_.push("--mount", bind(executorTokenPath, "/run/secrets/attempt-token"));
    if (injectedCredentialEnv !== null) {
      arguments_.push("--env-file", requireString(injectedCredentialEnv, "injected credential env file"));
    }
  } else if (role === "gateway") {
    arguments_.push("--mount", bind(gatewayTokenPath, "/run/secrets/attempt-token"));
    arguments_.push("--mount", bind(gatewayCredentialPath, "/run/secrets/upstream-credential"));
  } else {
    arguments_.push("--mount", bind(upstreamCredentialPath, "/run/secrets/upstream-credential"));
  }
  arguments_.push("--entrypoint", CODEX_GATEWAY_PREFLIGHT_POLICY.roles[role].entrypoint, imageId);
  if (role !== "executor") arguments_.push(...CODEX_GATEWAY_PREFLIGHT_POLICY.roles[role].entrypoint_args);
  return arguments_;
}

export function buildCodexGatewayNetworkArguments({ name, runId, role }) {
  requireRunId(runId);
  requireString(name, "network name", 128);
  if (!new Set(["attempt", "upstream"]).has(role)) {
    throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "network role is invalid");
  }
  return [
    "network", "create",
    "--driver", "bridge",
    "--internal",
    "--label", `ai.dev-brain.codex-gateway-preflight.policy=${CODEX_GATEWAY_PREFLIGHT_POLICY.id}`,
    "--label", `ai.dev-brain.codex-gateway-preflight.run-id=${runId}`,
    "--label", `ai.dev-brain.codex-gateway-preflight.role=${role}`,
    name,
  ];
}

export function computeCodexGatewayRecipe({ role, dockerfileSha256, programHashes }) {
  if (!new Set(["executor", "upstream"]).has(role)) {
    throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "recipe role is invalid");
  }
  if (!HASH_PATTERN.test(dockerfileSha256 ?? "") || !Array.isArray(programHashes) ||
      programHashes.length === 0 || programHashes.some((value) => !HASH_PATTERN.test(value))) {
    throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "recipe hashes are invalid");
  }
  const input = {
    base_image: CODEX_GATEWAY_PREFLIGHT_POLICY.node_base,
    codex_package_sha512: role === "executor" ? CODEX_PREFLIGHT_PACKAGE.sha512 : null,
    dockerfile_sha256: dockerfileSha256,
    platform: CODEX_GATEWAY_PREFLIGHT_POLICY.platform,
    program_hashes: programHashes,
    role,
  };
  const recipeSha256 = codexGatewayDomainHash("image-recipe", JSON.stringify(input));
  return {
    ...input,
    recipe_sha256: recipeSha256,
    tag: `ai-dev-brain/codex-gateway-${role}:${recipeSha256.slice(0, 20)}`,
  };
}

export function codexProviderArguments(gatewayHost) {
  requireString(gatewayHost, "gateway host", 64);
  return [
    "--ask-for-approval", "never",
    "--model", CODEX_GATEWAY_PREFLIGHT_MODEL,
    "--sandbox", "read-only",
    "--cd", "/workspace",
    "--strict-config",
    "-c", 'model_provider="brain_gateway"',
    "-c", 'model_reasoning_effort="minimal"',
    "-c", 'model_providers.brain_gateway.name="AI Development Brain synthetic gateway"',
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

export function publicCodexGatewayPolicy() {
  return {
    auth_transport: "command-backed-read-only-one-run-token-file",
    cap_drop_all: true,
    id: CODEX_GATEWAY_PREFLIGHT_POLICY.id,
    internal_networks: 2,
    memory_bytes_per_container: CODEX_GATEWAY_PREFLIGHT_POLICY.memory_bytes,
    nano_cpus_per_container: CODEX_GATEWAY_PREFLIGHT_POLICY.nano_cpus,
    no_new_privileges: true,
    no_published_ports: true,
    pids_limit_per_container: CODEX_GATEWAY_PREFLIGHT_POLICY.pids_limit,
    read_only_roots: true,
    runtime: CODEX_GATEWAY_PREFLIGHT_POLICY.runtime,
    runtime_network_access: "two-internal-docker-networks-only",
    sandbox: "read-only",
    secret_artifact_scan: true,
    timeout_ms: CODEX_GATEWAY_PREFLIGHT_POLICY.timeout_ms,
    user: CODEX_GATEWAY_PREFLIGHT_POLICY.user,
  };
}
