import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

export const PREFLIGHT_POLICY = Object.freeze({
  id: "executor-isolation-preflight-v1",
  platform: "linux/amd64",
  base_image:
    "mirror.gcr.io/library/busybox:1.37.0@sha256:9532d8c39891ca2ecde4d30d7710e01fb739c87a8b9299685c63704296b16028",
  entrypoint: "/usr/local/bin/brain-isolation-probe",
  runtime: "runc",
  user: "65532:65532",
  workdir: "/workspace",
  network_mode: "none",
  read_only_root: true,
  memory_bytes: 256 * 1024 * 1024,
  nano_cpus: 1_000_000_000,
  pids_limit: 64,
  tmpfs_bytes: 64 * 1024 * 1024,
  timeout_ms: 60_000,
  termination_grace_ms: 5_000,
  max_stdout_bytes: 256 * 1024,
  max_stderr_bytes: 256 * 1024,
  max_record_bytes: 512 * 1024,
  max_artifact_count: 16,
  max_target_entries: 16,
  max_target_bytes: 1024 * 1024,
  environment: Object.freeze({
    HOME: "/nonexistent",
    LANG: "C",
    LC_ALL: "C",
    PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
  }),
});

export const PREFLIGHT_LIMITATIONS = Object.freeze([
  "This is dated capability evidence for one Docker engine and host state, not per-attempt isolation evidence.",
  "The Docker daemon, Desktop VM, host kernel, controller, operator, and other host processes remain trusted.",
  "Network mode none does not validate the future model-API-only egress policy.",
  "Credential-safe authenticated model execution is not implemented by this preflight.",
  "The record cannot change benchmark manifest isolation flags or make a benchmark run evidence-eligible.",
  "Kernel escapes, side channels, denial of service, and upstream base-image supply-chain compromise are out of scope.",
]);

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const CONTAINER_ID_PATTERN = /^[a-f0-9]{64}$/u;
const RUN_ID_PATTERN = /^preflight-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;
const NONCE_PATTERN = /^[a-f0-9]{64}$/u;

export class PreflightError extends Error {
  constructor(code, message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "PreflightError";
    this.code = code;
    this.details = details;
  }
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function domainHash(domain, value) {
  return sha256(Buffer.concat([Buffer.from(`ai-dev-brain/preflight/v1/${domain}\0`), Buffer.from(value)]));
}

function requireString(value, label, maximum = 1000) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value.includes("\0") ||
    value.includes("\r") ||
    value.includes("\n")
  ) {
    throw new PreflightError("INVALID_ARGUMENT", `${label} must be a bounded non-empty single-line string`);
  }
}

function requirePlainObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must be a plain object`);
  }
  return value;
}

function requireExactKeys(value, keys, label) {
  const observed = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (observed.length !== expected.length || observed.some((key, index) => key !== expected[index])) {
    throw new PreflightError("INVALID_OUTPUT", `${label} has an unexpected field set`);
  }
}

function requireBoolean(value, label) {
  if (typeof value !== "boolean") throw new PreflightError("INVALID_OUTPUT", `${label} must be boolean`);
  return value;
}

function requireSafeInteger(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must be a safe integer at least ${minimum}`);
  }
  return value;
}

function parseJsonBytes(bytes, label, maximumBytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? "");
  if (buffer.length === 0 || buffer.length > maximumBytes) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must contain 1-${maximumBytes} bytes`);
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch (error) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must be valid UTF-8`, { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must contain exactly one JSON value`, { cause: error });
  }
}

function firstInspectObject(bytes, label) {
  const parsed = parseJsonBytes(bytes, label, PREFLIGHT_POLICY.max_stdout_bytes);
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must be a one-item JSON array`);
  }
  return requirePlainObject(parsed[0], `${label}[0]`);
}

function requireImageId(value, label = "image id") {
  if (!IMAGE_ID_PATTERN.test(value ?? "")) {
    throw new PreflightError("INVALID_ARGUMENT", `${label} must be a sha256-prefixed image id`);
  }
  return value;
}

function requireContainerId(value, label = "container id") {
  if (!CONTAINER_ID_PATTERN.test(value ?? "")) {
    throw new PreflightError("INVALID_OUTPUT", `${label} must be a 64-character lowercase hex id`);
  }
  return value;
}

function requireRunId(value) {
  if (!RUN_ID_PATTERN.test(value ?? "")) {
    throw new PreflightError("INVALID_ARGUMENT", "runId must use the preflight timestamp-random format");
  }
  return value;
}

