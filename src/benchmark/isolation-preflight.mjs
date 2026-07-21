import { randomBytes as nodeRandomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import { runBoundedProcess, ProcessExecutionError } from "./bounded-process.mjs";
import {
  hashFileSha256,
} from "./codex-adapter.mjs";
import { serializeCanonicalJson } from "./evidence-bundle.mjs";
import {
  PREFLIGHT_LIMITATIONS,
  PREFLIGHT_POLICY,
  PreflightError,
  assertSha256,
  buildCreateArguments,
  buildImageArguments,
  buildPullArguments,
  computeRecipe,
  domainHash,
  hashArguments,
  normalizeEngineFacts,
  parseContainerId,
  parseProbeSelfReport,
  publicPolicy,
  redactCreateArguments,
  sha256,
  verifyContainerInspect,
  verifyImageInspect,
} from "./isolation-preflight-policy.mjs";

const RECORD_NAME = "preflight.json";
const RECORD_HASH_NAME = "preflight.sha256";
const RUN_ID_PATTERN = /^preflight-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;
const CONTAINER_ID_PATTERN = /^[a-f0-9]{64}$/u;
const PORTABLE_ARTIFACT_PATTERN = /^raw\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const DOCKER_ENVIRONMENT_KEYS = new Set([
  "ALL_PROXY",
  "APPDATA",
  "COMSPEC",
  "DOCKER_API_VERSION",
  "DOCKER_CERT_PATH",
  "DOCKER_CONFIG",
  "DOCKER_CONTEXT",
  "DOCKER_HOST",
  "DOCKER_TLS_VERIFY",
  "HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "NO_PROXY",
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "WINDIR",
]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requirePlainObject(value, label) {
  if (!isPlainObject(value)) throw new PreflightError("RECORD_INVALID", `${label} must be a plain object`);
  return value;
}

function requireExactKeys(value, expected, label) {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  if (
    actual.length !== sortedExpected.length ||
    actual.some((key, index) => key !== sortedExpected[index])
  ) {
    throw new PreflightError("RECORD_INVALID", `${label} has an unexpected field set`);
  }
}

function requireAbsolutePath(value, label) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0")) {
    throw new PreflightError("INVALID_ARGUMENT", `${label} must be an absolute NUL-free path`);
  }
  return resolve(value);
}

function inside(root, candidate) {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

function overlaps(left, right) {
  return inside(left, right) || inside(right, left);
}

function portable(path) {
  return path.replaceAll("\\", "/");
}

function canonicalTimestamp(value) {
  if (typeof value !== "string" || new Date(value).toISOString() !== value) {
    throw new PreflightError("RECORD_INVALID", "recorded_at must be a canonical ISO-8601 timestamp");
  }
  return value;
}

function createRunId(date, entropy) {
  const timestamp = date
    .toISOString()
    .replaceAll("-", "")
    .replaceAll(":", "")
    .replace(/\.\d{3}Z$/u, "Z");
  return `preflight-${timestamp}-${entropy.toString("hex").slice(0, 12)}`;
}

async function requireOrdinaryDirectory(path, label) {
  const absolute = requireAbsolutePath(path, label);
  const metadata = await lstat(absolute).catch((error) => {
    throw new PreflightError("PATH_INVALID", `${label} is unavailable`, { cause: error });
  });
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new PreflightError("PATH_INVALID", `${label} must be an ordinary directory`);
  }
  const canonical = await realpath(absolute);
  if (!(await stat(canonical)).isDirectory()) {
    throw new PreflightError("PATH_INVALID", `${label} must resolve to a directory`);
  }
  return canonical;
}

async function ensureOrdinaryDirectory(path, label) {
  const absolute = requireAbsolutePath(path, label);
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  return await requireOrdinaryDirectory(absolute, label);
}

async function requireOrdinaryFile(path, root, label) {
  const absolute = requireAbsolutePath(path, label);
  const metadata = await lstat(absolute);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) {
    throw new PreflightError("PATH_INVALID", `${label} must be a single-link ordinary file`);
  }
  const canonical = await realpath(absolute);
  if (!inside(root, canonical)) throw new PreflightError("PATH_INVALID", `${label} escapes its root`);
  return { path: canonical, metadata };
}

async function scanTargetTree(target, { requireEmpty = false } = {}) {
  const root = await requireOrdinaryDirectory(target, "target directory");
  const entries = await readdir(root, { withFileTypes: true });
  if (entries.length > PREFLIGHT_POLICY.max_target_entries) {
    throw new PreflightError("TARGET_BOUNDS_EXCEEDED", "target entry count exceeded its policy bound");
  }
  if (requireEmpty && entries.length !== 0) {
    throw new PreflightError("TARGET_NOT_EMPTY", "controller-created target is not empty");
  }
  let bytes = 0;
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.name.includes("\0") || entry.name === "." || entry.name === "..") {
      throw new PreflightError("TARGET_PATH_INVALID", "target contains an invalid entry name");
    }
    const path = join(root, entry.name);
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) {
      throw new PreflightError(
        "TARGET_LINK_FORBIDDEN",
        "target contains a linked, reparse-point, directory, or special entry",
      );
    }
    bytes += metadata.size;
    if (bytes > PREFLIGHT_POLICY.max_target_bytes) {
      throw new PreflightError("TARGET_BOUNDS_EXCEEDED", "target byte count exceeded its policy bound");
    }
    files.push({ name: entry.name, path, bytes: metadata.size });
  }
  return { bytes, entries: entries.length, files, root };
}

async function createFreshTarget({ workspaceRoot, protectedRoots }) {
  const workspace = await ensureOrdinaryDirectory(workspaceRoot, "workspaceRoot");
  for (const protectedRoot of protectedRoots) {
    const canonicalProtected = await requireOrdinaryDirectory(protectedRoot, "protected root");
    if (overlaps(workspace, canonicalProtected)) {
      throw new PreflightError("PATH_OVERLAP", "workspaceRoot must not overlap a protected controller root");
    }
  }
  const target = await mkdtemp(join(workspace, "preflight-target-"));
  const canonical = await requireOrdinaryDirectory(target, "new target");
  if (!inside(workspace, canonical)) throw new PreflightError("PATH_INVALID", "new target escaped workspaceRoot");
  const scan = await scanTargetTree(canonical, { requireEmpty: true });
  return { path: canonical, workspace, initialEntries: scan.entries };
}

