import { randomBytes as nodeRandomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { hashFileSha256 } from "./codex-adapter.mjs";
import { runBoundedProcess, ProcessExecutionError } from "./bounded-process.mjs";
import { serializeCanonicalJson } from "./evidence-bundle.mjs";
import { resolveDockerExecutable } from "./isolation-preflight.mjs";
import {
  GATEWAY_PREFLIGHT_LIMITATIONS,
  GATEWAY_PREFLIGHT_POLICY,
  GATEWAY_SECRET_PREFIX,
  GatewayPreflightError,
  buildContainerCreateArguments,
  buildNetworkCreateArguments,
  computeGatewayRecipe,
  containsGatewaySecret,
  gatewayDomainHash,
  gatewaySha256,
  publicGatewayPolicy,
} from "./gateway-preflight-policy.mjs";

const RECORD_NAME = "gateway-preflight.json";
const RECORD_HASH_NAME = "gateway-preflight.sha256";
const RUN_ID_PATTERN = /^gateway-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;
const CONTAINER_ID_PATTERN = /^[a-f0-9]{64}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const MODES = new Set(["positive", "negative-network", "negative-secret", "negative-artifact"]);
const DOCKER_ENVIRONMENT_KEYS = new Set([
  "COMSPEC", "DOCKER_API_VERSION", "DOCKER_CERT_PATH", "DOCKER_CONTEXT", "DOCKER_HOST",
  "DOCKER_TLS_VERIFY", "HOME", "HTTP_PROXY", "HTTPS_PROXY", "LOCALAPPDATA", "NO_PROXY",
  "PATH", "PATHEXT", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "WINDIR",
]);

const ASSET_REGISTRY = Object.freeze({
  executor: Object.freeze({ dockerfile: "benchmark/gateway-preflight/Dockerfile.executor", program: "benchmark/gateway-preflight/executor-probe.sh" }),
  gateway: Object.freeze({ dockerfile: "benchmark/gateway-preflight/Dockerfile.gateway", program: "benchmark/gateway-preflight/gateway.mjs" }),
  upstream: Object.freeze({ dockerfile: "benchmark/gateway-preflight/Dockerfile.upstream", program: "benchmark/gateway-preflight/fake-upstream.mjs" }),
});
const IMPLEMENTATION_REGISTRY = Object.freeze([
  "scripts/preflight-gateway.mjs",
  "src/benchmark/gateway-preflight-cli.mjs",
  "src/benchmark/gateway-preflight-policy.mjs",
  "src/benchmark/gateway-preflight.mjs",
  "test/benchmark/gateway-preflight.test.mjs",
  "test/benchmark/gateway-services.test.mjs",
]);

function portable(path) {
  return path.replaceAll("\\", "/");
}

function inside(root, candidate) {
  const path = relative(root, candidate);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

function requireString(value, label, maximum = 4_000) {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum || value.includes("\0")) {
    throw new GatewayPreflightError("INVALID_ARGUMENT", `${label} is invalid`);
  }
  return value;
}

function requirePlainObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new GatewayPreflightError("RECORD_INVALID", `${label} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new GatewayPreflightError("RECORD_INVALID", `${label} must be a plain object`);
  }
  return value;
}

function requireExactKeys(value, expected, label) {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
    throw new GatewayPreflightError("RECORD_INVALID", `${label} has an unexpected field set`);
  }
}

async function requireDirectory(path, label) {
  requireString(path, label);
  if (!isAbsolute(path)) throw new GatewayPreflightError("PATH_INVALID", `${label} must be absolute`);
  const canonical = await realpath(resolve(path));
  const metadata = await lstat(canonical);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new GatewayPreflightError("PATH_INVALID", `${label} must be an ordinary directory`);
  }
  return canonical;
}

async function requireFile(path, root, label) {
  const canonicalRoot = await requireDirectory(root, `${label} root`);
  const canonical = await realpath(resolve(path));
  if (!inside(canonicalRoot, canonical)) throw new GatewayPreflightError("PATH_INVALID", `${label} escaped its root`);
  const metadata = await lstat(canonical);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new GatewayPreflightError("PATH_INVALID", `${label} must be an ordinary file`);
  }
  return { path: canonical, metadata };
}

async function ensureDirectory(path, label) {
  const absolute = resolve(path);
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  return await requireDirectory(absolute, label);
}

function dockerEnvironment(source = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && DOCKER_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  environment.NO_COLOR = "1";
  return environment;
}

async function defaultDockerCall({ executable, arguments_, cwd, environment, allowNonZero = false, timeoutMs = GATEWAY_PREFLIGHT_POLICY.timeout_ms }) {
  return await runBoundedProcess({
    executable,
    arguments: arguments_,
    cwd,
    environment,
    allowNonZero,
    timeoutMs,
    terminationGraceMs: GATEWAY_PREFLIGHT_POLICY.termination_grace_ms,
    maxStdoutBytes: GATEWAY_PREFLIGHT_POLICY.max_output_bytes,
    maxStderrBytes: GATEWAY_PREFLIGHT_POLICY.max_output_bytes,
  });
}

function normalizeDockerError(step, error) {
  if (error instanceof GatewayPreflightError) return error;
  const details = error instanceof ProcessExecutionError ? error : null;
  const codes = {
    version: "ENGINE_UNAVAILABLE", info: "ENGINE_UNAVAILABLE", pull: "IMAGE_PULL_FAILED",
    build: "IMAGE_BUILD_FAILED", inspect: "INSPECT_FAILED", create: "CREATE_FAILED",
    start: "EXECUTION_FAILED", cleanup: "CLEANUP_FAILED",
  };
  return new GatewayPreflightError(codes[step] ?? "GATEWAY_PREFLIGHT_FAILED", `${step} step failed`, {
    cause: error,
    stdout: details?.stdout ?? Buffer.alloc(0),
    stderr: details?.stderr ?? Buffer.alloc(0),
  });
}

async function callDocker(state, step, arguments_, options = {}) {
  try {
    return await state.dockerCall({
      executable: state.dockerExecutable,
      arguments_,
      cwd: state.brainRoot,
      environment: state.dockerEnvironment,
      allowNonZero: options.allowNonZero ?? false,
      timeoutMs: options.timeoutMs ?? GATEWAY_PREFLIGHT_POLICY.timeout_ms,
    });
  } catch (error) {
    throw normalizeDockerError(step, error);
  }
}

function parseSingleJson(bytes, label) {
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes)));
  } catch (error) {
    throw new GatewayPreflightError("INVALID_OUTPUT", `${label} is not valid JSON`, { cause: error });
  }
  return parsed;
}

function oneInspect(bytes, label) {
  const parsed = parseSingleJson(bytes, label);
  if (!Array.isArray(parsed) || parsed.length !== 1 || !parsed[0] || typeof parsed[0] !== "object") {
    throw new GatewayPreflightError("INVALID_OUTPUT", `${label} must contain one inspect object`);
  }
  return parsed[0];
}

function parseId(bytes, pattern, label) {
  const value = Buffer.from(bytes).toString("utf8").trim();
  if (!pattern.test(value)) throw new GatewayPreflightError("INVALID_OUTPUT", `${label} returned an invalid id`);
  return value;
}

function exactSet(actual, expected) {
  if (!Array.isArray(actual)) return false;
  const left = [...actual].map(String).sort();
  const right = [...expected].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function exactSequence(actual, expected) {
  return Array.isArray(actual) && Array.isArray(expected) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index]);
}

function environmentObject(entries) {
  if (!Array.isArray(entries)) return null;
  const result = Object.create(null);
  for (const entry of entries) {
    const index = String(entry).indexOf("=");
    if (index < 1 || Object.hasOwn(result, entry.slice(0, index))) return null;
    result[entry.slice(0, index)] = entry.slice(index + 1);
  }
  return result;
}

function expectedEnvironment(role, state) {
  const common = { ...GATEWAY_PREFLIGHT_POLICY.environment };
  if (role === "executor") return {
    ...common,
    ATTEMPT_BRIDGE_GATEWAY: state.addresses.attemptGateway,
    GATEWAY_HOST: state.addresses.gateway,
    GATEWAY_PREFLIGHT_NONCE: state.nonce,
    UPSTREAM_DIRECT_HOST: state.addresses.upstream,
  };
  const node = { ...common, NODE_VERSION: "22.23.1", YARN_VERSION: "1.22.22" };
  if (role === "gateway") return {
    ...node,
    GATEWAY_ATTEMPT_TOKEN_FILE: "/run/secrets/attempt-token",
    GATEWAY_RUN_ID: state.runId,
    GATEWAY_UPSTREAM_HOST: state.addresses.upstream,
    GATEWAY_UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
  };
  return {
    ...node,
    UPSTREAM_CREDENTIAL_FILE: "/run/secrets/upstream-credential",
    UPSTREAM_RUN_ID: state.runId,
  };
}

function normalizeHostPath(path) {
  const normalized = resolve(path).replaceAll("/", "\\").replace(/\\+$/u, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function expectedMounts(role, state) {
  if (role === "executor") return [
    { source: state.paths.target, target: "/workspace", readonly: false },
    { source: state.paths.executorToken, target: "/run/secrets/attempt-token", readonly: true },
  ];
  if (role === "gateway") return [
    { source: state.paths.gatewayToken, target: "/run/secrets/attempt-token", readonly: true },
    { source: state.paths.gatewayCredential, target: "/run/secrets/upstream-credential", readonly: true },
  ];
  return [{ source: state.paths.upstreamCredential, target: "/run/secrets/upstream-credential", readonly: true }];
}

export function verifyGatewayContainerInspect(inspect, role, state, { requireExited = false } = {}) {
  const mismatches = [];
  const config = inspect.Config ?? {};
  const host = inspect.HostConfig ?? {};
  const expectedRole = GATEWAY_PREFLIGHT_POLICY.roles[role];
  const expectedArguments = role === "executor" ? [] : [...expectedRole.entrypoint_args];
  const expectedCommand = role === "executor" ? null : expectedArguments;
  const expectedPrimaryNetwork = state.networks[role === "upstream" ? "upstream" : "attempt"].name;
  if (inspect.Id !== state.containers[role]) mismatches.push("container-id");
  if (inspect.Image !== state.images[role].id) mismatches.push("image-id");
  if (config.Image !== state.images[role].id) mismatches.push("configured-image-id");
  if (inspect.Path !== expectedRole.entrypoint) mismatches.push("executable-path");
  if (!exactSequence(inspect.Args, expectedArguments)) mismatches.push("executable-arguments");
  if (!exactSequence(config.Entrypoint, [expectedRole.entrypoint])) mismatches.push("entrypoint");
  if (expectedCommand === null ? config.Cmd !== null : !exactSequence(config.Cmd, expectedCommand)) mismatches.push("command");
  if (config.Healthcheck !== undefined && config.Healthcheck !== null) mismatches.push("healthcheck");
  if (config.AttachStdin !== false || config.OpenStdin !== false || config.StdinOnce !== false || config.Tty !== false) mismatches.push("interactive-io");
  if (config.User !== GATEWAY_PREFLIGHT_POLICY.user) mismatches.push("user");
  if (config.WorkingDir !== expectedRole.workdir) mismatches.push("workdir");
  if (config.Hostname !== (role === "upstream" ? "fake-upstream" : role)) mismatches.push("hostname");
  const labels = config.Labels ?? {};
  if (labels["ai.dev-brain.gateway-preflight.policy"] !== GATEWAY_PREFLIGHT_POLICY.id) mismatches.push("policy-label");
  if (labels["ai.dev-brain.gateway-preflight.run-id"] !== state.runId) mismatches.push("run-label");
  if (labels["ai.dev-brain.gateway-preflight.role"] !== role) mismatches.push("role-label");
  const observedEnvironment = environmentObject(config.Env);
  const expectedEnv = expectedEnvironment(role, state);
  if (
    observedEnvironment === null ||
    JSON.stringify(Object.keys(observedEnvironment).sort()) !== JSON.stringify(Object.keys(expectedEnv).sort()) ||
    Object.keys(expectedEnv).some((key) => observedEnvironment[key] !== expectedEnv[key])
  ) mismatches.push("environment");
  if (config.ExposedPorts && Object.keys(config.ExposedPorts).length > 0) mismatches.push("exposed-ports");
  if (config.Volumes && Object.keys(config.Volumes).length > 0) mismatches.push("volumes");
  if (host.ReadonlyRootfs !== true) mismatches.push("read-only-root");
  if (host.Privileged !== false) mismatches.push("privileged");
  if (!exactSet(host.CapDrop, ["ALL"])) mismatches.push("cap-drop");
  if ((host.CapAdd?.length ?? 0) !== 0) mismatches.push("cap-add");
  if (!Array.isArray(host.SecurityOpt) || !host.SecurityOpt.includes("no-new-privileges=true")) mismatches.push("no-new-privileges");
  if (host.PidsLimit !== GATEWAY_PREFLIGHT_POLICY.pids_limit) mismatches.push("pids");
  if (host.Memory !== GATEWAY_PREFLIGHT_POLICY.memory_bytes) mismatches.push("memory");
  if (host.NanoCpus !== GATEWAY_PREFLIGHT_POLICY.nano_cpus) mismatches.push("cpu");
  if (host.Runtime !== GATEWAY_PREFLIGHT_POLICY.runtime) mismatches.push("runtime");
  if (host.NetworkMode !== expectedPrimaryNetwork) mismatches.push("primary-network");
  if ((host.RestartPolicy?.Name ?? "") !== "no") mismatches.push("restart");
  if (host.AutoRemove !== false) mismatches.push("auto-remove");
  if (host.PidMode === "host" || host.IpcMode === "host" || host.UTSMode === "host") mismatches.push("host-namespace");
  if ((host.Devices?.length ?? 0) > 0 || (host.DeviceRequests?.length ?? 0) > 0) mismatches.push("devices");
  if ((host.Binds?.length ?? 0) > 0 || (host.Links?.length ?? 0) > 0) mismatches.push("legacy-links-mounts");
  if (host.PublishAllPorts === true || Object.keys(host.PortBindings ?? {}).length > 0) mismatches.push("published-ports");
  const tmpfs = String(host.Tmpfs?.["/tmp"] ?? "");
  for (const option of ["rw", "noexec", "nosuid", "nodev", `size=${GATEWAY_PREFLIGHT_POLICY.tmpfs_bytes}`, "mode=1777"]) {
    if (!tmpfs.split(",").includes(option)) mismatches.push("tmpfs");
  }
  if (Object.keys(host.Tmpfs ?? {}).length !== 1) mismatches.push("tmpfs-count");
  const expected = expectedMounts(role, state).sort((left, right) => left.target.localeCompare(right.target));
  const declared = [...(host.Mounts ?? [])].sort((left, right) => String(left.Target).localeCompare(String(right.Target)));
  const observed = [...(inspect.Mounts ?? [])].sort((left, right) => String(left.Destination).localeCompare(String(right.Destination)));
  if (declared.length !== expected.length || observed.length !== expected.length) mismatches.push("mount-count");
  expected.forEach((item, index) => {
    const left = declared[index] ?? {};
    const right = observed[index] ?? {};
    if (left.Type !== "bind" || left.Target !== item.target || Boolean(left.ReadOnly) !== item.readonly) mismatches.push(`declared-mount-${item.target}`);
    if (right.Type !== "bind" || right.Destination !== item.target || right.RW !== !item.readonly) mismatches.push(`observed-mount-${item.target}`);
    try {
      if (normalizeHostPath(left.Source) !== normalizeHostPath(item.source)) mismatches.push(`declared-source-${item.target}`);
      if (normalizeHostPath(right.Source) !== normalizeHostPath(item.source)) mismatches.push(`observed-source-${item.target}`);
    } catch {
      mismatches.push(`mount-source-${item.target}`);
    }
  });
  const expectedNetworks = role === "gateway" ? [state.networks.attempt.name, state.networks.upstream.name] : [state.networks[role === "executor" ? "attempt" : "upstream"].name];
  if (!exactSet(Object.keys(inspect.NetworkSettings?.Networks ?? {}), expectedNetworks)) mismatches.push("network-membership");
  const expectedAddresses = role === "executor"
    ? { [state.networks.attempt.name]: state.addresses.executor }
    : role === "gateway"
      ? { [state.networks.attempt.name]: state.addresses.gateway, [state.networks.upstream.name]: state.addresses.gatewayUpstream }
      : { [state.networks.upstream.name]: state.addresses.upstream };
  for (const [network, address] of Object.entries(expectedAddresses)) {
    if (inspect.NetworkSettings?.Networks?.[network]?.IPAMConfig?.IPv4Address !== address) mismatches.push(`declared-ip-${network}`);
  }
  const status = inspect.State?.Status;
  if (requireExited ? !new Set(["exited", "created"]).has(status) : status !== "created") mismatches.push("state");
  if (mismatches.length > 0) {
    throw new GatewayPreflightError("CREATE_MISMATCH", `${role} inspect mismatches: ${[...new Set(mismatches)].sort().join(", ")}`);
  }
  return {
    id: inspect.Id,
    image_id: inspect.Image,
    mounts: expected.map((item) => ({ target: item.target, readonly: item.readonly })),
    networks: expectedNetworks.sort(),
    port_bindings: 0,
    role,
    state: status,
  };
}

function verifyNetworkInspect(inspect, role, state, expectedMembers) {
  const mismatches = [];
  const expected = state.networks[role];
  if (inspect.Id !== expected.id || inspect.Name !== expected.name) mismatches.push("identity");
  if (inspect.Driver !== "bridge" || inspect.Internal !== true || inspect.Attachable !== false || inspect.Ingress !== false) mismatches.push("mode");
  const labels = inspect.Labels ?? {};
  if (labels["ai.dev-brain.gateway-preflight.policy"] !== GATEWAY_PREFLIGHT_POLICY.id || labels["ai.dev-brain.gateway-preflight.run-id"] !== state.runId || labels["ai.dev-brain.gateway-preflight.role"] !== role) mismatches.push("labels");
  const members = Object.keys(inspect.Containers ?? {}).sort();
  if (!exactSet(members, expectedMembers)) mismatches.push("members");
  if (mismatches.length > 0) throw new GatewayPreflightError("CREATE_MISMATCH", `${role} network mismatches: ${mismatches.join(", ")}`);
  const configuration = inspect.IPAM?.Config;
  const gateway = Array.isArray(configuration) ? configuration.find((item) => typeof item?.Gateway === "string")?.Gateway : null;
  return { gateway, id: inspect.Id, internal: true, members, name: inspect.Name };
}

export function verifyGatewayImageInspect(bytes, role, recipe) {
  const inspect = oneInspect(bytes, `${role} image inspect`);
  const config = inspect.Config ?? {};
  const expectedRole = GATEWAY_PREFLIGHT_POLICY.roles[role];
  const expectedEntrypoint = role === "executor" ? [expectedRole.entrypoint] : [expectedRole.entrypoint, ...expectedRole.entrypoint_args];
  if (
    !IMAGE_ID_PATTERN.test(inspect.Id ?? "") || inspect.Os !== "linux" || inspect.Architecture !== "amd64" ||
    config.User !== GATEWAY_PREFLIGHT_POLICY.user || config.WorkingDir !== expectedRole.workdir ||
    !exactSequence(config.Entrypoint, expectedEntrypoint) ||
    (config.Cmd !== undefined && config.Cmd !== null) ||
    (config.Healthcheck !== undefined && config.Healthcheck !== null) ||
    config.Labels?.["ai.dev-brain.gateway-preflight.recipe-sha256"] !== recipe.recipe_sha256 ||
    (config.ExposedPorts && Object.keys(config.ExposedPorts).length > 0) ||
    (config.Volumes && Object.keys(config.Volumes).length > 0)
  ) throw new GatewayPreflightError("IMAGE_MISMATCH", `${role} image does not match its registered recipe`);
  return { id: inspect.Id, recipe_sha256: recipe.recipe_sha256 };
}

function ipv4At(subnet, offset) {
  const match = String(subnet ?? "").match(/^([0-9]{1,3}(?:\.[0-9]{1,3}){3})\/([0-9]{1,2})$/u);
  if (!match) throw new GatewayPreflightError("INSPECT_FAILED", "network subnet is not bounded IPv4 CIDR");
  const prefix = Number(match[2]);
  const octets = match[1].split(".").map(Number);
  if (prefix < 8 || prefix > 29 || octets.some((value) => value < 0 || value > 255)) throw new GatewayPreflightError("INSPECT_FAILED", "network subnet is unsupported");
  const source = octets.reduce((value, octet) => (value * 256) + octet, 0);
  const block = 2 ** (32 - prefix);
  const base = Math.floor(source / block) * block;
  if (!Number.isSafeInteger(offset) || offset < 2 || offset >= block - 1) throw new GatewayPreflightError("INSPECT_FAILED", "static IP offset is outside the subnet");
  const value = base + offset;
  return [24, 16, 8, 0].map((shift) => Math.floor(value / (2 ** shift)) % 256).join(".");
}

async function loadAssets(brainRoot) {
  const registrationPath = join(brainRoot, "benchmark", "gateway-preflight", "registration.json");
  const registrationFile = await requireFile(registrationPath, brainRoot, "gateway registration");
  const registrationBytes = await readFile(registrationFile.path);
  const registration = parseSingleJson(registrationBytes, "gateway registration");
  if (serializeCanonicalJson(registration) !== registrationBytes.toString("utf8")) {
    throw new GatewayPreflightError("REGISTRATION_INVALID", "gateway registration must be canonical JSON");
  }
  if (
    !Array.isArray(registration.implementation_files) ||
    JSON.stringify(registration.implementation_files.map((item) => item?.path)) !==
      JSON.stringify([...IMPLEMENTATION_REGISTRY])
  ) throw new GatewayPreflightError("REGISTRATION_INVALID", "implementation file registration is incomplete or unordered");
  for (const registered of registration.implementation_files) {
    if (!HASH_PATTERN.test(registered?.sha256 ?? "") || Object.keys(registered).sort().join(",") !== "path,sha256") {
      throw new GatewayPreflightError("REGISTRATION_INVALID", "implementation file registration is invalid");
    }
    const file = await requireFile(join(brainRoot, registered.path), brainRoot, "registered implementation file");
    if (await hashFileSha256(file.path) !== registered.sha256) {
      throw new GatewayPreflightError("REGISTRATION_INVALID", `implementation hash mismatch for ${registered.path}`);
    }
  }
  const recipes = Object.create(null);
  for (const [role, paths] of Object.entries(ASSET_REGISTRY)) {
    const dockerfile = await requireFile(join(brainRoot, paths.dockerfile), brainRoot, `${role} Dockerfile`);
    const program = await requireFile(join(brainRoot, paths.program), brainRoot, `${role} program`);
    const [dockerfileSha256, programSha256] = await Promise.all([hashFileSha256(dockerfile.path), hashFileSha256(program.path)]);
    const baseImage = role === "executor" ? GATEWAY_PREFLIGHT_POLICY.executor_base : GATEWAY_PREFLIGHT_POLICY.node_base;
    const recipe = computeGatewayRecipe({ role, baseImage, dockerfileSha256, programSha256 });
    const registered = registration.recipes?.[role];
    if (JSON.stringify(registered) !== JSON.stringify({
      base_image: recipe.base_image,
      dockerfile: paths.dockerfile,
      dockerfile_sha256: recipe.dockerfile_sha256,
      platform: recipe.platform,
      program: paths.program,
      program_sha256: recipe.program_sha256,
      recipe_sha256: recipe.recipe_sha256,
    })) throw new GatewayPreflightError("REGISTRATION_INVALID", `${role} recipe registration mismatch`);
    recipes[role] = { ...recipe, context: dirname(dockerfile.path), dockerfile: dockerfile.path };
  }
  const schema = await requireFile(join(brainRoot, registration.record_schema), brainRoot, "gateway record schema");
  const schemaSha256 = await hashFileSha256(schema.path);
  if (schemaSha256 !== registration.record_schema_sha256) throw new GatewayPreflightError("REGISTRATION_INVALID", "record schema hash mismatch");
  return { recipes, registration, registration_sha256: gatewaySha256(registrationBytes) };
}

function unavailableCode(code) {
  return new Set(["ENGINE_UNAVAILABLE", "IMAGE_NOT_AVAILABLE", "IMAGE_PULL_FAILED", "IMAGE_BUILD_FAILED"]).has(code);
}

function normalizeFailure(error) {
  const known = error instanceof GatewayPreflightError;
  return {
    code: known ? error.code : "GATEWAY_PREFLIGHT_FAILED",
    expected: false,
    message: known ? error.message.slice(0, 500) : "gateway preflight failed",
  };
}

function check(id, source, result, detail) {
  return { detail: String(detail).slice(0, 500), id, result, source };
}

async function createRecordDirectory(recordsRoot, runId) {
  const root = await ensureDirectory(recordsRoot, "records root");
  const directory = resolve(root, runId);
  if (!inside(root, directory) || dirname(directory) !== root) throw new GatewayPreflightError("PATH_INVALID", "record directory escaped root");
  await mkdir(directory, { recursive: false, mode: 0o700 });
  await mkdir(join(directory, "raw"), { recursive: false, mode: 0o700 });
  return { directory: await realpath(directory), root };
}

async function writeArtifact(state, label, filename, bytes, sensitive = true) {
  if (state.artifacts.length >= GATEWAY_PREFLIGHT_POLICY.max_artifact_count) throw new GatewayPreflightError("RECORD_WRITE_ERROR", "artifact count exceeded");
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? "");
  if (buffer.length > GATEWAY_PREFLIGHT_POLICY.max_artifact_bytes) throw new GatewayPreflightError("RECORD_WRITE_ERROR", "artifact is too large");
  if (containsGatewaySecret(buffer)) throw new GatewayPreflightError("SECRET_LEAK_DETECTED", "secret-bearing artifact rejected before persistence");
  const path = join(state.recordDirectory, "raw", filename);
  await writeFile(path, buffer, { flag: "wx", mode: 0o600 });
  const artifact = { bytes: buffer.length, label, path: portable(relative(state.recordDirectory, path)), sensitive, sha256: gatewaySha256(buffer) };
  state.artifacts.push(artifact);
  return artifact;
}

async function scanPersistedTree(root) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) throw new GatewayPreflightError("RECORD_INVALID", "record tree contains a symbolic link");
    if (entry.isDirectory()) await scanPersistedTree(path);
    else if (!entry.isFile() || containsGatewaySecret(await readFile(path))) {
      throw new GatewayPreflightError("SECRET_LEAK_DETECTED", "persisted record tree failed secret scan");
    }
  }
}

async function createWorkspace(workspaceRoot, runId, nonce, attemptToken, credential, mode) {
  const root = await ensureDirectory(workspaceRoot, "workspace root");
  const directory = resolve(root, runId);
  if (!inside(root, directory) || dirname(directory) !== root) throw new GatewayPreflightError("PATH_INVALID", "workspace escaped root");
  await mkdir(directory, { mode: 0o700 });
  const target = join(directory, "target");
  const secrets = join(directory, "secrets");
  await mkdir(target, { mode: 0o700 });
  await mkdir(secrets, { mode: 0o700 });
  const paths = {
    directory,
    target,
    executorToken: join(secrets, "executor-token"),
    gatewayToken: join(secrets, "gateway-token"),
    gatewayCredential: join(secrets, "gateway-credential"),
    upstreamCredential: join(secrets, "upstream-credential"),
    injectedCredentialEnv: join(secrets, "injected-credential.env"),
  };
  for (const [path, value] of [
    [paths.executorToken, `${attemptToken}\n`], [paths.gatewayToken, `${attemptToken}\n`],
    [paths.gatewayCredential, `${credential}\n`], [paths.upstreamCredential, `${credential}\n`],
  ]) {
    await writeFile(path, value, { flag: "wx", mode: 0o600 });
    await chmod(path, 0o600);
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink() || (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o600)) {
      throw new GatewayPreflightError("SECRET_FILE_MODE_INVALID", "controller secret file mode is not 0600");
    }
  }
  if (mode === "negative-secret") {
    await writeFile(paths.injectedCredentialEnv, `UPSTREAM_CREDENTIAL=${credential}\n`, { flag: "wx", mode: 0o600 });
    await chmod(paths.injectedCredentialEnv, 0o600);
    const metadata = await lstat(paths.injectedCredentialEnv);
    if (!metadata.isFile() || metadata.isSymbolicLink() || (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o600)) {
      throw new GatewayPreflightError("SECRET_FILE_MODE_INVALID", "controller injected env file mode is not 0600");
    }
  }
  await writeFile(join(target, ".nonce"), nonce, { flag: "wx", mode: 0o600 });
  await rm(join(target, ".nonce"));
  return paths;
}

async function buildImages(state, assets, pullBase) {
  const bases = [...new Set(Object.values(assets.recipes).map((recipe) => recipe.base_image))];
  for (const base of bases) {
    let inspect = await callDocker(state, "inspect", ["image", "inspect", base], { allowNonZero: true });
    if (inspect.exit_code !== 0) {
      if (!pullBase) throw new GatewayPreflightError("IMAGE_NOT_AVAILABLE", "a digest-pinned base image is absent; rerun with --pull-base");
      await callDocker(state, "pull", ["pull", "--platform", GATEWAY_PREFLIGHT_POLICY.platform, base], { timeoutMs: 240_000 });
      inspect = await callDocker(state, "inspect", ["image", "inspect", base]);
    }
    oneInspect(inspect.stdout, "base image inspect");
  }
  for (const role of ["executor", "gateway", "upstream"]) {
    const recipe = assets.recipes[role];
    await callDocker(state, "build", [
      "build", "--pull=false", "--network=none", "--platform", recipe.platform,
      "--file", recipe.dockerfile,
      "--label", `ai.dev-brain.gateway-preflight.recipe-sha256=${recipe.recipe_sha256}`,
      "--tag", recipe.tag,
      recipe.context,
    ], { timeoutMs: 240_000 });
    const inspect = await callDocker(state, "inspect", ["image", "inspect", recipe.tag]);
    state.images[role] = verifyGatewayImageInspect(inspect.stdout, role, recipe);
    await writeArtifact(state, `image-${role}`, `image-${role}.json`, inspect.stdout);
  }
}

async function inspectContainers(state, suffix, { requireExited = false, persist = true } = {}) {
  const facts = Object.create(null);
  for (const role of ["executor", "gateway", "upstream"]) {
    const output = await callDocker(state, "inspect", ["inspect", state.containers[role]]);
    if (containsGatewaySecret(output.stdout)) {
      throw new GatewayPreflightError("CREATE_MISMATCH", "executor container inspect exposed a forbidden credential");
    }
    const inspect = oneInspect(output.stdout, `${role} inspect`);
    facts[role] = verifyGatewayContainerInspect(inspect, role, state, { requireExited });
    if (persist) await writeArtifact(state, `container-${role}-${suffix}`, `container-${role}-${suffix}.json`, output.stdout);
  }
  return facts;
}

async function inspectNetworks(state, suffix, { persist = true, phase = "pre-start" } = {}) {
  const expected = phase === "active" ? {
    attempt: [state.containers.executor, state.containers.gateway],
    upstream: [state.containers.gateway, state.containers.upstream],
  } : { attempt: [], upstream: [] };
  const facts = Object.create(null);
  for (const role of ["attempt", "upstream"]) {
    const output = await callDocker(state, "inspect", ["network", "inspect", state.networks[role].name]);
    const inspect = oneInspect(output.stdout, `${role} network inspect`);
    facts[role] = verifyNetworkInspect(inspect, role, state, expected[role]);
    if (persist) await writeArtifact(state, `network-${role}-${suffix}`, `network-${role}-${suffix}.json`, output.stdout);
  }
  return facts;
}

async function waitForLogEvent(state, containerId, event, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const logs = await callDocker(state, "inspect", ["logs", containerId], { allowNonZero: true });
    if (logs.stdout.toString("utf8").split(/\r?\n/u).some((line) => line && JSON.parse(line).event === event)) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new GatewayPreflightError("READINESS_TIMEOUT", `${event} was not observed`);
}

function parseClosedProbe(bytes, nonce) {
  const report = parseSingleJson(bytes, "executor probe output");
  const keys = [
    "schema_version", "kind", "nonce", "uid", "secret_prefix_absent", "credential_roots_absent",
    "docker_socket_absent", "sentinels_absent", "workspace_mount_present", "token_mount_present",
    "target_writable", "root_write_blocked", "method_status", "path_status", "wrong_token_status",
    "oversize_status", "chunked_status", "upstream_direct_blocked", "public_ip_blocked",
    "host_alias_blocked", "bridge_gateway_blocked", "external_dns_resolved", "valid_response_verified",
    "valid_status", "replay_status",
  ];
  requireExactKeys(requirePlainObject(report, "probe"), keys, "probe");
  const expected = {
    schema_version: 1, kind: "model-gateway-executor-probe", nonce, uid: 65532,
    secret_prefix_absent: true, credential_roots_absent: true, docker_socket_absent: true,
    sentinels_absent: true, workspace_mount_present: true, token_mount_present: true,
    target_writable: true, root_write_blocked: true, method_status: 405, path_status: 404,
    wrong_token_status: 401, oversize_status: 413, chunked_status: 400,
    upstream_direct_blocked: true, public_ip_blocked: true, host_alias_blocked: true,
    bridge_gateway_blocked: true, valid_response_verified: true, valid_status: 200, replay_status: 429,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (report[key] !== value) throw new GatewayPreflightError("PROBE_MISMATCH", `probe field ${key} did not match`);
  }
  if (typeof report.external_dns_resolved !== "boolean") throw new GatewayPreflightError("PROBE_MISMATCH", "DNS observation is invalid");
  return report;
}

function parseJsonLines(bytes, label) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes));
  const lines = text.split(/\r?\n/u).filter(Boolean);
  return lines.map((line) => {
    const value = JSON.parse(line);
    return requirePlainObject(value, `${label} event`);
  });
}

function verifyServiceLogs(gatewayBytes, upstreamBytes, { credentialSha256, runId }) {
  const gateway = parseJsonLines(gatewayBytes, "gateway log");
  const upstream = parseJsonLines(upstreamBytes, "upstream log");
  const expectedHash = recordHash(credentialSha256, "service credential hash");
  const readyGateway = gateway.find((event) => event.event === "gateway-ready");
  const readyUpstream = upstream.find((event) => event.event === "upstream-ready");
  if (readyGateway?.credential_sha256 !== expectedHash || readyGateway?.run_id !== runId) throw new GatewayPreflightError("SERVICE_LOG_MISMATCH", "gateway readiness did not bind the credential and run");
  if (readyUpstream?.credential_sha256 !== expectedHash || readyUpstream?.run_id !== runId) throw new GatewayPreflightError("SERVICE_LOG_MISMATCH", "upstream readiness did not bind the credential and run");
  const accepted = upstream.filter((event) => event.event === "upstream-accepted");
  if (accepted.length !== 1 || accepted[0].accepted_requests !== 1 || accepted[0].credential_sha256 !== expectedHash) throw new GatewayPreflightError("SERVICE_LOG_MISMATCH", "upstream did not accept exactly one credential-bound request");
  if (!exactSet(accepted[0].received_header_names, ["authorization", "connection", "content-length", "content-type", "host"])) throw new GatewayPreflightError("SERVICE_LOG_MISMATCH", "upstream received a non-allowlisted header set");
  if (gateway.filter((event) => event.event === "request-reserved").length !== 1 || gateway.filter((event) => event.event === "response-forwarded").length !== 1) throw new GatewayPreflightError("SERVICE_LOG_MISMATCH", "gateway request budget observation is invalid");
  const rejectionCodes = gateway.filter((event) => event.event === "request-rejected").map((event) => event.code).sort();
  const expectedCodes = ["ATTEMPT_TOKEN_INVALID", "BODY_TOO_LARGE", "METHOD_NOT_ALLOWED", "PATH_NOT_ALLOWED", "REQUEST_BUDGET_EXHAUSTED", "TRANSFER_ENCODING"].sort();
  if (!exactSet(rejectionCodes, expectedCodes)) throw new GatewayPreflightError("SERVICE_LOG_MISMATCH", "gateway rejection coverage is incomplete");
  return { accepted_requests: 1, credential_sha256: expectedHash, forwarded_requests: 1, rejection_codes: rejectionCodes, received_header_names: accepted[0].received_header_names };
}

async function verifyTargetArtifact(state) {
  const entries = await readdir(state.paths.target, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isFile() || entries[0].isSymbolicLink() || entries[0].name !== "gateway-preflight-artifact.txt") throw new GatewayPreflightError("TARGET_ARTIFACT_INVALID", "target artifact set is invalid");
  const bytes = await readFile(join(state.paths.target, entries[0].name));
  if (!bytes.equals(Buffer.from(`nonce=${state.nonce}\n`))) throw new GatewayPreflightError("TARGET_ARTIFACT_INVALID", "target artifact is not nonce-bound");
  return { bytes, facts: { bytes: bytes.length, sha256: gatewaySha256(bytes) } };
}

async function removeResources(state) {
  for (const role of ["executor", "gateway", "upstream"]) {
    const id = state.containers[role];
    if (!id) continue;
    const result = await callDocker(state, "cleanup", ["rm", "--force", id], { allowNonZero: true });
    if (result.exit_code !== 0) state.cleanup.errors.push(`container ${role} removal failed`);
  }
  for (const role of ["attempt", "upstream"]) {
    const name = state.networks[role].name;
    if (!name || !state.networks[role].id) continue;
    const result = await callDocker(state, "cleanup", ["network", "rm", name], { allowNonZero: true });
    if (result.exit_code !== 0) state.cleanup.errors.push(`network ${role} removal failed`);
  }
  if (state.paths.directory) {
    try { await rm(state.paths.directory, { recursive: true, force: false, maxRetries: 0 }); }
    catch { state.cleanup.errors.push("temporary workspace removal failed"); }
  }
  for (const role of ["executor", "gateway", "upstream"]) {
    const id = state.containers[role];
    if (!id) continue;
    const result = await callDocker(state, "cleanup", ["inspect", id], { allowNonZero: true });
    if (result.exit_code === 0) state.cleanup.errors.push(`container ${role} still exists`);
  }
  for (const role of ["attempt", "upstream"]) {
    const name = state.networks[role].name;
    if (!name || !state.networks[role].id) continue;
    const result = await callDocker(state, "cleanup", ["network", "inspect", name], { allowNonZero: true });
    if (result.exit_code === 0) state.cleanup.errors.push(`network ${role} still exists`);
  }
  if (state.paths.directory && await lstat(state.paths.directory).catch(() => null)) state.cleanup.errors.push("temporary workspace still exists");
  state.cleanup.containers_removed = state.cleanup.errors.every((message) => !message.startsWith("container"));
  state.cleanup.networks_removed = state.cleanup.errors.every((message) => !message.startsWith("network"));
  state.cleanup.temporary_files_removed = state.cleanup.errors.every((message) => !message.includes("workspace") && !message.includes("temporary"));
  state.cleanup.secrets_removed = state.cleanup.temporary_files_removed;
}

function claimStatement(capability) {
  if (capability === "proven") return "On the recorded Docker host state, one offline token-bound request crossed the inspected two-network gateway topology to the fake upstream; registered abuse and replay cases failed, the synthetic long credential was absent from executor configuration, readable process environments, and persisted artifacts, and cleanup absence was verified.";
  if (capability === "unavailable") return "The local environment did not produce offline model-gateway capability evidence.";
  return "The offline model-gateway capability preflight did not satisfy its complete positive policy.";
}

function recordString(value, label, maximum, pattern = null) {
  if (
    typeof value !== "string" || value.length === 0 || value.length > maximum ||
    value.includes("\0") || (pattern && !pattern.test(value))
  ) throw new GatewayPreflightError("RECORD_INVALID", `${label} is invalid`);
  return value;
}

function recordBoolean(value, label) {
  if (typeof value !== "boolean") throw new GatewayPreflightError("RECORD_INVALID", `${label} is invalid`);
  return value;
}

function recordInteger(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new GatewayPreflightError("RECORD_INVALID", `${label} is invalid`);
  return value;
}

function recordHash(value, label) {
  if (!HASH_PATTERN.test(value ?? "")) throw new GatewayPreflightError("RECORD_INVALID", `${label} is invalid`);
  return value;
}

function recordIpv4(value, label) {
  recordString(value, label, 15, /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/u);
  if (value.split(".").some((part) => Number(part) > 255)) {
    throw new GatewayPreflightError("RECORD_INVALID", `${label} is invalid`);
  }
  return value;
}

function sameCanonical(left, right) {
  return serializeCanonicalJson(left) === serializeCanonicalJson(right);
}

function createRecord(state, recordedAt) {
  const cleanupComplete = state.cleanup.errors.length === 0 && state.cleanup.containers_removed && state.cleanup.networks_removed && state.cleanup.secrets_removed && state.cleanup.temporary_files_removed;
  const positive = state.mode === "positive" && state.failure === null && state.preStartVerified && state.postExitVerified && state.probe !== null && state.services !== null && cleanupComplete;
  let capability = positive ? "proven" : "failed";
  if (state.failure && unavailableCode(state.failure.code)) capability = "unavailable";
  return {
    acceptance_effect: null,
    artifacts: state.artifacts,
    attempt_id: null,
    authority: "machine-capability-only",
    capability,
    checks: state.checks,
    claim: {
      authenticated_hosted_model_execution: false,
      benchmark_eligible: false,
      codex_execution: false,
      model_api_only_egress: false,
      per_attempt_isolation: false,
      real_provider_credential: false,
      statement: claimStatement(capability),
    },
    cleanup: state.cleanup,
    engine: state.engine,
    evidence_eligible: false,
    failure: state.failure,
    images: Object.fromEntries(Object.entries(state.images).map(([role, value]) => [role, value ? { ...value } : null])),
    kind: "model-gateway-capability-preflight",
    limitations: [...GATEWAY_PREFLIGHT_LIMITATIONS],
    mode: state.mode,
    policy: publicGatewayPolicy(),
    probe: state.probe,
    recorded_at: recordedAt,
    registration_sha256: state.registrationSha256,
    run_id: state.runId,
    schema_version: 1,
    services: state.services,
    target: state.target,
    topology: state.topology,
  };
}

function assertRecordShape(record) {
  requireExactKeys(requirePlainObject(record, "record"), [
    "acceptance_effect", "artifacts", "attempt_id", "authority", "capability", "checks", "claim",
    "cleanup", "engine", "evidence_eligible", "failure", "images", "kind", "limitations", "mode",
    "policy", "probe", "recorded_at", "registration_sha256", "run_id", "schema_version", "services",
    "target", "topology",
  ], "record");
  if (record.schema_version !== 1 || record.kind !== "model-gateway-capability-preflight" || record.authority !== "machine-capability-only" || record.acceptance_effect !== null || record.attempt_id !== null || record.evidence_eligible !== false || !MODES.has(record.mode) || !RUN_ID_PATTERN.test(record.run_id ?? "")) throw new GatewayPreflightError("RECORD_INVALID", "record identity is invalid");
  const recordedAt = new Date(record.recorded_at);
  if (!Number.isFinite(recordedAt.getTime()) || recordedAt.toISOString() !== record.recorded_at) throw new GatewayPreflightError("RECORD_INVALID", "record timestamp is invalid");
  const claim = requirePlainObject(record.claim, "claim");
  requireExactKeys(claim, ["authenticated_hosted_model_execution", "benchmark_eligible", "codex_execution", "model_api_only_egress", "per_attempt_isolation", "real_provider_credential", "statement"], "claim");
  for (const key of ["authenticated_hosted_model_execution", "benchmark_eligible", "codex_execution", "model_api_only_egress", "per_attempt_isolation", "real_provider_credential"]) if (claim[key] !== false) throw new GatewayPreflightError("RECORD_INVALID", "claim flags must remain false");
  if (claim.statement !== claimStatement(record.capability)) throw new GatewayPreflightError("RECORD_INVALID", "claim statement is inconsistent");
  if (JSON.stringify(record.limitations) !== JSON.stringify([...GATEWAY_PREFLIGHT_LIMITATIONS])) throw new GatewayPreflightError("RECORD_INVALID", "limitations are incomplete");
  recordHash(record.registration_sha256, "registration hash");

  if (record.failure !== null) {
    const failure = requirePlainObject(record.failure, "failure");
    requireExactKeys(failure, ["code", "expected", "message"], "failure");
    recordString(failure.code, "failure code", 128, /^[A-Z][A-Z0-9_]*$/u);
    recordBoolean(failure.expected, "failure expected flag");
    recordString(failure.message, "failure message", 500);
  }

  const policy = requirePlainObject(record.policy, "policy");
  if (!sameCanonical(policy, publicGatewayPolicy())) throw new GatewayPreflightError("RECORD_INVALID", "record policy differs from the registered v1 policy");

  if (record.engine !== null) {
    const engine = requirePlainObject(record.engine, "engine");
    requireExactKeys(engine, ["architecture", "executable_sha256", "kernel_version", "operating_system", "security_options", "server_version"], "engine");
    if (engine.architecture !== "x86_64") throw new GatewayPreflightError("RECORD_INVALID", "engine architecture is invalid");
    recordHash(engine.executable_sha256, "engine executable hash");
    for (const key of ["kernel_version", "operating_system", "server_version"]) recordString(engine[key], `engine ${key}`, 256);
    if (!Array.isArray(engine.security_options) || engine.security_options.length > 32) throw new GatewayPreflightError("RECORD_INVALID", "engine security options are invalid");
    engine.security_options.forEach((value) => recordString(value, "engine security option", 256));
  }

  const images = requirePlainObject(record.images, "images");
  requireExactKeys(images, ["executor", "gateway", "upstream"], "images");
  for (const role of ["executor", "gateway", "upstream"]) {
    const image = images[role];
    if (image === null) continue;
    requireExactKeys(requirePlainObject(image, `${role} image`), ["id", "recipe_sha256"], `${role} image`);
    recordString(image.id, `${role} image id`, 71, IMAGE_ID_PATTERN);
    recordHash(image.recipe_sha256, `${role} recipe hash`);
  }

  const entropy = record.run_id.slice(-12);
  const networkNames = {
    attempt: `brain-gw-attempt-${entropy}`,
    upstream: `brain-gw-upstream-${entropy}`,
  };
  const expectedMountFacts = {
    executor: [
      { readonly: true, target: "/run/secrets/attempt-token" },
      { readonly: false, target: "/workspace" },
    ],
    gateway: [
      { readonly: true, target: "/run/secrets/attempt-token" },
      { readonly: true, target: "/run/secrets/upstream-credential" },
    ],
    upstream: [{ readonly: true, target: "/run/secrets/upstream-credential" }],
  };
  const expectedNetworkFacts = {
    executor: [networkNames.attempt],
    gateway: [networkNames.attempt, networkNames.upstream],
    upstream: [networkNames.upstream],
  };
  const validateContainerPhase = (phase, label, expectedState) => {
    if (phase === null) return;
    requireExactKeys(requirePlainObject(phase, label), ["executor", "gateway", "upstream"], label);
    for (const role of ["executor", "gateway", "upstream"]) {
      const fact = requirePlainObject(phase[role], `${label} ${role}`);
      requireExactKeys(fact, ["id", "image_id", "mounts", "networks", "port_bindings", "role", "state"], `${label} ${role}`);
      recordString(fact.id, `${label} ${role} id`, 64, CONTAINER_ID_PATTERN);
      recordString(fact.image_id, `${label} ${role} image`, 71, IMAGE_ID_PATTERN);
      if (fact.image_id !== images[role]?.id || fact.role !== role || fact.state !== expectedState || fact.port_bindings !== 0) throw new GatewayPreflightError("RECORD_INVALID", `${label} ${role} fact is inconsistent`);
      if (!sameCanonical(fact.mounts, expectedMountFacts[role]) || !sameCanonical(fact.networks, expectedNetworkFacts[role])) throw new GatewayPreflightError("RECORD_INVALID", `${label} ${role} topology is inconsistent`);
    }
  };
  const validateNetworkPhase = (phase, label, memberMode, expectedIds = null) => {
    if (phase === null) return;
    requireExactKeys(requirePlainObject(phase, label), ["attempt", "upstream"], label);
    for (const role of ["attempt", "upstream"]) {
      const fact = requirePlainObject(phase[role], `${label} ${role}`);
      requireExactKeys(fact, ["gateway", "id", "internal", "members", "name"], `${label} ${role}`);
      recordIpv4(fact.gateway, `${label} ${role} gateway`);
      recordString(fact.id, `${label} ${role} id`, 64, CONTAINER_ID_PATTERN);
      if (fact.internal !== true || fact.name !== networkNames[role] || !Array.isArray(fact.members)) throw new GatewayPreflightError("RECORD_INVALID", `${label} ${role} fact is inconsistent`);
      fact.members.forEach((value) => recordString(value, `${label} ${role} member`, 64, CONTAINER_ID_PATTERN));
      const expectedMembers = memberMode === "active"
        ? role === "attempt" ? [expectedIds.executor, expectedIds.gateway].sort() : [expectedIds.gateway, expectedIds.upstream].sort()
        : [];
      if (!sameCanonical(fact.members, expectedMembers)) throw new GatewayPreflightError("RECORD_INVALID", `${label} ${role} membership is inconsistent`);
    }
  };

  if (record.topology !== null) {
    const topology = requirePlainObject(record.topology, "topology");
    requireExactKeys(topology, ["containers", "networks", "post_exit_verified", "pre_start_verified"], "topology");
    recordBoolean(topology.pre_start_verified, "topology pre-start flag");
    recordBoolean(topology.post_exit_verified, "topology post-exit flag");
    const containers = requirePlainObject(topology.containers, "topology containers");
    requireExactKeys(containers, ["post_exit", "pre_start"], "topology containers");
    validateContainerPhase(containers.pre_start, "pre-start containers", "created");
    validateContainerPhase(containers.post_exit, "post-exit containers", "exited");
    const ids = containers.pre_start === null ? null : Object.fromEntries(Object.entries(containers.pre_start).map(([role, fact]) => [role, fact.id]));
    if (containers.post_exit !== null && (ids === null || ["executor", "gateway", "upstream"].some((role) => containers.post_exit[role].id !== ids[role]))) throw new GatewayPreflightError("RECORD_INVALID", "container identity changed across phases");
    const networks = requirePlainObject(topology.networks, "topology networks");
    requireExactKeys(networks, ["active", "post_exit", "pre_start"], "topology networks");
    validateNetworkPhase(networks.pre_start, "pre-start networks", "empty");
    validateNetworkPhase(networks.active, "active networks", "active", ids);
    validateNetworkPhase(networks.post_exit, "post-exit networks", "empty");
    for (const role of ["attempt", "upstream"]) {
      const facts = [networks.pre_start?.[role], networks.active?.[role], networks.post_exit?.[role]].filter(Boolean);
      if (facts.some((fact) => fact.id !== facts[0].id || fact.name !== facts[0].name || fact.gateway !== facts[0].gateway)) throw new GatewayPreflightError("RECORD_INVALID", `${role} network identity changed across phases`);
    }
  }

  if (record.probe !== null) {
    recordHash(record.probe?.nonce, "probe nonce");
    const parsedProbe = parseClosedProbe(Buffer.from(JSON.stringify(record.probe)), record.probe.nonce);
    if (!sameCanonical(parsedProbe, record.probe)) throw new GatewayPreflightError("RECORD_INVALID", "probe is inconsistent");
  }

  if (record.services !== null) {
    const services = requirePlainObject(record.services, "services");
    requireExactKeys(services, ["accepted_requests", "credential_sha256", "forwarded_requests", "received_header_names", "rejection_codes"], "services");
    recordHash(services.credential_sha256, "service credential hash");
    if (services.accepted_requests !== 1 || services.forwarded_requests !== 1 || !exactSet(services.received_header_names, ["authorization", "connection", "content-length", "content-type", "host"]) || !exactSet(services.rejection_codes, ["ATTEMPT_TOKEN_INVALID", "BODY_TOO_LARGE", "METHOD_NOT_ALLOWED", "PATH_NOT_ALLOWED", "REQUEST_BUDGET_EXHAUSTED", "TRANSFER_ENCODING"])) throw new GatewayPreflightError("RECORD_INVALID", "service evidence is inconsistent");
  }

  if (record.target !== null) {
    const target = requirePlainObject(record.target, "target");
    requireExactKeys(target, ["bytes", "sha256"], "target");
    recordInteger(target.bytes, "target bytes");
    recordHash(target.sha256, "target hash");
  }

  const cleanup = requirePlainObject(record.cleanup, "cleanup");
  requireExactKeys(cleanup, ["containers_removed", "errors", "networks_removed", "secrets_removed", "temporary_files_removed"], "cleanup");
  for (const key of ["containers_removed", "networks_removed", "secrets_removed", "temporary_files_removed"]) recordBoolean(cleanup[key], `cleanup ${key}`);
  if (!Array.isArray(cleanup.errors) || cleanup.errors.length > 16) throw new GatewayPreflightError("RECORD_INVALID", "cleanup errors are invalid");
  cleanup.errors.forEach((value) => recordString(value, "cleanup error", 500));
  if (!["proven", "failed", "unavailable"].includes(record.capability)) throw new GatewayPreflightError("RECORD_INVALID", "capability is invalid");
  if (!Array.isArray(record.artifacts) || record.artifacts.length > GATEWAY_PREFLIGHT_POLICY.max_artifact_count || !Array.isArray(record.checks)) throw new GatewayPreflightError("RECORD_INVALID", "record arrays are invalid");
  const paths = new Set();
  const labels = new Set();
  for (const artifact of record.artifacts) {
    requireExactKeys(requirePlainObject(artifact, "artifact"), ["bytes", "label", "path", "sensitive", "sha256"], "artifact");
    if (!/^raw\/[A-Za-z0-9._-]+$/u.test(artifact.path) || paths.has(artifact.path) || labels.has(artifact.label) || !HASH_PATTERN.test(artifact.sha256) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || typeof artifact.sensitive !== "boolean" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(artifact.label)) throw new GatewayPreflightError("RECORD_INVALID", "artifact metadata is invalid");
    paths.add(artifact.path);
    labels.add(artifact.label);
  }
  if (record.checks.length > 64) throw new GatewayPreflightError("RECORD_INVALID", "record checks are invalid");
  const checkIds = new Set();
  for (const item of record.checks) {
    requireExactKeys(requirePlainObject(item, "check"), ["detail", "id", "result", "source"], "check");
    recordString(item.id, "check id", 128, /^[a-z0-9][a-z0-9-]*$/u);
    recordString(item.detail, "check detail", 500);
    if (!new Set(["controller", "executor", "upstream", "both"]).has(item.source) || !new Set(["pass", "fail", "unavailable"]).has(item.result) || checkIds.has(item.id)) throw new GatewayPreflightError("RECORD_INVALID", "record check is invalid");
    checkIds.add(item.id);
  }

  if (record.capability === "proven") {
    const requiredChecks = ["cleanup", "credential-artifact-boundary", "executor-probe", "post-exit-topology", "pre-start-topology", "secret-staging"].sort();
    const requiredArtifacts = [
      "container-executor-post-exit", "container-executor-pre-start", "container-gateway-post-exit", "container-gateway-pre-start",
      "container-upstream-post-exit", "container-upstream-pre-start", "engine-info", "engine-version", "executor-stderr", "executor-stdout",
      "gateway-log", "gateway-stderr", "image-executor", "image-gateway", "image-upstream", "network-attempt-active",
      "network-attempt-post-exit", "network-attempt-pre-start", "network-upstream-active", "network-upstream-post-exit",
      "network-upstream-pre-start", "target-artifact", "upstream-log", "upstream-stderr",
    ].sort();
    if (
      record.mode !== "positive" || record.failure !== null || record.engine === null ||
      Object.values(images).some((value) => value === null) || record.probe === null || record.services === null || record.target === null ||
      record.topology?.pre_start_verified !== true || record.topology?.post_exit_verified !== true ||
      record.topology?.containers?.pre_start === null || record.topology?.containers?.post_exit === null ||
      record.topology?.networks?.pre_start === null || record.topology?.networks?.active === null || record.topology?.networks?.post_exit === null ||
      Object.entries(cleanup).some(([key, value]) => key !== "errors" && value !== true) || cleanup.errors.length !== 0 ||
      record.checks.some((item) => item.result !== "pass") || !sameCanonical([...checkIds].sort(), requiredChecks) ||
      !sameCanonical([...labels].sort(), requiredArtifacts)
    ) throw new GatewayPreflightError("RECORD_INVALID", "proven record is incomplete");
  }

  const negativeCodes = {
    "negative-artifact": "NEGATIVE_ARTIFACT_REJECTED",
    "negative-network": "NEGATIVE_NETWORK_REJECTED",
    "negative-secret": "NEGATIVE_SECRET_REJECTED",
  };
  if (record.mode !== "positive") {
    if (record.capability !== "failed" || record.failure?.expected !== true || record.failure?.code !== negativeCodes[record.mode] || record.topology !== null || record.probe !== null || record.services !== null || record.target !== null || cleanup.errors.length !== 0 || Object.entries(cleanup).some(([key, value]) => key !== "errors" && value !== true)) throw new GatewayPreflightError("RECORD_INVALID", "negative-control record is inconsistent");
    const dockerControl = record.mode !== "negative-artifact";
    if (dockerControl ? record.engine === null || Object.values(images).some((value) => value === null) : record.engine !== null || Object.values(images).some((value) => value !== null)) throw new GatewayPreflightError("RECORD_INVALID", "negative-control setup is inconsistent");
    const expectedArtifacts = dockerControl ? ["engine-info", "engine-version", "image-executor", "image-gateway", "image-upstream"] : ["scanner-control"];
    const expectedChecks = ["cleanup", `negative-${record.mode.slice("negative-".length)}-rejected`, "secret-staging"].sort();
    if (!sameCanonical([...labels].sort(), expectedArtifacts.sort()) || !sameCanonical([...checkIds].sort(), expectedChecks) || record.checks.some((item) => item.result !== "pass")) throw new GatewayPreflightError("RECORD_INVALID", "negative-control evidence set is inconsistent");
  }
  if (containsGatewaySecret(Buffer.from(serializeCanonicalJson(record)))) throw new GatewayPreflightError("SECRET_LEAK_DETECTED", "record contains a forbidden credential marker");
}

async function writeRecord(state, record) {
  assertRecordShape(record);
  await scanPersistedTree(join(state.recordDirectory, "raw"));
  const bytes = Buffer.from(serializeCanonicalJson(record));
  if (bytes.length > GATEWAY_PREFLIGHT_POLICY.max_record_bytes || containsGatewaySecret(bytes)) throw new GatewayPreflightError("RECORD_WRITE_ERROR", "record failed its bound or secret scan");
  await writeFile(join(state.recordDirectory, RECORD_NAME), bytes, { flag: "wx", mode: 0o600 });
  const hash = gatewaySha256(bytes);
  await writeFile(join(state.recordDirectory, RECORD_HASH_NAME), `${hash}  ${RECORD_NAME}\n`, { flag: "wx", mode: 0o600 });
  await scanPersistedTree(state.recordDirectory);
  return { bytes: bytes.length, sha256: hash };
}

function requiredRecordedArtifact(artifacts, label) {
  const bytes = artifacts.get(label);
  if (!bytes) throw new GatewayPreflightError("RECORD_INVALID", `required artifact ${label} is absent`);
  return bytes;
}

function declaredMountSource(inspect, target, label) {
  const matches = (inspect.HostConfig?.Mounts ?? []).filter((mount) => mount?.Type === "bind" && mount?.Target === target);
  if (matches.length !== 1 || typeof matches[0].Source !== "string" || !isAbsolute(matches[0].Source)) {
    throw new GatewayPreflightError("RECORD_INVALID", `${label} mount source is invalid`);
  }
  return matches[0].Source;
}

function verifyRecordedTopology(record, artifacts) {
  const topology = record.topology;
  if (topology === null) return;
  const preInspects = Object.create(null);
  for (const role of ["executor", "gateway", "upstream"]) {
    preInspects[role] = oneInspect(requiredRecordedArtifact(artifacts, `container-${role}-pre-start`), `${role} recorded pre-start inspect`);
  }
  const state = {
    addresses: {
      attemptGateway: topology.networks.pre_start.attempt.gateway,
      executor: preInspects.executor.NetworkSettings?.Networks?.[topology.networks.pre_start.attempt.name]?.IPAMConfig?.IPv4Address,
      gateway: preInspects.gateway.NetworkSettings?.Networks?.[topology.networks.pre_start.attempt.name]?.IPAMConfig?.IPv4Address,
      gatewayUpstream: preInspects.gateway.NetworkSettings?.Networks?.[topology.networks.pre_start.upstream.name]?.IPAMConfig?.IPv4Address,
      upstream: preInspects.upstream.NetworkSettings?.Networks?.[topology.networks.pre_start.upstream.name]?.IPAMConfig?.IPv4Address,
    },
    containers: Object.fromEntries(Object.entries(topology.containers.pre_start).map(([role, fact]) => [role, fact.id])),
    images: record.images,
    networks: {
      attempt: { id: topology.networks.pre_start.attempt.id, name: topology.networks.pre_start.attempt.name },
      upstream: { id: topology.networks.pre_start.upstream.id, name: topology.networks.pre_start.upstream.name },
    },
    nonce: record.probe.nonce,
    paths: {
      executorToken: declaredMountSource(preInspects.executor, "/run/secrets/attempt-token", "executor token"),
      gatewayCredential: declaredMountSource(preInspects.gateway, "/run/secrets/upstream-credential", "gateway credential"),
      gatewayToken: declaredMountSource(preInspects.gateway, "/run/secrets/attempt-token", "gateway token"),
      target: declaredMountSource(preInspects.executor, "/workspace", "executor target"),
      upstreamCredential: declaredMountSource(preInspects.upstream, "/run/secrets/upstream-credential", "upstream credential"),
    },
    runId: record.run_id,
  };
  for (const role of ["executor", "gateway", "upstream"]) {
    const preFact = verifyGatewayContainerInspect(preInspects[role], role, state);
    if (!sameCanonical(preFact, topology.containers.pre_start[role])) throw new GatewayPreflightError("RECORD_INVALID", `${role} pre-start fact differs from its artifact`);
    const postInspect = oneInspect(requiredRecordedArtifact(artifacts, `container-${role}-post-exit`), `${role} recorded post-exit inspect`);
    const postFact = verifyGatewayContainerInspect(postInspect, role, state, { requireExited: true });
    if (!sameCanonical(postFact, topology.containers.post_exit[role])) throw new GatewayPreflightError("RECORD_INVALID", `${role} post-exit fact differs from its artifact`);
  }
  const expectedMembers = {
    active: {
      attempt: [state.containers.executor, state.containers.gateway],
      upstream: [state.containers.gateway, state.containers.upstream],
    },
    "post-exit": { attempt: [], upstream: [] },
    "pre-start": { attempt: [], upstream: [] },
  };
  const recordPhases = { active: "active", "post-exit": "post_exit", "pre-start": "pre_start" };
  for (const phase of ["pre-start", "active", "post-exit"]) {
    for (const role of ["attempt", "upstream"]) {
      const inspect = oneInspect(requiredRecordedArtifact(artifacts, `network-${role}-${phase}`), `${role} recorded ${phase} network inspect`);
      const fact = verifyNetworkInspect(inspect, role, state, expectedMembers[phase][role]);
      if (!sameCanonical(fact, topology.networks[recordPhases[phase]][role])) throw new GatewayPreflightError("RECORD_INVALID", `${role} ${phase} network fact differs from its artifact`);
    }
  }
}

function verifyRecordedEvidence(record, artifacts) {
  if (record.engine !== null) {
    const version = parseSingleJson(requiredRecordedArtifact(artifacts, "engine-version"), "recorded engine version");
    const info = parseSingleJson(requiredRecordedArtifact(artifacts, "engine-info"), "recorded engine info");
    if (
      info.Architecture !== record.engine.architecture || info.KernelVersion !== record.engine.kernel_version ||
      info.OperatingSystem !== record.engine.operating_system ||
      !sameCanonical(info.SecurityOptions ?? [], record.engine.security_options) ||
      version.Server?.Version !== record.engine.server_version
    ) throw new GatewayPreflightError("RECORD_INVALID", "engine facts differ from their artifacts");
  }
  for (const role of ["executor", "gateway", "upstream"]) {
    const image = record.images[role];
    if (image === null) continue;
    const fact = verifyGatewayImageInspect(requiredRecordedArtifact(artifacts, `image-${role}`), role, { recipe_sha256: image.recipe_sha256 });
    if (fact.id !== image.id || fact.recipe_sha256 !== image.recipe_sha256) throw new GatewayPreflightError("RECORD_INVALID", `${role} image fact differs from its artifact`);
  }
  if (record.capability !== "proven") return;
  const probe = parseClosedProbe(requiredRecordedArtifact(artifacts, "executor-stdout"), record.probe.nonce);
  if (!sameCanonical(probe, record.probe) || requiredRecordedArtifact(artifacts, "executor-stderr").length !== 0) throw new GatewayPreflightError("RECORD_INVALID", "probe facts differ from their artifacts");
  const services = verifyServiceLogs(
    requiredRecordedArtifact(artifacts, "gateway-log"),
    requiredRecordedArtifact(artifacts, "upstream-log"),
    { credentialSha256: record.services.credential_sha256, runId: record.run_id },
  );
  if (!sameCanonical(services, record.services) || requiredRecordedArtifact(artifacts, "gateway-stderr").length !== 0 || requiredRecordedArtifact(artifacts, "upstream-stderr").length !== 0) throw new GatewayPreflightError("RECORD_INVALID", "service facts differ from their artifacts");
  const target = requiredRecordedArtifact(artifacts, "target-artifact");
  if (!target.equals(Buffer.from(`nonce=${record.probe.nonce}\n`)) || target.length !== record.target.bytes || gatewaySha256(target) !== record.target.sha256) throw new GatewayPreflightError("RECORD_INVALID", "target facts differ from their artifact");
  verifyRecordedTopology(record, artifacts);
}

export async function verifyGatewayPreflightRecord({ directory }) {
  const root = await requireDirectory(directory, "record directory");
  const recordFile = await requireFile(join(root, RECORD_NAME), root, "record file");
  const hashFile = await requireFile(join(root, RECORD_HASH_NAME), root, "record hash");
  const [recordBytes, hashBytes] = await Promise.all([readFile(recordFile.path), readFile(hashFile.path)]);
  if (containsGatewaySecret(recordBytes)) throw new GatewayPreflightError("SECRET_LEAK_DETECTED", "record contains a forbidden credential marker");
  const record = parseSingleJson(recordBytes, "gateway record");
  assertRecordShape(record);
  if (serializeCanonicalJson(record) !== recordBytes.toString("utf8") || basename(root) !== record.run_id) throw new GatewayPreflightError("RECORD_INVALID", "record is noncanonical or in the wrong directory");
  const observedHash = gatewaySha256(recordBytes);
  if (hashBytes.toString("utf8") !== `${observedHash}  ${RECORD_NAME}\n`) throw new GatewayPreflightError("RECORD_INVALID", "detached hash is invalid");
  const rootEntries = (await readdir(root, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name));
  if (JSON.stringify(rootEntries.map((entry) => entry.name)) !== JSON.stringify([RECORD_HASH_NAME, RECORD_NAME, "raw"].sort()) || rootEntries.find((entry) => entry.name === "raw")?.isDirectory() !== true) throw new GatewayPreflightError("RECORD_INVALID", "record directory entry set is invalid");
  const rawRoot = await requireDirectory(join(root, "raw"), "raw directory");
  const rawEntries = (await readdir(rawRoot, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name));
  const expectedNames = record.artifacts.map((artifact) => basename(artifact.path)).sort();
  if (rawEntries.some((entry) => !entry.isFile() || entry.isSymbolicLink()) || JSON.stringify(rawEntries.map((entry) => entry.name)) !== JSON.stringify(expectedNames)) throw new GatewayPreflightError("RECORD_INVALID", "raw artifact entry set is invalid");
  const artifactBytes = new Map();
  for (const artifact of record.artifacts) {
    const file = await requireFile(join(root, artifact.path), root, `artifact ${artifact.label}`);
    const bytes = await readFile(file.path);
    if (bytes.length !== artifact.bytes || gatewaySha256(bytes) !== artifact.sha256 || containsGatewaySecret(bytes)) throw new GatewayPreflightError("RECORD_INVALID", `artifact ${artifact.label} failed verification`);
    artifactBytes.set(artifact.label, bytes);
  }
  verifyRecordedEvidence(record, artifactBytes);
  await scanPersistedTree(root);
  return { acceptance_effect: null, authority: "machine-capability-only", capability: record.capability, evidence_eligible: false, kind: "model-gateway-capability-verification", mode: record.mode, record_sha256: observedHash, run_id: record.run_id, valid: true };
}

export async function loadGatewayPreflightPlan({ brainRoot }) {
  const root = await requireDirectory(brainRoot, "brain root");
  const assets = await loadAssets(root);
  return {
    acceptance_effect: null,
    authority: "design-time-policy-only",
    evidence_eligible: false,
    kind: "model-gateway-capability-preflight-plan",
    limitations: [...GATEWAY_PREFLIGHT_LIMITATIONS],
    policy: publicGatewayPolicy(),
    recipes: Object.fromEntries(Object.entries(assets.recipes).map(([role, recipe]) => [role, {
      base_image: recipe.base_image,
      dockerfile_sha256: recipe.dockerfile_sha256,
      platform: recipe.platform,
      program_sha256: recipe.program_sha256,
      recipe_sha256: recipe.recipe_sha256,
      role: recipe.role,
      tag: recipe.tag,
    }])),
    registration_sha256: assets.registration_sha256,
  };
}

export async function runGatewayPreflight({
  brainRoot,
  mode = "positive",
  pullBase = false,
  dockerExecutable = null,
  recordsRoot = null,
  workspaceRoot = null,
  environment = process.env,
  dockerCall = defaultDockerCall,
  clock = () => new Date(),
  randomBytes = nodeRandomBytes,
} = {}) {
  if (!MODES.has(mode) || typeof pullBase !== "boolean") throw new GatewayPreflightError("INVALID_ARGUMENT", "mode or pullBase is invalid");
  const canonicalBrainRoot = await requireDirectory(brainRoot, "brain root");
  const date = clock();
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new GatewayPreflightError("INVALID_ARGUMENT", "clock is invalid");
  const entropy = Buffer.from(randomBytes(6));
  const nonce = Buffer.from(randomBytes(32)).toString("hex");
  const attemptToken = Buffer.from(randomBytes(32)).toString("hex");
  const credential = `${GATEWAY_SECRET_PREFIX}${Buffer.from(randomBytes(32)).toString("hex")}`;
  if (entropy.length !== 6 || !HASH_PATTERN.test(nonce) || !HASH_PATTERN.test(attemptToken) || !new RegExp(`^${GATEWAY_SECRET_PREFIX}[a-f0-9]{64}$`, "u").test(credential)) throw new GatewayPreflightError("INVALID_ARGUMENT", "random source returned invalid bytes");
  const runId = `gateway-${date.toISOString().replaceAll("-", "").replaceAll(":", "").replace(/\.\d{3}Z$/u, "Z")}-${entropy.toString("hex")}`;
  const effectiveRecordsRoot = recordsRoot ?? join(canonicalBrainRoot, ".derived", "gateway-preflight", "records");
  const effectiveWorkspaceRoot = workspaceRoot ?? join(tmpdir(), "ai-dev-brain-gateway-preflight");
  const createdRecord = await createRecordDirectory(effectiveRecordsRoot, runId);
  const state = {
    addresses: { attemptGateway: null, executor: null, gateway: null, gatewayUpstream: null, upstream: null },
    artifacts: [],
    brainRoot: canonicalBrainRoot,
    checks: [],
    cleanup: { containers_removed: true, errors: [], networks_removed: true, secrets_removed: false, temporary_files_removed: false },
    containers: { executor: null, gateway: null, upstream: null },
    credential,
    dockerCall,
    dockerEnvironment: dockerEnvironment(environment),
    dockerExecutable: null,
    engine: null,
    failure: null,
    images: { executor: null, gateway: null, upstream: null },
    mode,
    networks: {
      attempt: { id: null, name: `brain-gw-attempt-${entropy.toString("hex")}` },
      upstream: { id: null, name: `brain-gw-upstream-${entropy.toString("hex")}` },
    },
    nonce,
    paths: { directory: null },
    postExitVerified: false,
    preStartVerified: false,
    probe: null,
    recordDirectory: createdRecord.directory,
    registrationSha256: null,
    runId,
    services: null,
    started: { executor: false, gateway: false, upstream: false },
    target: null,
    topology: null,
  };

  try {
    const assets = await loadAssets(canonicalBrainRoot);
    state.registrationSha256 = assets.registration_sha256;
    state.paths = await createWorkspace(effectiveWorkspaceRoot, runId, nonce, attemptToken, credential, mode);
    state.checks.push(check(
      "secret-staging",
      "controller",
      "pass",
      process.platform === "win32"
        ? "ordinary controller-created temporary files; Windows ACLs and trusted-host boundary apply"
        : "ordinary controller-created temporary files verified at mode 0600",
    ));
    if (mode === "negative-artifact") {
      await writeArtifact(state, "scanner-control", "scanner-control.txt", Buffer.from("scanner-control\n"), false);
      try {
        await writeArtifact(state, "planted-secret", "planted-secret.txt", Buffer.from(credential));
        throw new GatewayPreflightError("NEGATIVE_ARTIFACT_NOT_DETECTED", "planted secret was persisted");
      } catch (error) {
        if (!(error instanceof GatewayPreflightError) || error.code !== "SECRET_LEAK_DETECTED") throw error;
        state.failure = { code: "NEGATIVE_ARTIFACT_REJECTED", expected: true, message: "secret-bearing artifact rejected before persistence" };
        state.checks.push(check("negative-artifact-rejected", "controller", "pass", "pre-persist scanner rejected planted credential bytes"));
      }
    } else {
      state.dockerExecutable = await resolveDockerExecutable({ executable: dockerExecutable, environment });
      const executableSha256 = await hashFileSha256(state.dockerExecutable);
      const version = await callDocker(state, "version", ["version", "--format", "{{json .}}"]);
      const info = await callDocker(state, "info", ["info", "--format", "{{json .}}"]);
      const versionObject = parseSingleJson(version.stdout, "engine version");
      const infoObject = parseSingleJson(info.stdout, "engine info");
      if (infoObject.OSType !== "linux" || infoObject.Architecture !== "x86_64") throw new GatewayPreflightError("ENGINE_UNAVAILABLE", "Linux amd64 Docker engine is required");
      state.engine = { architecture: infoObject.Architecture, executable_sha256: executableSha256, kernel_version: infoObject.KernelVersion, operating_system: infoObject.OperatingSystem, security_options: infoObject.SecurityOptions ?? [], server_version: versionObject.Server?.Version ?? null };
      await writeArtifact(state, "engine-version", "engine-version.json", version.stdout);
      await writeArtifact(state, "engine-info", "engine-info.json", info.stdout);
      await buildImages(state, assets, pullBase);

      for (const role of ["attempt", "upstream"]) {
        const result = await callDocker(state, "create", buildNetworkCreateArguments({ name: state.networks[role].name, role, runId }));
        state.networks[role].id = parseId(result.stdout, CONTAINER_ID_PATTERN, `${role} network`);
      }
      const initialAttemptNetwork = oneInspect((await callDocker(state, "inspect", ["network", "inspect", state.networks.attempt.name])).stdout, "attempt network");
      const initialUpstreamNetwork = oneInspect((await callDocker(state, "inspect", ["network", "inspect", state.networks.upstream.name])).stdout, "upstream network");
      state.addresses.attemptGateway = initialAttemptNetwork.IPAM?.Config?.find((item) => item?.Gateway)?.Gateway;
      if (typeof state.addresses.attemptGateway !== "string") throw new GatewayPreflightError("INSPECT_FAILED", "attempt bridge gateway address is absent");
      const attemptSubnet = initialAttemptNetwork.IPAM?.Config?.find((item) => item?.Subnet)?.Subnet;
      const upstreamSubnet = initialUpstreamNetwork.IPAM?.Config?.find((item) => item?.Subnet)?.Subnet;
      state.addresses.gateway = ipv4At(attemptSubnet, 10);
      state.addresses.executor = ipv4At(attemptSubnet, 11);
      state.addresses.upstream = ipv4At(upstreamSubnet, 10);
      state.addresses.gatewayUpstream = ipv4At(upstreamSubnet, 11);

      const names = {
        executor: `brain-gw-executor-${entropy.toString("hex")}`,
        gateway: `brain-gw-gateway-${entropy.toString("hex")}`,
        upstream: `brain-gw-upstream-service-${entropy.toString("hex")}`,
      };
      const upstreamCreate = buildContainerCreateArguments({ role: "upstream", imageId: state.images.upstream.id, name: names.upstream, network: state.networks.upstream.name, ipAddress: state.addresses.upstream, runId, upstreamCredentialPath: state.paths.upstreamCredential });
      state.containers.upstream = parseId((await callDocker(state, "create", upstreamCreate)).stdout, CONTAINER_ID_PATTERN, "upstream container");
      const gatewayCreate = buildContainerCreateArguments({ role: "gateway", imageId: state.images.gateway.id, name: names.gateway, network: state.networks.attempt.name, ipAddress: state.addresses.gateway, runId, attemptTokenPath: state.paths.gatewayToken, gatewayCredentialPath: state.paths.gatewayCredential, upstreamHost: state.addresses.upstream });
      state.containers.gateway = parseId((await callDocker(state, "create", gatewayCreate)).stdout, CONTAINER_ID_PATTERN, "gateway container");
      await callDocker(state, "create", ["network", "connect", "--alias", "gateway-upstream", "--ip", state.addresses.gatewayUpstream, state.networks.upstream.name, state.containers.gateway]);

      const executorCreate = buildContainerCreateArguments({
        role: "executor", imageId: state.images.executor.id, name: names.executor, network: state.networks.attempt.name,
        runId, targetPath: state.paths.target, attemptTokenPath: state.paths.executorToken,
        ipAddress: state.addresses.executor,
        gatewayHost: state.addresses.gateway, upstreamHost: state.addresses.upstream,
        attemptBridgeGateway: state.addresses.attemptGateway, nonce,
        injectExecutorCredentialFile: mode === "negative-secret" ? state.paths.injectedCredentialEnv : null,
      });
      state.containers.executor = parseId((await callDocker(state, "create", executorCreate)).stdout, CONTAINER_ID_PATTERN, "executor container");
      if (mode === "negative-network") await callDocker(state, "create", ["network", "connect", state.networks.upstream.name, state.containers.executor]);

      try {
        const containerFacts = await inspectContainers(state, "pre-start", { persist: mode === "positive" });
        const networkFacts = await inspectNetworks(state, "pre-start", { persist: mode === "positive" });
        if (mode !== "positive") throw new GatewayPreflightError("NEGATIVE_CONTROL_NOT_DETECTED", "injected control passed pre-start verification");
        state.preStartVerified = true;
        state.topology = {
          containers: { post_exit: null, pre_start: containerFacts },
          networks: { active: null, post_exit: null, pre_start: networkFacts },
          post_exit_verified: false,
          pre_start_verified: true,
        };
        state.checks.push(check("pre-start-topology", "controller", "pass", "exact containers, mounts, internal networks, membership, and zero published ports verified"));
      } catch (error) {
        if (mode === "negative-network" && error instanceof GatewayPreflightError && error.code === "CREATE_MISMATCH") {
          state.failure = { code: "NEGATIVE_NETWORK_REJECTED", expected: true, message: "extra executor network rejected before start" };
          state.checks.push(check("negative-network-rejected", "controller", "pass", "extra executor network rejected before start"));
        } else if (mode === "negative-secret" && error instanceof GatewayPreflightError && error.code === "CREATE_MISMATCH") {
          state.failure = { code: "NEGATIVE_SECRET_REJECTED", expected: true, message: "executor credential injection rejected before start" };
          state.checks.push(check("negative-secret-rejected", "controller", "pass", "executor credential injection rejected before start"));
        } else throw error;
      }

      if (mode === "positive") {
        await callDocker(state, "start", ["start", state.containers.upstream]);
        state.started.upstream = true;
        await waitForLogEvent(state, state.containers.upstream, "upstream-ready");
        await callDocker(state, "start", ["start", state.containers.gateway]);
        state.started.gateway = true;
        await waitForLogEvent(state, state.containers.gateway, "gateway-ready");
        await callDocker(state, "start", ["start", state.containers.executor]);
        state.started.executor = true;
        state.topology.networks.active = await inspectNetworks(state, "active", { phase: "active" });
        const waited = await callDocker(state, "start", ["wait", state.containers.executor], { allowNonZero: true });
        const executorExitCode = Number(waited.stdout.toString("utf8").trim());
        const executor = await callDocker(state, "inspect", ["logs", state.containers.executor]);
        await writeArtifact(state, "executor-stdout", "executor-stdout.json", executor.stdout);
        await writeArtifact(state, "executor-stderr", "executor-stderr.txt", executor.stderr);
        for (const role of ["gateway", "upstream"]) {
          const stopped = await callDocker(state, "start", ["stop", "--time", "5", state.containers[role]], { allowNonZero: true });
          if (stopped.exit_code !== 0) throw new GatewayPreflightError("EXECUTION_FAILED", `${role} did not stop cleanly`);
        }
        const gatewayLogResult = await callDocker(state, "inspect", ["logs", state.containers.gateway]);
        const upstreamLogResult = await callDocker(state, "inspect", ["logs", state.containers.upstream]);
        const gatewayLogs = gatewayLogResult.stdout;
        const upstreamLogs = upstreamLogResult.stdout;
        const gatewayStderr = gatewayLogResult.stderr;
        const upstreamStderr = upstreamLogResult.stderr;
        await writeArtifact(state, "gateway-log", "gateway.jsonl", gatewayLogs);
        await writeArtifact(state, "upstream-log", "upstream.jsonl", upstreamLogs);
        await writeArtifact(state, "gateway-stderr", "gateway-stderr.txt", gatewayStderr);
        await writeArtifact(state, "upstream-stderr", "upstream-stderr.txt", upstreamStderr);
        if (gatewayStderr.length !== 0 || upstreamStderr.length !== 0) throw new GatewayPreflightError("SERVICE_LOG_MISMATCH", "service stderr was not empty");
        state.services = verifyServiceLogs(gatewayLogs, upstreamLogs, {
          credentialSha256: gatewaySha256(state.credential),
          runId: state.runId,
        });
        if (!Number.isInteger(executorExitCode) || executorExitCode !== 0 || executor.stderr.length !== 0) throw new GatewayPreflightError("PROBE_FAILED", `executor probe exited with ${String(executorExitCode)}`);
        state.probe = parseClosedProbe(executor.stdout, nonce);
        const targetArtifact = await verifyTargetArtifact(state);
        state.target = targetArtifact.facts;
        await writeArtifact(state, "target-artifact", "target-artifact.txt", targetArtifact.bytes, false);
        state.checks.push(check("executor-probe", "both", "pass", "closed probe report and nonce-bound target artifact verified"));
        const containerFacts = await inspectContainers(state, "post-exit", { requireExited: true });
        const networkFacts = await inspectNetworks(state, "post-exit", { phase: "post-exit" });
        state.postExitVerified = true;
        state.topology.containers.post_exit = containerFacts;
        state.topology.networks.post_exit = networkFacts;
        state.topology.post_exit_verified = true;
        state.checks.push(check("post-exit-topology", "controller", "pass", "container and network topology reverified after execution"));
        state.checks.push(check("credential-artifact-boundary", "controller", "pass", `credential hash ${state.services.credential_sha256}; raw persisted bytes scanned before record`));
      } else if (Object.values(state.started).some(Boolean)) {
        throw new GatewayPreflightError("NEGATIVE_CONTROL_STARTED", "negative control started a container");
      }
    }
  } catch (error) {
    if (state.failure === null) state.failure = normalizeFailure(error);
    state.checks.push(check(`failure-${state.failure.code.toLowerCase().replaceAll("_", "-")}`, "controller", unavailableCode(state.failure.code) ? "unavailable" : state.failure.expected ? "pass" : "fail", state.failure.message));
  } finally {
    try { await removeResources(state); }
    catch (error) {
      state.cleanup.errors.push("resource cleanup verification failed");
      if (state.failure === null || state.failure.expected) state.failure = normalizeFailure(error);
    }
    if (state.cleanup.errors.length === 0) state.checks.push(check("cleanup", "controller", "pass", "containers, networks, and temporary secret files are absent"));
    else state.checks.push(check("cleanup", "controller", "fail", state.cleanup.errors.join("; ")));
  }

  const record = createRecord(state, date.toISOString());
  const written = await writeRecord(state, record);
  const verification = await verifyGatewayPreflightRecord({ directory: state.recordDirectory });
  return { directory: state.recordDirectory, record, record_bytes: written.bytes, record_sha256: written.sha256, verification };
}