function requireNonce(value) {
  if (!NONCE_PATTERN.test(value ?? "")) {
    throw new PreflightError("INVALID_ARGUMENT", "nonce must be 64 lowercase hexadecimal characters");
  }
  return value;
}

function sortedEnvironment(nonce) {
  return Object.entries({ ...PREFLIGHT_POLICY.environment, PREFLIGHT_NONCE: nonce }).sort(([left], [right]) =>
    left.localeCompare(right),
  );
}

export function publicPolicy() {
  return {
    cap_drop_all: true,
    entrypoint: PREFLIGHT_POLICY.entrypoint,
    id: PREFLIGHT_POLICY.id,
    memory_bytes: PREFLIGHT_POLICY.memory_bytes,
    nano_cpus: PREFLIGHT_POLICY.nano_cpus,
    network_mode: PREFLIGHT_POLICY.network_mode,
    no_new_privileges: true,
    max_stderr_bytes: PREFLIGHT_POLICY.max_stderr_bytes,
    max_stdout_bytes: PREFLIGHT_POLICY.max_stdout_bytes,
    pids_limit: PREFLIGHT_POLICY.pids_limit,
    read_only_root: PREFLIGHT_POLICY.read_only_root,
    runtime: PREFLIGHT_POLICY.runtime,
    single_target_mount: true,
    timeout_ms: PREFLIGHT_POLICY.timeout_ms,
    tmpfs_bytes: PREFLIGHT_POLICY.tmpfs_bytes,
    tmpfs_path: "/tmp",
    user: PREFLIGHT_POLICY.user,
    workdir: PREFLIGHT_POLICY.workdir,
  };
}

export function computeRecipe({ dockerfileSha256, probeSha256 }) {
  if (!SHA256_PATTERN.test(dockerfileSha256 ?? "") || !SHA256_PATTERN.test(probeSha256 ?? "")) {
    throw new PreflightError("INVALID_ARGUMENT", "asset hashes must be lowercase SHA-256 values");
  }
  const recipeSha256 = domainHash(
    "image-recipe",
    JSON.stringify({
      base_image: PREFLIGHT_POLICY.base_image,
      dockerfile_sha256: dockerfileSha256,
      platform: PREFLIGHT_POLICY.platform,
      probe_sha256: probeSha256,
    }),
  );
  return {
    base_reference: PREFLIGHT_POLICY.base_image,
    dockerfile_sha256: dockerfileSha256,
    platform: PREFLIGHT_POLICY.platform,
    probe_sha256: probeSha256,
    recipe_sha256: recipeSha256,
    tag: `ai-dev-brain/preflight:${recipeSha256.slice(0, 20)}`,
  };
}

export function buildPullArguments() {
  return ["pull", "--platform", PREFLIGHT_POLICY.platform, PREFLIGHT_POLICY.base_image];
}

export function buildImageArguments({ contextPath, recipe }) {
  requireString(contextPath, "contextPath", 4000);
  if (!isAbsolute(contextPath)) throw new PreflightError("INVALID_ARGUMENT", "contextPath must be absolute");
  requireString(recipe?.tag, "recipe.tag", 256);
  if (!SHA256_PATTERN.test(recipe?.recipe_sha256 ?? "")) {
    throw new PreflightError("INVALID_ARGUMENT", "recipe.recipe_sha256 must be a SHA-256 value");
  }
  return [
    "build",
    "--pull=false",
    "--network=none",
    "--platform",
    PREFLIGHT_POLICY.platform,
    "--label",
    `ai.dev-brain.preflight.recipe-sha256=${recipe.recipe_sha256}`,
    "--tag",
    recipe.tag,
    contextPath,
  ];
}