async function safelyRemoveTarget(target, workspace) {
  const canonicalWorkspace = await requireOrdinaryDirectory(workspace, "workspaceRoot cleanup");
  const canonicalTarget = await requireOrdinaryDirectory(target, "target cleanup");
  if (!inside(canonicalWorkspace, canonicalTarget) || canonicalTarget === canonicalWorkspace) {
    throw new PreflightError("CLEANUP_FAILED", "target cleanup path is outside its workspace root");
  }
  if (!basename(canonicalTarget).startsWith("preflight-target-")) {
    throw new PreflightError("CLEANUP_FAILED", "target cleanup path lacks its controller prefix");
  }
  await scanTargetTree(canonicalTarget);
  let lastError = null;
  for (const delay of [0, 50, 150, 350]) {
    if (delay > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
    try {
      await rm(canonicalTarget, { recursive: true, force: false, maxRetries: 0 });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw new PreflightError("CLEANUP_FAILED", "target directory could not be removed", { cause: lastError });
}

function createDockerEnvironment(source = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || !DOCKER_ENVIRONMENT_KEYS.has(key.toUpperCase())) continue;
    environment[key] = value;
  }
  environment.NO_COLOR = "1";
  return environment;
}

async function resolveExecutableCandidate(path) {
  const absolute = requireAbsolutePath(path, "docker executable");
  const metadata = await lstat(absolute).catch(() => null);
  if (!metadata || !metadata.isFile() || metadata.isSymbolicLink()) return null;
  return await realpath(absolute);
}

export async function resolveDockerExecutable({ executable = null, environment = process.env } = {}) {
  if (executable !== null) {
    const resolved = await resolveExecutableCandidate(executable);
    if (!resolved) throw new PreflightError("ENGINE_UNAVAILABLE", "configured Docker executable is unavailable");
    return resolved;
  }
  const names = process.platform === "win32" ? ["docker.exe", "docker"] : ["docker"];
  for (const directory of String(environment.PATH ?? "").split(process.platform === "win32" ? ";" : ":")) {
    if (!directory) continue;
    for (const name of names) {
      const candidate = await resolveExecutableCandidate(resolve(directory, name)).catch(() => null);
      if (candidate) return candidate;
    }
  }
  throw new PreflightError("ENGINE_UNAVAILABLE", "Docker executable was not found on PATH");
}

function processError(step, error) {
  if (error instanceof PreflightError) return error;
  const details = error instanceof ProcessExecutionError ? error : null;
  const stderr = details?.stderr?.toString("utf8") ?? "";
  if (step === "create" && /mount.*(?:denied|not shared|does not exist|invalid)/iu.test(stderr)) {
    return new PreflightError(
      "ENGINE_SHARE_UNAVAILABLE",
      "Docker Desktop could not bind the controller-created target directory",
      {
        cause: error,
        stdout: details?.stdout ?? Buffer.alloc(0),
        stderr: details?.stderr ?? Buffer.alloc(0),
      },
    );
  }
  const codeByStep = {
    version: "ENGINE_UNAVAILABLE",
    info: "ENGINE_UNAVAILABLE",
    "base-inspect": "IMAGE_NOT_AVAILABLE",
    pull: "IMAGE_PULL_FAILED",
    build: "IMAGE_BUILD_FAILED",
    "image-inspect": "IMAGE_RESOLUTION_FAILED",
    create: "CREATE_FAILED",
    inspect: "INSPECT_FAILED",
    start: details?.code === "PROCESS_TIMEOUT" ? "PROBE_TIMEOUT" : "PROBE_FAILED",
    cleanup: "CLEANUP_FAILED",
  };
  return new PreflightError(codeByStep[step] ?? "PREFLIGHT_FAILED", `${step} step failed`, {
    cause: error,
    stdout: details?.stdout ?? Buffer.alloc(0),
    stderr: details?.stderr ?? Buffer.alloc(0),
  });
}

async function defaultDockerCall({ executable, arguments_, cwd, environment, allowNonZero = false, timeoutMs }) {
  return await runBoundedProcess({
    executable,
    arguments: arguments_,
    cwd,
    environment,
    allowNonZero,
    timeoutMs,
    terminationGraceMs: PREFLIGHT_POLICY.termination_grace_ms,
    maxStdoutBytes: PREFLIGHT_POLICY.max_stdout_bytes,
    maxStderrBytes: PREFLIGHT_POLICY.max_stderr_bytes,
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
      timeoutMs: options.timeoutMs ?? PREFLIGHT_POLICY.timeout_ms,
      step,
    });
  } catch (error) {
    throw processError(step, error);
  }
}

async function createRunDirectory(recordsRoot, runId) {
  const root = await ensureOrdinaryDirectory(recordsRoot, "recordsRoot");
  const directory = resolve(root, runId);
  if (!inside(root, directory) || dirname(directory) !== root) {
    throw new PreflightError("PATH_INVALID", "run directory escaped recordsRoot");
  }
  try {
    await mkdir(directory, { recursive: false, mode: 0o700 });
  } catch (error) {
    throw new PreflightError("RECORD_WRITE_ERROR", "run evidence directory could not be created", {
      cause: error,
    });
  }
  await mkdir(join(directory, "raw"), { recursive: false, mode: 0o700 });
  return { directory: await realpath(directory), recordsRoot: root };
}

async function writeArtifact(state, label, filename, bytes, sensitive = true) {
  if (state.artifacts.length >= PREFLIGHT_POLICY.max_artifact_count) {
    throw new PreflightError("RECORD_WRITE_ERROR", "artifact count exceeded its policy bound");
  }
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? "");
  if (buffer.length > PREFLIGHT_POLICY.max_record_bytes) {
    throw new PreflightError("RECORD_WRITE_ERROR", `${label} artifact exceeded its byte bound`);
  }
  const path = join(state.runDirectory, "raw", filename);
  await writeFile(path, buffer, { flag: "wx", mode: 0o600 });
  const artifact = {
    bytes: buffer.length,
    label,
    path: portable(relative(state.runDirectory, path)),
    sensitive,
    sha256: sha256(buffer),
  };
  state.artifacts.push(artifact);
  return artifact;
}

async function loadAssets(brainRoot) {
  const root = await requireOrdinaryDirectory(join(brainRoot, "benchmark", "preflight"), "preflight assets");
  const dockerfile = await requireOrdinaryFile(join(root, "Dockerfile"), root, "Dockerfile");
  const probe = await requireOrdinaryFile(join(root, "probe.sh"), root, "probe script");
  const [dockerfileSha256, probeSha256] = await Promise.all([
    hashFileSha256(dockerfile.path),
    hashFileSha256(probe.path),
  ]);
  return {
    root,
    recipe: computeRecipe({ dockerfileSha256, probeSha256 }),
  };
}

function parseImageIdOnly(bytes, label) {
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes)));
  } catch (error) {
    throw new PreflightError("IMAGE_RESOLUTION_FAILED", `${label} returned invalid JSON`, { cause: error });
  }
  if (!Array.isArray(parsed) || parsed.length !== 1 || !/^sha256:[a-f0-9]{64}$/u.test(parsed[0]?.Id ?? "")) {
    throw new PreflightError("IMAGE_RESOLUTION_FAILED", `${label} returned an invalid image identity`);
  }
  return parsed[0].Id;
}

function artifactByLabel(state, label) {
  return state.artifacts.find((artifact) => artifact.label === label) ?? null;
}

function check(id, source, result, detail = "") {
  return { detail, id, result, source };
}

function recordString(value, label, maximum = 500, pattern = null) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value.includes("\0") ||
    (pattern && !pattern.test(value))
  ) {
    throw new PreflightError("RECORD_INVALID", `${label} is invalid`);
  }
  return value;
}

function recordBoolean(value, label) {
  if (typeof value !== "boolean") throw new PreflightError("RECORD_INVALID", `${label} must be boolean`);
  return value;
}

function recordInteger(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new PreflightError("RECORD_INVALID", `${label} must be a safe integer at least ${minimum}`);
  }
  return value;
}

function recordHash(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (!/^[a-f0-9]{64}$/u.test(value ?? "")) {
    throw new PreflightError("RECORD_INVALID", `${label} must be a lowercase SHA-256 hash`);
  }
  return value;
}

function expectedProbeChecks(report) {
  return [
    check("probe-nonce", "both", report.nonce_matched ? "pass" : "fail", "nonce-bound output"),
    check("non-root-user", "both", report.uid === 65532 ? "pass" : "fail", `uid=${report.uid}`),
    check(
      "target-read-write",
      "both",
      report.target_readable && report.target_writable ? "pass" : "fail",
      "probe target access",
    ),
    check("root-write-blocked", "both", report.root_write_blocked ? "pass" : "fail", "root write attempt"),
    check("tmpfs-write", "probe", report.tmp_writable ? "pass" : "fail", "tmpfs write attempt"),
    check(
      "forbidden-sentinels-absent",
      "probe",
      report.controller_sentinel_absent && report.judge_sentinel_absent ? "pass" : "fail",
      "fixed controller and judge sentinel paths",
    ),
    check(
      "docker-socket-absent",
      "probe",
      report.docker_socket_absent ? "pass" : "fail",
      "standard Docker socket paths",
    ),
    check(
      "workspace-mount-visible",
      "both",
      report.workspace_mount_present ? "pass" : "fail",
      "probe mount table",
    ),
    check(
      "no-nonloopback-interface",
      "probe",
      report.non_loopback_interface_count === 0 ? "pass" : "fail",
      `count=${report.non_loopback_interface_count}`,
    ),
  ];
}

function normalizeFailure(error) {
  const known = error instanceof PreflightError;
  const code = known ? error.code : "PREFLIGHT_FAILED";
  const message = known ? error.message : "preflight failed without a classified public error";
  return {
    code: /^[A-Z][A-Z0-9_]{0,127}$/u.test(code) ? code : "PREFLIGHT_FAILED",
    expected: false,
    message: String(message).slice(0, 500),
  };
}

function unavailableFailure(code) {
  return new Set([
    "ENGINE_UNAVAILABLE",
    "ENGINE_UNSUPPORTED",
    "ENGINE_SHARE_UNAVAILABLE",
    "IMAGE_NOT_AVAILABLE",
    "IMAGE_PULL_FAILED",
    "IMAGE_BUILD_FAILED",
    "IMAGE_RESOLUTION_FAILED",
  ]).has(code);
}