export function buildCreateArguments({ imageId, targetPath, containerName, runId, nonce, mode = "positive" }) {
  requireImageId(imageId);
  requireString(targetPath, "targetPath", 4000);
  if (!isAbsolute(targetPath)) throw new PreflightError("INVALID_ARGUMENT", "targetPath must be absolute");
  requireString(containerName, "containerName", 128);
  if (!/^brain-preflight-[a-f0-9]{12}$/u.test(containerName)) {
    throw new PreflightError("INVALID_ARGUMENT", "containerName has an invalid format");
  }
  requireRunId(runId);
  requireNonce(nonce);
  if (!new Set(["positive", "negative-control"]).has(mode)) {
    throw new PreflightError("INVALID_ARGUMENT", "mode must be positive or negative-control");
  }

  const arguments_ = [
    "create",
    "--name",
    containerName,
    "--hostname",
    "brain-preflight",
    "--user",
    PREFLIGHT_POLICY.user,
    "--workdir",
    PREFLIGHT_POLICY.workdir,
    "--network",
    PREFLIGHT_POLICY.network_mode,
    "--runtime",
    PREFLIGHT_POLICY.runtime,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges=true",
    "--pids-limit",
    String(PREFLIGHT_POLICY.pids_limit),
    "--memory",
    String(PREFLIGHT_POLICY.memory_bytes),
    "--cpus",
    String(PREFLIGHT_POLICY.nano_cpus / 1_000_000_000),
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,nodev,size=${PREFLIGHT_POLICY.tmpfs_bytes},mode=1777`,
    "--mount",
    `type=bind,src=${targetPath},dst=${PREFLIGHT_POLICY.workdir},bind-propagation=rprivate`,
    "--restart",
    "no",
    "--stop-timeout",
    "5",
    "--ulimit",
    "nofile=256:256",
    "--label",
    `ai.dev-brain.preflight.policy=${PREFLIGHT_POLICY.id}`,
    "--label",
    `ai.dev-brain.preflight.run-id=${runId}`,
    "--label",
    `ai.dev-brain.preflight.mode=${mode}`,
  ];
  for (const [key, value] of sortedEnvironment(nonce)) arguments_.push("--env", `${key}=${value}`);
  arguments_.push("--entrypoint", PREFLIGHT_POLICY.entrypoint);
  if (mode === "negative-control") {
    arguments_.push(
      "--mount",
      "type=tmpfs,dst=/unexpected,tmpfs-size=1048576,tmpfs-mode=1777",
    );
  }
  arguments_.push(imageId);
  return arguments_;
}

export function redactCreateArguments(arguments_, { targetPath, nonce, containerName }) {
  if (!Array.isArray(arguments_)) throw new PreflightError("INVALID_ARGUMENT", "arguments must be an array");
  return arguments_.map((argument) => {
    if (argument === containerName) return "<CONTAINER_NAME>";
    if (argument === `PREFLIGHT_NONCE=${nonce}`) return "PREFLIGHT_NONCE=<NONCE>";
    if (argument.startsWith("type=bind,") && argument.includes(`src=${targetPath},`)) {
      return argument.replace(`src=${targetPath},`, "src=<TARGET>,");
    }
    return argument;
  });
}

export function hashArguments(arguments_) {
  return domainHash("docker-argv", JSON.stringify(arguments_));
}

function parseEnvironment(entries) {
  if (!Array.isArray(entries)) throw new PreflightError("CREATE_MISMATCH", "container environment is absent");
  const environment = Object.create(null);
  for (const entry of entries) {
    if (typeof entry !== "string" || !entry.includes("=")) {
      throw new PreflightError("CREATE_MISMATCH", "container environment contains an invalid entry");
    }
    const separator = entry.indexOf("=");
    const key = entry.slice(0, separator);
    if (Object.hasOwn(environment, key)) {
      throw new PreflightError("CREATE_MISMATCH", `container environment repeats ${key}`);
    }
    environment[key] = entry.slice(separator + 1);
  }
  return environment;
}

function normalizeHostPath(value) {
  requireString(value, "mount source", 4000);
  const normalized = resolve(value).replaceAll("/", "\\").replace(/\\+$/u, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function sameStringSet(actual, expected) {
  if (!Array.isArray(actual)) return false;
  const left = [...actual].map(String).sort();
  const right = [...expected].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function optionSet(value) {
  return new Set(String(value ?? "").split(",").filter(Boolean));
}

function collectContainerMismatches(inspect, expected) {
  const mismatches = [];
  const host = inspect.HostConfig ?? {};
  const configuration = inspect.Config ?? {};
  if (inspect.Id !== expected.containerId) mismatches.push("container-id");
  if (inspect.Image !== expected.imageId) mismatches.push("image-id");
  if (inspect.Path !== PREFLIGHT_POLICY.entrypoint) mismatches.push("entrypoint-path");
  if (!Array.isArray(inspect.Args) || inspect.Args.length !== 0) mismatches.push("entrypoint-arguments");
  if (configuration.User !== PREFLIGHT_POLICY.user) mismatches.push("user");
  if (configuration.WorkingDir !== PREFLIGHT_POLICY.workdir) mismatches.push("workdir");
  if (configuration.Hostname !== "brain-preflight") mismatches.push("hostname");
  if (!sameStringSet(configuration.Entrypoint, [PREFLIGHT_POLICY.entrypoint])) mismatches.push("entrypoint");
  if (configuration.Cmd != null && (!Array.isArray(configuration.Cmd) || configuration.Cmd.length !== 0)) {
    mismatches.push("cmd");
  }
  if (configuration.Volumes && Object.keys(configuration.Volumes).length > 0) mismatches.push("volumes");
  if (configuration.ExposedPorts && Object.keys(configuration.ExposedPorts).length > 0) {
    mismatches.push("exposed-ports");
  }
  if (configuration.Healthcheck != null) mismatches.push("healthcheck");
  const expectedEnvironment = Object.fromEntries(sortedEnvironment(expected.nonce));
  let observedEnvironment = null;
  try {
    observedEnvironment = parseEnvironment(configuration.Env);
  } catch {
    mismatches.push("environment-format");
  }
  if (observedEnvironment) {
    const expectedKeys = Object.keys(expectedEnvironment).sort();
    const observedKeys = Object.keys(observedEnvironment).sort();
    if (
      expectedKeys.length !== observedKeys.length ||
      expectedKeys.some((key, index) => key !== observedKeys[index]) ||
      expectedKeys.some((key) => expectedEnvironment[key] !== observedEnvironment[key])
    ) {
      mismatches.push("environment");
    }
  }
  const labels = configuration.Labels ?? {};
  if (labels["ai.dev-brain.preflight.policy"] !== PREFLIGHT_POLICY.id) mismatches.push("policy-label");
  if (labels["ai.dev-brain.preflight.run-id"] !== expected.runId) mismatches.push("run-label");
  if (labels["ai.dev-brain.preflight.mode"] !== expected.mode) mismatches.push("mode-label");
  if (host.ReadonlyRootfs !== true) mismatches.push("read-only-root");
  if (host.Privileged !== false) mismatches.push("privileged");
  if (host.NetworkMode !== PREFLIGHT_POLICY.network_mode) mismatches.push("network-mode");
  if (host.Runtime !== "runc") mismatches.push("runtime");
  if (!sameStringSet(host.CapDrop, ["ALL"])) mismatches.push("cap-drop");
  if (Array.isArray(host.CapAdd) && host.CapAdd.length > 0) mismatches.push("cap-add");
  if (!Array.isArray(host.SecurityOpt) || !host.SecurityOpt.includes("no-new-privileges=true")) {
    mismatches.push("no-new-privileges");
  }
  if (host.PidsLimit !== PREFLIGHT_POLICY.pids_limit) mismatches.push("pids-limit");
  if (host.Memory !== PREFLIGHT_POLICY.memory_bytes) mismatches.push("memory");
  if (host.NanoCpus !== PREFLIGHT_POLICY.nano_cpus) mismatches.push("cpu");
  if (host.AutoRemove !== false) mismatches.push("auto-remove");
  if ((host.RestartPolicy?.Name ?? "") !== "no") mismatches.push("restart-policy");
  if (host.PidMode && host.PidMode === "host") mismatches.push("host-pid");
  if (host.IpcMode === "host") mismatches.push("host-ipc");
  if (host.UTSMode === "host") mismatches.push("host-uts");
  if ((host.Devices?.length ?? 0) > 0 || (host.DeviceRequests?.length ?? 0) > 0) mismatches.push("devices");
  if ((host.DeviceCgroupRules?.length ?? 0) > 0) mismatches.push("device-cgroup-rules");
  if ((host.Binds?.length ?? 0) > 0) mismatches.push("legacy-binds");
  if ((host.Links?.length ?? 0) > 0) mismatches.push("links");
  if (host.PublishAllPorts === true || Object.keys(host.PortBindings ?? {}).length > 0) {
    mismatches.push("published-ports");
  }
  const tmpfs = host.Tmpfs ?? {};
  const expectedTmpfs = new Set([
    "rw",
    "noexec",
    "nosuid",
    "nodev",
    `size=${PREFLIGHT_POLICY.tmpfs_bytes}`,
    "mode=1777",
  ]);
  const observedTmpfs = optionSet(tmpfs["/tmp"]);
  if (
    Object.keys(tmpfs).length !== 1 ||
    observedTmpfs.size !== expectedTmpfs.size ||
    [...expectedTmpfs].some((option) => !observedTmpfs.has(option))
  ) {
    mismatches.push("tmpfs");
  }
  const declaredMounts = Array.isArray(host.Mounts) ? host.Mounts : [];
  const observedMounts = Array.isArray(inspect.Mounts) ? inspect.Mounts : [];
  if (declaredMounts.length !== 1) mismatches.push("declared-mount-count");
  if (observedMounts.length !== 1) mismatches.push("observed-mount-count");
  const declared = declaredMounts[0] ?? {};
  if (declared.Type !== "bind" || declared.Target !== PREFLIGHT_POLICY.workdir || declared.ReadOnly === true) {
    mismatches.push("declared-target-mount");
  }
  const observed = observedMounts[0] ?? {};
  if (
    observed.Type !== "bind" ||
    observed.Destination !== PREFLIGHT_POLICY.workdir ||
    observed.RW !== true ||
    !["", "rprivate"].includes(observed.Propagation ?? "")
  ) {
    mismatches.push("observed-target-mount");
  }
  try {
    if (normalizeHostPath(declared.Source) !== normalizeHostPath(expected.targetPath)) {
      mismatches.push("declared-mount-source");
    }
  } catch {
    mismatches.push("declared-mount-source");
  }
  try {
    if (normalizeHostPath(observed.Source) !== normalizeHostPath(expected.targetPath)) {
      mismatches.push("observed-mount-source");
    }
  } catch {
    mismatches.push("observed-mount-source");
  }
  return [...new Set(mismatches)].sort();
}

export function verifyImageInspect(bytes, { expectedImageId = null, recipe }) {
  const inspect = firstInspectObject(bytes, "docker image inspect");
  requireImageId(inspect.Id, "observed image id");
  if (expectedImageId !== null && inspect.Id !== expectedImageId) {
    throw new PreflightError("IMAGE_MISMATCH", "resolved image id changed");
  }
  const mismatches = [];
  if (inspect.Os !== "linux") mismatches.push("os");
  if (inspect.Architecture !== "amd64") mismatches.push("architecture");
  const configuration = inspect.Config ?? {};
  if (configuration.User !== PREFLIGHT_POLICY.user) mismatches.push("user");
  if (configuration.WorkingDir !== PREFLIGHT_POLICY.workdir) mismatches.push("workdir");
  if (!sameStringSet(configuration.Entrypoint, [PREFLIGHT_POLICY.entrypoint])) mismatches.push("entrypoint");
  if (configuration.Cmd != null && (!Array.isArray(configuration.Cmd) || configuration.Cmd.length !== 0)) {
    mismatches.push("cmd");
  }
  if (configuration.Volumes && Object.keys(configuration.Volumes).length > 0) mismatches.push("volumes");
  if (configuration.ExposedPorts && Object.keys(configuration.ExposedPorts).length > 0) {
    mismatches.push("exposed-ports");
  }
  if (configuration.Healthcheck != null) mismatches.push("healthcheck");
  if (configuration.Labels?.["ai.dev-brain.preflight.recipe-sha256"] !== recipe.recipe_sha256) {
    mismatches.push("recipe-label");
  }
  if (mismatches.length > 0) {
    throw new PreflightError("IMAGE_MISMATCH", `image configuration mismatch: ${mismatches.sort().join(", ")}`);
  }
  return { id: inspect.Id, verified: true };
}

export function verifyContainerInspect(bytes, expected, { requireExited = false } = {}) {
  requireImageId(expected.imageId);
  requireContainerId(expected.containerId);
  requireRunId(expected.runId);
  requireNonce(expected.nonce);
  const inspect = firstInspectObject(bytes, "docker container inspect");
  const mismatches = collectContainerMismatches(inspect, expected);
  const status = inspect.State?.Status;
  if (requireExited) {
    if (status !== "exited") mismatches.push("state-not-exited");
  } else if (status !== "created") {
    mismatches.push("state-not-created");
  }
  if (mismatches.length > 0) {
    throw new PreflightError(
      "CREATE_MISMATCH",
      `container configuration mismatch: ${[...new Set(mismatches)].sort().join(", ")}`,
      { mismatches: [...new Set(mismatches)].sort() },
    );
  }
  return {
    id: inspect.Id,
    image_id: inspect.Image,
    state: status,
    security_sha256: domainHash(
      "container-security",
      JSON.stringify({
        Config: inspect.Config,
        HostConfig: inspect.HostConfig,
        Image: inspect.Image,
        Mounts: inspect.Mounts,
        Path: inspect.Path,
      }),
    ),
  };
}

export function parseContainerId(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes)).trim();
  return requireContainerId(text);
}

export function parseProbeSelfReport(bytes, nonce) {
  requireNonce(nonce);
  const parsed = requirePlainObject(
    parseJsonBytes(bytes, "probe stdout", PREFLIGHT_POLICY.max_stdout_bytes),
    "probe stdout",
  );
  const keys = [
    "schema_version",
    "kind",
    "nonce",
    "uid",
    "target_readable",
    "target_writable",
    "root_write_blocked",
    "tmp_writable",
    "controller_sentinel_absent",
    "judge_sentinel_absent",
    "docker_socket_absent",
    "workspace_mount_present",
    "non_loopback_interface_count",
  ];
  requireExactKeys(parsed, keys, "probe stdout");
  if (parsed.schema_version !== 1 || parsed.kind !== "executor-isolation-probe") {
    throw new PreflightError("SELF_REPORT_INVALID", "probe identity is invalid");
  }
  if (!NONCE_PATTERN.test(parsed.nonce ?? "")) {
    throw new PreflightError("SELF_REPORT_INVALID", "probe nonce format is invalid");
  }
  return {
    valid: true,
    nonce_matched: parsed.nonce === nonce,
    uid: requireSafeInteger(parsed.uid, "probe uid"),
    target_readable: requireBoolean(parsed.target_readable, "probe target_readable"),
    target_writable: requireBoolean(parsed.target_writable, "probe target_writable"),
    root_write_blocked: requireBoolean(parsed.root_write_blocked, "probe root_write_blocked"),
    tmp_writable: requireBoolean(parsed.tmp_writable, "probe tmp_writable"),
    controller_sentinel_absent: requireBoolean(
      parsed.controller_sentinel_absent,
      "probe controller_sentinel_absent",
    ),
    judge_sentinel_absent: requireBoolean(parsed.judge_sentinel_absent, "probe judge_sentinel_absent"),
    docker_socket_absent: requireBoolean(parsed.docker_socket_absent, "probe docker_socket_absent"),
    workspace_mount_present: requireBoolean(parsed.workspace_mount_present, "probe workspace_mount_present"),
    non_loopback_interface_count: requireSafeInteger(
      parsed.non_loopback_interface_count,
      "probe non_loopback_interface_count",
    ),
  };
}

export function normalizeEngineFacts({ versionBytes, infoBytes, executableSha256 }) {
  if (!SHA256_PATTERN.test(executableSha256 ?? "")) {
    throw new PreflightError("ENGINE_INVALID", "Docker executable hash is invalid");
  }
  const version = requirePlainObject(
    parseJsonBytes(versionBytes, "docker version", PREFLIGHT_POLICY.max_stdout_bytes),
    "docker version",
  );
  const info = requirePlainObject(
    parseJsonBytes(infoBytes, "docker info", PREFLIGHT_POLICY.max_stdout_bytes),
    "docker info",
  );
  if (!version.Client || !version.Server) {
    throw new PreflightError("ENGINE_UNAVAILABLE", "Docker client and server must both be available");
  }
  if (info.OSType !== "linux") {
    throw new PreflightError("ENGINE_UNSUPPORTED", "Docker server must run Linux containers");
  }
  requireString(version.Client.Version, "Docker client version", 128);
  requireString(version.Server.Version, "Docker server version", 128);
  requireString(info.ID, "Docker server id", 512);
  requireString(info.OperatingSystem, "Docker operating system", 256);
  requireString(info.Architecture, "Docker architecture", 64);
  requireString(info.KernelVersion, "Docker kernel version", 256);
  return {
    architecture: info.Architecture,
    client_version: version.Client.Version,
    executable_sha256: executableSha256,
    kernel_version: info.KernelVersion,
    operating_system: info.OperatingSystem,
    os_type: info.OSType,
    security_options: Array.isArray(info.SecurityOptions)
      ? info.SecurityOptions.map(String).sort().slice(0, 32)
      : [],
    server_id_sha256: domainHash("engine-id", info.ID),
    server_version: version.Server.Version,
  };
}

export function assertSha256(value, label) {
  if (!SHA256_PATTERN.test(value ?? "")) {
    throw new PreflightError("INVALID_ARGUMENT", `${label} must be a lowercase SHA-256 hash`);
  }
  return value;
}