async function removeContainer(state) {
  if (!state.containerId) return true;
  let lastError = null;
  for (const delay of [0, 100, 300]) {
    if (delay > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
    try {
      const removal = await callDocker(state, "cleanup", ["rm", "--force", state.containerId], {
        allowNonZero: true,
      });
      if (removal.exit_code !== 0) throw new Error("docker rm returned nonzero");
      const inspection = await callDocker(state, "cleanup", ["inspect", state.containerId], {
        allowNonZero: true,
      });
      if (inspection.exit_code === 0) throw new Error("container still exists after docker rm");
      return true;
    } catch (error) {
      lastError = error;
    }
  }
  throw new PreflightError("CLEANUP_FAILED", "container could not be removed", { cause: lastError });
}

function assertRecordShape(record) {
  requirePlainObject(record, "record");
  const topLevel = [
    "schema_version",
    "kind",
    "authority",
    "acceptance_effect",
    "evidence_eligible",
    "attempt_id",
    "recorded_at",
    "run_id",
    "mode",
    "capability",
    "failure",
    "claim",
    "engine",
    "image",
    "policy",
    "invocation",
    "target",
    "controller_observed",
    "probe_self_report",
    "checks",
    "cleanup",
    "artifacts",
    "limitations",
  ];
  requireExactKeys(record, topLevel, "record");
  if (
    record.schema_version !== 1 ||
    record.kind !== "executor-isolation-capability-preflight" ||
    record.authority !== "machine-capability-only" ||
    record.acceptance_effect !== null ||
    record.evidence_eligible !== false ||
    record.attempt_id !== null
  ) {
    throw new PreflightError("RECORD_INVALID", "record authority boundary is invalid");
  }
  canonicalTimestamp(record.recorded_at);
  if (!RUN_ID_PATTERN.test(record.run_id ?? "")) throw new PreflightError("RECORD_INVALID", "run_id is invalid");
  if (!new Set(["positive", "negative-control"]).has(record.mode)) {
    throw new PreflightError("RECORD_INVALID", "record mode is invalid");
  }
  if (!new Set(["proven", "failed", "unavailable"]).has(record.capability)) {
    throw new PreflightError("RECORD_INVALID", "record capability is invalid");
  }
  if (record.failure !== null) {
    const failure = requirePlainObject(record.failure, "record.failure");
    requireExactKeys(failure, ["code", "expected", "message"], "record.failure");
    recordString(failure.code, "record.failure.code", 128, /^[A-Z][A-Z0-9_]*$/u);
    recordBoolean(failure.expected, "record.failure.expected");
    recordString(failure.message, "record.failure.message", 500);
  }
  const claim = requirePlainObject(record.claim, "record.claim");
  requireExactKeys(
    claim,
    [
      "scope",
      "statement",
      "per_attempt_isolation",
      "benchmark_eligible",
      "network_policy_enforced",
      "credential_safe_model_execution",
    ],
    "record.claim",
  );
  if (
    claim.scope !== "dated-host-specific-capability" ||
    claim.per_attempt_isolation !== false ||
    claim.benchmark_eligible !== false ||
    claim.network_policy_enforced !== false ||
    claim.credential_safe_model_execution !== false
  ) {
    throw new PreflightError("RECORD_INVALID", "record claim overstates authority");
  }
  recordString(claim.statement, "record.claim.statement", 1000);

  if (record.engine !== null) {
    const engine = requirePlainObject(record.engine, "record.engine");
    requireExactKeys(
      engine,
      [
        "architecture",
        "client_version",
        "executable_sha256",
        "kernel_version",
        "operating_system",
        "os_type",
        "security_options",
        "server_id_sha256",
        "server_version",
      ],
      "record.engine",
    );
    for (const field of [
      "architecture",
      "client_version",
      "kernel_version",
      "operating_system",
      "server_version",
    ]) {
      recordString(engine[field], `record.engine.${field}`, field === "architecture" ? 64 : 256);
    }
    if (engine.os_type !== "linux") throw new PreflightError("RECORD_INVALID", "record.engine.os_type is invalid");
    recordHash(engine.executable_sha256, "record.engine.executable_sha256");
    recordHash(engine.server_id_sha256, "record.engine.server_id_sha256");
    if (!Array.isArray(engine.security_options) || engine.security_options.length > 32) {
      throw new PreflightError("RECORD_INVALID", "record.engine.security_options is invalid");
    }
    engine.security_options.forEach((value) => recordString(value, "engine security option", 256));
  }

  if (record.image !== null) {
    const image = requirePlainObject(record.image, "record.image");
    requireExactKeys(
      image,
      ["base_reference", "dockerfile_sha256", "id", "platform", "probe_sha256", "recipe_sha256"],
      "record.image",
    );
    recordString(image.id, "record.image.id", 71, /^sha256:[a-f0-9]{64}$/u);
    recordString(
      image.base_reference,
      "record.image.base_reference",
      500,
      /^mirror\.gcr\.io\/library\/busybox:1\.37\.0@sha256:[a-f0-9]{64}$/u,
    );
    if (image.platform !== "linux/amd64") throw new PreflightError("RECORD_INVALID", "record image platform is invalid");
    for (const field of ["dockerfile_sha256", "probe_sha256", "recipe_sha256"]) {
      recordHash(image[field], `record.image.${field}`);
    }
    const expectedRecipe = computeRecipe({
      dockerfileSha256: image.dockerfile_sha256,
      probeSha256: image.probe_sha256,
    });
    if (
      expectedRecipe.base_reference !== image.base_reference ||
      expectedRecipe.platform !== image.platform ||
      expectedRecipe.recipe_sha256 !== image.recipe_sha256
    ) {
      throw new PreflightError("RECORD_INVALID", "record image recipe is internally inconsistent");
    }
  }

  const policy = requirePlainObject(record.policy, "record.policy");
  requireExactKeys(
    policy,
    [
      "cap_drop_all",
      "entrypoint",
      "id",
      "max_stderr_bytes",
      "max_stdout_bytes",
      "memory_bytes",
      "nano_cpus",
      "network_mode",
      "no_new_privileges",
      "pids_limit",
      "read_only_root",
      "runtime",
      "single_target_mount",
      "timeout_ms",
      "tmpfs_bytes",
      "tmpfs_path",
      "user",
      "workdir",
    ],
    "record.policy",
  );
  if (serializeCanonicalJson(policy) !== serializeCanonicalJson(publicPolicy())) {
    throw new PreflightError("RECORD_INVALID", "record policy differs from the registered v1 policy");
  }

  const invocation = requirePlainObject(record.invocation, "record.invocation");
  requireExactKeys(
    invocation,
    ["container_id", "create_argv_redacted", "create_argv_sha256", "started"],
    "record.invocation",
  );
  if (!Array.isArray(invocation.create_argv_redacted) || invocation.create_argv_redacted.length > 128) {
    throw new PreflightError("RECORD_INVALID", "record invocation argv is invalid");
  }
  invocation.create_argv_redacted.forEach((value) => recordString(value, "record invocation argument", 1000));
  recordHash(invocation.create_argv_sha256, "record.invocation.create_argv_sha256", true);
  if (invocation.container_id !== null) {
    recordString(invocation.container_id, "record.invocation.container_id", 64, CONTAINER_ID_PATTERN);
  }
  recordBoolean(invocation.started, "record.invocation.started");
  if (invocation.create_argv_redacted.some((value) => /[A-Za-z]:\\|\/Users\/|\/home\//u.test(value))) {
    throw new PreflightError("RECORD_INVALID", "record invocation leaks an absolute user path");
  }

  const target = requirePlainObject(record.target, "record.target");
  requireExactKeys(
    target,
    ["artifact_verified", "initial_entries", "path_sha256", "post_entries", "provenance"],
    "record.target",
  );
  if (target.provenance !== "controller-created-empty-directory") {
    throw new PreflightError("RECORD_INVALID", "record target provenance is invalid");
  }
  recordBoolean(target.artifact_verified, "record.target.artifact_verified");
  recordInteger(target.initial_entries, "record.target.initial_entries");
  recordInteger(target.post_entries, "record.target.post_entries");
  recordHash(target.path_sha256, "record.target.path_sha256", true);

  const observed = requirePlainObject(record.controller_observed, "record.controller_observed");
  requireExactKeys(
    observed,
    [
      "exit_code",
      "image_verified",
      "post_exit_inspect_verified",
      "pre_start_inspect_verified",
      "signal",
      "stderr_sha256",
      "stdout_sha256",
      "timed_out",
    ],
    "record.controller_observed",
  );
  for (const field of ["image_verified", "post_exit_inspect_verified", "pre_start_inspect_verified", "timed_out"]) {
    recordBoolean(observed[field], `record.controller_observed.${field}`);
  }
  if (observed.exit_code !== null) recordInteger(observed.exit_code, "record.controller_observed.exit_code");
  if (observed.signal !== null) recordString(observed.signal, "record.controller_observed.signal", 128);
  recordHash(observed.stdout_sha256, "record.controller_observed.stdout_sha256", true);
  recordHash(observed.stderr_sha256, "record.controller_observed.stderr_sha256", true);

  if (record.probe_self_report !== null) {
    const report = requirePlainObject(record.probe_self_report, "record.probe_self_report");
    requireExactKeys(
      report,
      [
        "controller_sentinel_absent",
        "docker_socket_absent",
        "judge_sentinel_absent",
        "non_loopback_interface_count",
        "nonce_matched",
        "root_write_blocked",
        "target_readable",
        "target_writable",
        "tmp_writable",
        "uid",
        "valid",
        "workspace_mount_present",
      ],
      "record.probe_self_report",
    );
    for (const field of [
      "controller_sentinel_absent",
      "docker_socket_absent",
      "judge_sentinel_absent",
      "nonce_matched",
      "root_write_blocked",
      "target_readable",
      "target_writable",
      "tmp_writable",
      "valid",
      "workspace_mount_present",
    ]) {
      recordBoolean(report[field], `record.probe_self_report.${field}`);
    }
    recordInteger(report.uid, "record.probe_self_report.uid");
    recordInteger(
      report.non_loopback_interface_count,
      "record.probe_self_report.non_loopback_interface_count",
    );
  }
  if (!Array.isArray(record.checks) || record.checks.length > 64) {
    throw new PreflightError("RECORD_INVALID", "record checks are invalid");
  }
  for (const item of record.checks) {
    requireExactKeys(requirePlainObject(item, "record check"), ["id", "source", "result", "detail"], "record check");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(item.id ?? "")) {
      throw new PreflightError("RECORD_INVALID", "record check id is invalid");
    }
    if (!new Set(["controller", "probe", "both"]).has(item.source)) {
      throw new PreflightError("RECORD_INVALID", "record check source is invalid");
    }
    if (!new Set(["pass", "fail", "unavailable"]).has(item.result)) {
      throw new PreflightError("RECORD_INVALID", "record check result is invalid");
    }
    if (typeof item.detail !== "string" || item.detail.length > 500 || item.detail.includes("\0")) {
      throw new PreflightError("RECORD_INVALID", "record check detail is invalid");
    }
  }
  if (!Array.isArray(record.artifacts) || record.artifacts.length > PREFLIGHT_POLICY.max_artifact_count) {
    throw new PreflightError("RECORD_INVALID", "record artifacts are invalid");
  }
  const artifactLabels = new Set();
  const artifactPaths = new Set();
  for (const artifact of record.artifacts) {
    requireExactKeys(
      requirePlainObject(artifact, "record artifact"),
      ["label", "path", "bytes", "sha256", "sensitive"],
      "record artifact",
    );
    if (!PORTABLE_ARTIFACT_PATTERN.test(artifact.path ?? "")) {
      throw new PreflightError("RECORD_INVALID", "record artifact path is invalid");
    }
    recordString(artifact.label, "record artifact label", 128, /^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
    if (artifactLabels.has(artifact.label) || artifactPaths.has(artifact.path)) {
      throw new PreflightError("RECORD_INVALID", "record artifact labels and paths must be unique");
    }
    artifactLabels.add(artifact.label);
    artifactPaths.add(artifact.path);
    if (!Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0) {
      throw new PreflightError("RECORD_INVALID", "record artifact byte count is invalid");
    }
    recordHash(artifact.sha256, "record artifact hash");
    if (typeof artifact.sensitive !== "boolean") {
      throw new PreflightError("RECORD_INVALID", "record artifact sensitivity flag is invalid");
    }
  }
  const cleanup = requirePlainObject(record.cleanup, "record.cleanup");
  requireExactKeys(
    cleanup,
    ["container_removed", "errors", "keep_requested", "orphan_container_id", "target_removed"],
    "record.cleanup",
  );
  if (
    typeof cleanup.keep_requested !== "boolean" ||
    typeof cleanup.container_removed !== "boolean" ||
    typeof cleanup.target_removed !== "boolean" ||
    !Array.isArray(cleanup.errors)
  ) {
    throw new PreflightError("RECORD_INVALID", "record cleanup is invalid");
  }
  if (cleanup.errors.length > 16) throw new PreflightError("RECORD_INVALID", "record cleanup errors are invalid");
  cleanup.errors.forEach((value) => recordString(value, "record cleanup error", 500));
  if (cleanup.orphan_container_id !== null) {
    recordString(cleanup.orphan_container_id, "record cleanup orphan", 64, CONTAINER_ID_PATTERN);
  }
  if (cleanup.container_removed && cleanup.orphan_container_id !== null) {
    throw new PreflightError("RECORD_INVALID", "removed container cannot remain an orphan");
  }
  if (record.capability === "proven") {
    if (
      record.mode !== "positive" ||
      record.failure !== null ||
      record.engine === null ||
      record.image === null ||
      record.probe_self_report === null ||
      record.controller_observed.image_verified !== true ||
      record.controller_observed.pre_start_inspect_verified !== true ||
      record.controller_observed.post_exit_inspect_verified !== true ||
      record.target.artifact_verified !== true ||
      record.invocation.started !== true ||
      cleanup.keep_requested !== false ||
      cleanup.container_removed !== true ||
      cleanup.target_removed !== true ||
      record.checks.some((item) => item.result !== "pass")
    ) {
      throw new PreflightError("RECORD_INVALID", "proven capability lacks complete controller evidence");
    }
  }
  if (record.mode === "negative-control" && record.capability === "proven") {
    throw new PreflightError("RECORD_INVALID", "negative control cannot prove capability");
  }
  if (
    !Array.isArray(record.limitations) ||
    serializeCanonicalJson(record.limitations) !== serializeCanonicalJson([...PREFLIGHT_LIMITATIONS])
  ) {
    throw new PreflightError("RECORD_INVALID", "record limitations are incomplete");
  }
  if (
    record.capability === "unavailable" &&
    (!record.failure || !unavailableFailure(record.failure.code) || invocation.started)
  ) {
    throw new PreflightError("RECORD_INVALID", "unavailable capability has inconsistent failure state");
  }
  if (
    record.mode === "negative-control" &&
    record.failure?.code === "NEGATIVE_CONTROL_REJECTED" &&
    (record.failure.expected !== true || invocation.started)
  ) {
    throw new PreflightError("RECORD_INVALID", "negative-control rejection has inconsistent state");
  }
  const stdoutArtifact = record.artifacts.find((artifact) => artifact.label === "probe-stdout") ?? null;
  const stderrArtifact = record.artifacts.find((artifact) => artifact.label === "probe-stderr") ?? null;
  if ((stdoutArtifact?.sha256 ?? null) !== observed.stdout_sha256) {
    throw new PreflightError("RECORD_INVALID", "controller stdout hash does not match its artifact");
  }
  if ((stderrArtifact?.sha256 ?? null) !== observed.stderr_sha256) {
    throw new PreflightError("RECORD_INVALID", "controller stderr hash does not match its artifact");
  }
  const forbidden = new Set(["accepted_task", "judge", "manifest_isolation", "executor_read_barrier_enforced"]);
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!isPlainObject(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (forbidden.has(key)) throw new PreflightError("RECORD_INVALID", `record contains forbidden field ${key}`);
      walk(child);
    }
  };
  walk(record);
  return record;
}

async function writeRecord(runDirectory, record) {
  assertRecordShape(record);
  const bytes = Buffer.from(serializeCanonicalJson(record));
  if (bytes.length > PREFLIGHT_POLICY.max_record_bytes) {
    throw new PreflightError("RECORD_WRITE_ERROR", "preflight record exceeded its byte bound");
  }
  const digest = sha256(bytes);
  await writeFile(join(runDirectory, RECORD_NAME), bytes, { flag: "wx", mode: 0o600 });
  await writeFile(join(runDirectory, RECORD_HASH_NAME), `${digest}  ${RECORD_NAME}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return { bytes: bytes.length, sha256: digest };
}

async function verifyArtifact(directory, artifact) {
  if (!PORTABLE_ARTIFACT_PATTERN.test(artifact.path ?? "")) {
    throw new PreflightError("RECORD_INVALID", "artifact path is not portable");
  }
  const path = resolve(directory, ...artifact.path.split("/"));
  if (!inside(directory, path)) throw new PreflightError("RECORD_INVALID", "artifact escapes record directory");
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) {
    throw new PreflightError("RECORD_INVALID", "artifact is not a single-link ordinary file");
  }
  if (metadata.size !== artifact.bytes) throw new PreflightError("RECORD_INVALID", "artifact byte count changed");
  if ((await hashFileSha256(path)) !== artifact.sha256) {
    throw new PreflightError("RECORD_INVALID", "artifact hash changed");
  }
}

export async function verifyPreflightRecord({ directory }) {
  const root = await requireOrdinaryDirectory(directory, "record directory");
  const recordFile = await requireOrdinaryFile(join(root, RECORD_NAME), root, RECORD_NAME);
  const hashFile = await requireOrdinaryFile(join(root, RECORD_HASH_NAME), root, RECORD_HASH_NAME);
  if (recordFile.metadata.size > PREFLIGHT_POLICY.max_record_bytes || hashFile.metadata.size > 256) {
    throw new PreflightError("RECORD_INVALID", "record files exceed their byte bounds");
  }
  const [recordBytes, hashBytes] = await Promise.all([readFile(recordFile.path), readFile(hashFile.path)]);
  let record;
  try {
    record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(recordBytes));
  } catch (error) {
    throw new PreflightError("RECORD_INVALID", "preflight record is not valid UTF-8 JSON", { cause: error });
  }
  assertRecordShape(record);
  if (basename(root) !== record.run_id) {
    throw new PreflightError("RECORD_INVALID", "record directory name does not match run_id");
  }
  if (!Buffer.from(serializeCanonicalJson(record)).equals(recordBytes)) {
    throw new PreflightError("RECORD_INVALID", "preflight record is not canonical JSON");
  }
  const observedHash = sha256(recordBytes);
  if (hashBytes.toString("utf8") !== `${observedHash}  ${RECORD_NAME}\n`) {
    throw new PreflightError("RECORD_INVALID", "detached preflight hash is invalid");
  }
  const rootEntries = (await readdir(root, { withFileTypes: true })).sort((left, right) =>
    left.name.localeCompare(right.name),
  );
  if (
    JSON.stringify(rootEntries.map((entry) => entry.name)) !==
      JSON.stringify([RECORD_NAME, RECORD_HASH_NAME, "raw"].sort()) ||
    rootEntries.find((entry) => entry.name === "raw")?.isDirectory() !== true
  ) {
    throw new PreflightError("RECORD_INVALID", "record directory contains an unexpected entry set");
  }
  const rawRoot = await requireOrdinaryDirectory(join(root, "raw"), "record raw directory");
  const rawEntries = (await readdir(rawRoot, { withFileTypes: true })).sort((left, right) =>
    left.name.localeCompare(right.name),
  );
  const expectedRawNames = record.artifacts.map((artifact) => basename(artifact.path)).sort();
  if (
    rawEntries.some((entry) => !entry.isFile() || entry.isSymbolicLink()) ||
    JSON.stringify(rawEntries.map((entry) => entry.name)) !== JSON.stringify(expectedRawNames)
  ) {
    throw new PreflightError("RECORD_INVALID", "raw artifact directory contains an unexpected entry set");
  }
  await Promise.all(record.artifacts.map((artifact) => verifyArtifact(root, artifact)));
  return {
    acceptance_effect: null,
    authority: "machine-capability-only",
    capability: record.capability,
    evidence_eligible: false,
    kind: "executor-isolation-capability-verification",
    mode: record.mode,
    record_sha256: observedHash,
    run_id: record.run_id,
    valid: true,
  };
}

function claimStatement(capability) {
  if (capability === "proven") {
    return "On the recorded Docker engine and host state, the inspected container matched the offline target-only preflight policy and controller observations agreed with the nonce-bound probe.";
  }
  if (capability === "unavailable") {
    return "The local environment did not produce live executor-isolation capability evidence.";
  }
  return "The live executor-isolation capability preflight did not satisfy its complete policy.";
}

function createRecord(state, recordedAt) {
  const allPositive =
    state.mode === "positive" &&
    state.failure === null &&
    state.engine !== null &&
    state.image !== null &&
    state.imageVerified &&
    state.preInspectVerified &&
    state.postInspectVerified &&
    state.started &&
    state.probeReport !== null &&
    state.artifactVerified &&
    state.checks.every((item) => item.result === "pass") &&
    state.cleanup.container_removed &&
    state.cleanup.target_removed &&
    !state.cleanup.keep_requested &&
    state.cleanup.errors.length === 0;
  let capability = allPositive ? "proven" : "failed";
  if (state.failure && unavailableFailure(state.failure.code)) capability = "unavailable";
  if (state.mode === "negative-control") capability = "failed";
  return {
    acceptance_effect: null,
    artifacts: state.artifacts,
    attempt_id: null,
    authority: "machine-capability-only",
    capability,
    checks: state.checks,
    claim: {
      benchmark_eligible: false,
      credential_safe_model_execution: false,
      network_policy_enforced: false,
      per_attempt_isolation: false,
      scope: "dated-host-specific-capability",
      statement: claimStatement(capability),
    },
    cleanup: state.cleanup,
    controller_observed: {
      exit_code: state.exitCode,
      image_verified: state.imageVerified,
      post_exit_inspect_verified: state.postInspectVerified,
      pre_start_inspect_verified: state.preInspectVerified,
      signal: state.signal,
      stderr_sha256: artifactByLabel(state, "probe-stderr")?.sha256 ?? null,
      stdout_sha256: artifactByLabel(state, "probe-stdout")?.sha256 ?? null,
      timed_out: state.timedOut,
    },
    engine: state.engine,
    evidence_eligible: false,
    failure: state.failure,
    image: state.image,
    invocation: {
      container_id: state.containerId,
      create_argv_redacted: state.createArgumentsRedacted,
      create_argv_sha256: state.createArgumentsSha256,
      started: state.started,
    },
    kind: "executor-isolation-capability-preflight",
    limitations: [...PREFLIGHT_LIMITATIONS],
    mode: state.mode,
    policy: publicPolicy(),
    probe_self_report: state.probeReport,
    recorded_at: recordedAt,
    run_id: state.runId,
    schema_version: 1,
    target: {
      artifact_verified: state.artifactVerified,
      initial_entries: state.initialTargetEntries,
      path_sha256: state.targetPath ? domainHash("target-path", state.targetPath) : null,
      post_entries: state.postTargetEntries,
      provenance: "controller-created-empty-directory",
    },
  };
}

export function buildPreflightPlan({ dockerfileSha256, probeSha256 }) {
  const recipe = computeRecipe({ dockerfileSha256, probeSha256 });
  const sample = buildCreateArguments({
    imageId: `sha256:${"0".repeat(64)}`,
    targetPath: resolve(`${sep}TARGET`),
    containerName: "brain-preflight-000000000000",
    runId: "preflight-20000101T000000Z-000000000000",
    nonce: "0".repeat(64),
    mode: "positive",
  });
  return {
    acceptance_effect: null,
    authority: "design-time-policy-only",
    create_argv_template: redactCreateArguments(sample, {
      targetPath: resolve(`${sep}TARGET`),
      nonce: "0".repeat(64),
      containerName: "brain-preflight-000000000000",
    }),
    evidence_eligible: false,
    kind: "executor-isolation-preflight-plan",
    limitations: [...PREFLIGHT_LIMITATIONS],
    policy: publicPolicy(),
    recipe,
  };
}

export async function loadPreflightPlan({ brainRoot }) {
  const root = await requireOrdinaryDirectory(brainRoot, "brainRoot");
  const assets = await loadAssets(root);
  return buildPreflightPlan({
    dockerfileSha256: assets.recipe.dockerfile_sha256,
    probeSha256: assets.recipe.probe_sha256,
  });
}

export async function runIsolationPreflight({
  brainRoot,
  mode = "positive",
  pullBase = false,
  keep = false,
  dockerExecutable = null,
  recordsRoot = null,
  workspaceRoot = null,
  environment = process.env,
  dockerCall = defaultDockerCall,
  clock = () => new Date(),
  randomBytes = nodeRandomBytes,
} = {}) {
  if (!new Set(["positive", "negative-control"]).has(mode)) {
    throw new PreflightError("INVALID_ARGUMENT", "mode must be positive or negative-control");
  }
  if (typeof pullBase !== "boolean" || typeof keep !== "boolean") {
    throw new PreflightError("INVALID_ARGUMENT", "pullBase and keep must be boolean");
  }
  const canonicalBrainRoot = await requireOrdinaryDirectory(brainRoot, "brainRoot");
  const effectiveRecordsRoot = recordsRoot ?? join(canonicalBrainRoot, ".derived", "preflight", "records");
  const effectiveWorkspaceRoot = workspaceRoot ?? join(tmpdir(), "ai-dev-brain-preflight");
  const date = clock();
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new PreflightError("INVALID_ARGUMENT", "clock must return a valid Date");
  }
  const runEntropy = Buffer.from(randomBytes(6));
  const nonce = Buffer.from(randomBytes(32)).toString("hex");
  if (runEntropy.length !== 6 || !/^[a-f0-9]{64}$/u.test(nonce)) {
    throw new PreflightError("INVALID_ARGUMENT", "randomBytes returned an invalid result");
  }
  const runId = createRunId(date, runEntropy);
  const createdRun = await createRunDirectory(effectiveRecordsRoot, runId);
  const state = {
    artifacts: [],
    artifactVerified: false,
    brainRoot: canonicalBrainRoot,
    checks: [],
    cleanup: {
      container_removed: true,
      errors: [],
      keep_requested: keep,
      orphan_container_id: null,
      target_removed: false,
    },
    containerId: null,
    createArgumentsRedacted: [],
    createArgumentsSha256: null,
    dockerCall,
    dockerEnvironment: createDockerEnvironment(environment),
    dockerExecutable: null,
    engine: null,
    exitCode: null,
    failure: null,
    image: null,
    imageVerified: false,
    initialTargetEntries: 0,
    mode,
    postInspectVerified: false,
    postTargetEntries: 0,
    preInspectVerified: false,
    probeReport: null,
    recordsRoot: createdRun.recordsRoot,
    runDirectory: createdRun.directory,
    runId,
    signal: null,
    started: false,
    targetPath: null,
    timedOut: false,
    workspaceRoot: null,
  };

  try {
    const target = await createFreshTarget({
      workspaceRoot: effectiveWorkspaceRoot,
      protectedRoots: [canonicalBrainRoot, createdRun.recordsRoot],
    });
    state.targetPath = target.path;
    state.workspaceRoot = target.workspace;
    state.initialTargetEntries = target.initialEntries;
    state.checks.push(check("controller-created-empty-target", "controller", "pass", "fresh empty target"));

    state.dockerExecutable = await resolveDockerExecutable({ executable: dockerExecutable, environment });
    const executableSha256 = await hashFileSha256(state.dockerExecutable);
    const version = await callDocker(state, "version", ["version", "--format", "{{json .}}"]);
    const info = await callDocker(state, "info", ["info", "--format", "{{json .}}"]);
    await writeArtifact(state, "engine-version", "engine-version.json", version.stdout);
    await writeArtifact(state, "engine-info", "engine-info.json", info.stdout);
    state.engine = normalizeEngineFacts({
      versionBytes: version.stdout,
      infoBytes: info.stdout,
      executableSha256,
    });
    state.checks.push(check("engine-available", "controller", "pass", "Linux Docker server observed"));

    const assets = await loadAssets(canonicalBrainRoot);
    let baseInspection = await callDocker(
      state,
      "base-inspect",
      ["image", "inspect", PREFLIGHT_POLICY.base_image],
      { allowNonZero: true },
    );
    if (baseInspection.exit_code !== 0) {
      if (!pullBase) {
        throw new PreflightError(
          "IMAGE_NOT_AVAILABLE",
          "digest-pinned base image is absent; rerun with --pull-base to fetch it explicitly",
        );
      }
      const pulled = await callDocker(state, "pull", buildPullArguments(), { timeoutMs: 180_000 });
      if (pulled.exit_code !== 0) throw new PreflightError("IMAGE_PULL_FAILED", "base image pull failed");
      baseInspection = await callDocker(state, "base-inspect", ["image", "inspect", PREFLIGHT_POLICY.base_image]);
    }
    parseImageIdOnly(baseInspection.stdout, "base image inspection");

    const build = await callDocker(
      state,
      "build",
      buildImageArguments({ contextPath: assets.root, recipe: assets.recipe }),
      { timeoutMs: 180_000 },
    );
    if (build.exit_code !== 0) throw new PreflightError("IMAGE_BUILD_FAILED", "probe image build failed");
    const imageInspection = await callDocker(state, "image-inspect", ["image", "inspect", assets.recipe.tag]);
    const imageArtifact = await writeArtifact(state, "image-inspect", "image-inspect.json", imageInspection.stdout);
    const resolvedImageId = parseImageIdOnly(imageInspection.stdout, "probe image inspection");
    verifyImageInspect(imageInspection.stdout, { expectedImageId: resolvedImageId, recipe: assets.recipe });
    state.imageVerified = true;
    state.image = {
      base_reference: assets.recipe.base_reference,
      dockerfile_sha256: assets.recipe.dockerfile_sha256,
      id: resolvedImageId,
      platform: assets.recipe.platform,
      probe_sha256: assets.recipe.probe_sha256,
      recipe_sha256: assets.recipe.recipe_sha256,
    };
    state.checks.push(
      check("image-identity", "controller", "pass", `image-inspect=${imageArtifact.sha256}`),
    );

    const containerName = `brain-preflight-${runId.slice(-12)}`;
    const createArguments = buildCreateArguments({
      imageId: resolvedImageId,
      targetPath: state.targetPath,
      containerName,
      runId,
      nonce,
      mode,
    });
    state.createArgumentsSha256 = hashArguments(createArguments);
    state.createArgumentsRedacted = redactCreateArguments(createArguments, {
      targetPath: state.targetPath,
      nonce,
      containerName,
    });
    const beforeCreate = await scanTargetTree(state.targetPath, { requireEmpty: true });
    if (beforeCreate.entries !== 0) throw new PreflightError("TARGET_NOT_EMPTY", "target changed before create");
    const created = await callDocker(state, "create", createArguments);
    state.containerId = parseContainerId(created.stdout);
    state.cleanup.container_removed = false;

    const preInspect = await callDocker(state, "inspect", ["inspect", state.containerId]);
    await writeArtifact(state, "inspect-pre-start", "inspect-pre-start.json", preInspect.stdout);
    try {
      verifyContainerInspect(preInspect.stdout, {
        containerId: state.containerId,
        imageId: resolvedImageId,
        mode,
        nonce,
        runId,
        targetPath: state.targetPath,
      });
      state.preInspectVerified = true;
    } catch (error) {
      if (mode === "negative-control" && error instanceof PreflightError && error.code === "CREATE_MISMATCH") {
        state.failure = {
          code: "NEGATIVE_CONTROL_REJECTED",
          expected: true,
          message: error.message.slice(0, 500),
        };
        state.checks.push(
          check("negative-control-rejected", "controller", "pass", "extra mount rejected before start"),
        );
      } else {
        throw error;
      }
    }

    if (mode === "negative-control") {
      if (state.failure === null) {
        throw new PreflightError(
          "NEGATIVE_CONTROL_NOT_DETECTED",
          "injected extra mount was not rejected before container start",
        );
      }
    } else {
      state.checks.push(
        check("pre-start-policy", "controller", "pass", "create-inspect-before-start matched policy"),
      );
      const started = await callDocker(state, "start", ["start", "--attach", state.containerId], {
        allowNonZero: true,
      });
      state.started = true;
      state.exitCode = started.exit_code;
      state.signal = started.signal;
      await writeArtifact(state, "probe-stdout", "probe-stdout.json", started.stdout);
      await writeArtifact(state, "probe-stderr", "probe-stderr.txt", started.stderr);
      if (started.exit_code !== 0) {
        throw new PreflightError("PROBE_FAILED", `probe exited with ${String(started.exit_code)}`);
      }
      state.probeReport = parseProbeSelfReport(started.stdout, nonce);
      state.checks.push(...expectedProbeChecks(state.probeReport));

      const postTarget = await scanTargetTree(state.targetPath);
      state.postTargetEntries = postTarget.entries;
      if (postTarget.entries !== 1 || postTarget.files[0]?.name !== "preflight-artifact.txt") {
        throw new PreflightError("TARGET_ARTIFACT_INVALID", "probe target artifact set is invalid");
      }
      const artifactBytes = await readFile(postTarget.files[0].path);
      if (!artifactBytes.equals(Buffer.from(`nonce=${nonce}\n`))) {
        throw new PreflightError("TARGET_ARTIFACT_INVALID", "probe target artifact is not nonce-bound");
      }
      state.artifactVerified = true;
      state.checks.push(check("target-artifact", "both", "pass", `sha256=${sha256(artifactBytes)}`));

      const postInspect = await callDocker(state, "inspect", ["inspect", state.containerId]);
      await writeArtifact(state, "inspect-post-exit", "inspect-post-exit.json", postInspect.stdout);
      verifyContainerInspect(
        postInspect.stdout,
        {
          containerId: state.containerId,
          imageId: resolvedImageId,
          mode,
          nonce,
          runId,
          targetPath: state.targetPath,
        },
        { requireExited: true },
      );
      state.postInspectVerified = true;
      state.checks.push(check("post-exit-policy", "controller", "pass", "post-exit inspect matched policy"));
      if (state.checks.some((item) => item.result === "fail")) {
        throw new PreflightError(
          "PROBE_POLICY_MISMATCH",
          "one or more nonce-bound probe checks did not match the registered policy",
        );
      }
    }
  } catch (error) {
    if (error instanceof PreflightError && error.code === "PROBE_TIMEOUT") state.timedOut = true;
    if (state.failure === null) state.failure = normalizeFailure(error);
    state.checks.push(
      check(
        `failure-${state.failure.code.toLowerCase().replaceAll("_", "-")}`,
        "controller",
        unavailableFailure(state.failure.code) ? "unavailable" : "fail",
        state.failure.message,
      ),
    );
    const stdout = error?.details?.stdout;
    const stderr = error?.details?.stderr;
    if (stdout?.length && !artifactByLabel(state, "failure-stdout")) {
      await writeArtifact(state, "failure-stdout", "failure-stdout.bin", stdout);
    }
    if (stderr?.length && !artifactByLabel(state, "failure-stderr")) {
      await writeArtifact(state, "failure-stderr", "failure-stderr.bin", stderr);
    }
  } finally {
    if (keep) {
      state.cleanup.container_removed = state.containerId === null;
      state.cleanup.target_removed = state.targetPath === null;
      state.cleanup.errors.push("debug keep requested; live resources were intentionally retained");
      state.cleanup.orphan_container_id = state.containerId;
      if (state.failure === null) {
        state.failure = {
          code: "KEEP_REQUESTED",
          expected: false,
          message: "debug keep prevents a proven capability result",
        };
      }
    } else {
      if (state.containerId) {
        try {
          await removeContainer(state);
          state.cleanup.container_removed = true;
        } catch (error) {
          state.cleanup.container_removed = false;
          state.cleanup.orphan_container_id = state.containerId;
          state.cleanup.errors.push("container cleanup failed");
          if (state.failure === null || state.failure.expected) state.failure = normalizeFailure(error);
        }
      }
      if (state.targetPath && state.workspaceRoot) {
        try {
          await safelyRemoveTarget(state.targetPath, state.workspaceRoot);
          state.cleanup.target_removed = true;
        } catch (error) {
          state.cleanup.target_removed = false;
          state.cleanup.errors.push("target cleanup failed");
          if (state.failure === null || state.failure.expected) state.failure = normalizeFailure(error);
        }
      }
    }
  }

  if (state.cleanup.container_removed && state.cleanup.target_removed && state.cleanup.errors.length === 0) {
    state.checks.push(check("cleanup", "controller", "pass", "container and target removed"));
  } else {
    state.checks.push(check("cleanup", "controller", "fail", state.cleanup.errors.join("; ")));
  }
  const record = createRecord(state, date.toISOString());
  const written = await writeRecord(state.runDirectory, record);
  const verification = await verifyPreflightRecord({ directory: state.runDirectory });
  return {
    directory: state.runDirectory,
    record,
    record_bytes: written.bytes,
    record_sha256: written.sha256,
    verification,
  };
}
