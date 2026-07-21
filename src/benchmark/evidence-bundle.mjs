import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { hashFileSha256 } from "./codex-adapter.mjs";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function requireString(value, label) {
  if (typeof value !== "string" || value.trim() === "" || value.includes("\0")) {
    throw new TypeError(`${label} must be a non-empty NUL-free string`);
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative safe integer`);
  }
}

function requireInside(root, candidate, label) {
  const relativePath = relative(root, candidate);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new TypeError(`${label} must remain inside ${root}`);
  }
}

async function requireDirectory(path, label) {
  requireString(path, label);
  if (!isAbsolute(path)) throw new TypeError(`${label} must be absolute`);
  const resolved = await realpath(resolve(path));
  if (!(await stat(resolved)).isDirectory()) throw new TypeError(`${label} must be a directory`);
  return resolved;
}

async function requireContainedDirectory(path, root, label) {
  const resolvedRoot = await requireDirectory(root, `${label} root`);
  const resolvedPath = await requireDirectory(path, label);
  requireInside(resolvedRoot, resolvedPath, label);
  return { path: resolvedPath, root: resolvedRoot };
}

async function resolveNewDirectory(path, root, label) {
  requireString(path, label);
  if (!isAbsolute(path)) throw new TypeError(`${label} must be absolute`);
  const resolvedRoot = await requireDirectory(root, `${label} root`);
  const parent = await requireDirectory(dirname(resolve(path)), `${label} parent`);
  const target = resolve(parent, basename(path));
  requireInside(resolvedRoot, target, label);
  try {
    await stat(target);
  } catch (error) {
    if (error.code === "ENOENT") return target;
    throw error;
  }
  throw new TypeError(`${label} must not already exist`);
}

function canonicalize(value, path = "$") {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path} contains a non-finite number`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => canonicalize(item, `${path}[${index}]`));
  if (typeof value !== "object") throw new TypeError(`${path} is not JSON-serializable`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${path} must contain only plain JSON objects`);
  }
  const normalized = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (value[key] === undefined) throw new TypeError(`${path}.${key} is undefined`);
    normalized[key] = canonicalize(value[key], `${path}.${key}`);
  }
  return normalized;
}

export function serializeCanonicalJson(value) {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function toPortablePath(path) {
  return path.replaceAll("\\", "/");
}

async function verifyArtifact(artifact, evidenceDirectory, label) {
  if (!artifact || typeof artifact !== "object") throw new TypeError(`${label} is required`);
  requireString(artifact.path, `${label}.path`);
  if (!isAbsolute(artifact.path)) throw new TypeError(`${label}.path must be absolute before bundling`);
  if (!Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0) {
    throw new TypeError(`${label}.bytes must be a non-negative safe integer`);
  }
  if (!SHA256_PATTERN.test(artifact.sha256)) {
    throw new TypeError(`${label}.sha256 must be a lowercase SHA-256 hash`);
  }

  const resolvedPath = await realpath(resolve(artifact.path));
  requireInside(evidenceDirectory, resolvedPath, `${label}.path`);
  const information = await stat(resolvedPath);
  if (!information.isFile()) throw new TypeError(`${label}.path must be a file`);
  if (information.size !== artifact.bytes) {
    throw new Error(`${label} byte count mismatch: expected ${artifact.bytes}, observed ${information.size}`);
  }
  const observedHash = await hashFileSha256(resolvedPath);
  if (observedHash !== artifact.sha256) {
    throw new Error(`${label} hash mismatch: expected ${artifact.sha256}, observed ${observedHash}`);
  }
  return {
    path: toPortablePath(relative(evidenceDirectory, resolvedPath)),
    bytes: information.size,
    sha256: observedHash,
  };
}

function validateAttemptMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") throw new TypeError("metadata is required");
  for (const field of ["attempt_id", "benchmark_id", "task_id"]) {
    if (!ID_PATTERN.test(metadata[field] ?? "")) {
      throw new TypeError(`metadata.${field} must be a portable identifier`);
    }
  }
  if (!new Set(["A", "B"]).has(metadata.condition)) {
    throw new TypeError("metadata.condition must be A or B");
  }
  if (!Number.isSafeInteger(metadata.repetition) || metadata.repetition < 1) {
    throw new TypeError("metadata.repetition must be a positive safe integer");
  }
  if (!COMMIT_PATTERN.test(metadata.base_commit ?? "")) {
    throw new TypeError("metadata.base_commit must be a full Git object ID");
  }
  if (typeof metadata.evidence_eligible !== "boolean") {
    throw new TypeError("metadata.evidence_eligible must be boolean");
  }
  requireString(metadata.recorded_at, "metadata.recorded_at");
  if (new Date(metadata.recorded_at).toISOString() !== metadata.recorded_at) {
    throw new TypeError("metadata.recorded_at must be a canonical ISO-8601 timestamp");
  }
}

function selectExecutionEvidence(result, rawJsonl) {
  validateExecutionEvidence(result, "executionResult");
  return {
    status: result.status,
    exit_code: result.exit_code,
    signal: result.signal,
    thread_id: result.thread_id,
    terminal_event: result.terminal_event,
    event_count: result.event_count,
    event_counts: result.event_counts,
    unknown_event_types: result.unknown_event_types,
    error_events: result.error_events,
    usage: result.usage ?? null,
    usage_unknown_fields: result.usage_unknown_fields,
    usage_anomalies: result.usage_anomalies,
    duration_ms: result.duration_ms,
    stderr: result.stderr,
    stderr_truncated: result.stderr_truncated,
    termination_forced: result.termination_forced,
    executor_result: result.executor_result,
    invocation: result.invocation,
    raw_jsonl: rawJsonl,
  };
}

function validateExecutionEvidence(result, label) {
  if (!isPlainObject(result)) throw new TypeError(`${label} must be an object`);
  if (!new Set(["completed", "failed", "timed_out"]).has(result.status)) {
    throw new TypeError(`${label}.status is invalid`);
  }
  if (result.exit_code !== null && !Number.isInteger(result.exit_code)) {
    throw new TypeError(`${label}.exit_code must be an integer or null`);
  }
  for (const field of ["signal", "thread_id", "terminal_event"]) {
    if (result[field] !== null && typeof result[field] !== "string") {
      throw new TypeError(`${label}.${field} must be a string or null`);
    }
  }
  requireNonNegativeInteger(result.event_count, `${label}.event_count`);
  requireNonNegativeInteger(result.duration_ms, `${label}.duration_ms`);
  if (!isPlainObject(result.event_counts)) throw new TypeError(`${label}.event_counts must be an object`);
  for (const [eventType, count] of Object.entries(result.event_counts)) {
    requireString(eventType, `${label}.event_counts key`);
    requireNonNegativeInteger(count, `${label}.event_counts.${eventType}`);
  }
  for (const field of [
    "unknown_event_types",
    "error_events",
    "usage_unknown_fields",
    "usage_anomalies",
  ]) {
    if (!Array.isArray(result[field])) throw new TypeError(`${label}.${field} must be an array`);
  }
  if (result.usage !== null && !isPlainObject(result.usage)) {
    throw new TypeError(`${label}.usage must be an object or null`);
  }
  if (typeof result.stderr !== "string") throw new TypeError(`${label}.stderr must be a string`);
  for (const field of ["stderr_truncated", "termination_forced"]) {
    if (typeof result[field] !== "boolean") {
      throw new TypeError(`${label}.${field} must be boolean`);
    }
  }
  if (!isPlainObject(result.executor_result)) {
    throw new TypeError(`${label}.executor_result must be an object`);
  }
  if (!isPlainObject(result.invocation)) throw new TypeError(`${label}.invocation must be an object`);
}

export async function prepareAttemptEvidenceDirectory({ evidenceDirectory, evidenceRoot }) {
  const target = await resolveNewDirectory(
    evidenceDirectory,
    evidenceRoot,
    "evidenceDirectory",
  );
  await mkdir(target, { recursive: false, mode: 0o700 });
  return await realpath(target);
}

export async function writeAttemptEvidenceBundle({
  evidenceDirectory,
  evidenceRoot,
  metadata,
  executionResult,
  worktreeChanges,
}) {
  validateAttemptMetadata(metadata);
  const resolvedEvidence = await requireContainedDirectory(
    evidenceDirectory,
    evidenceRoot,
    "evidenceDirectory",
  );
  if (!worktreeChanges || typeof worktreeChanges !== "object") {
    throw new TypeError("worktreeChanges is required");
  }
  if (worktreeChanges.base_commit !== metadata.base_commit) {
    throw new Error("worktreeChanges.base_commit differs from metadata.base_commit");
  }
  if (!COMMIT_PATTERN.test(worktreeChanges.head_commit ?? "")) {
    throw new TypeError("worktreeChanges.head_commit must be a full Git object ID");
  }
  if (worktreeChanges.capture_mutated_index_with_intent_to_add !== true) {
    throw new Error("worktreeChanges must record intent-to-add index mutation");
  }

  const [rawJsonl, status, patch] = await Promise.all([
    verifyArtifact(executionResult.raw_jsonl, resolvedEvidence.path, "executionResult.raw_jsonl"),
    verifyArtifact(worktreeChanges.status, resolvedEvidence.path, "worktreeChanges.status"),
    verifyArtifact(worktreeChanges.patch, resolvedEvidence.path, "worktreeChanges.patch"),
  ]);
  if (
    executionResult.invocation?.raw_jsonl_path &&
    resolve(executionResult.invocation.raw_jsonl_path) !==
      resolve(resolvedEvidence.path, rawJsonl.path)
  ) {
    throw new Error("invocation raw_jsonl_path differs from the captured raw artifact");
  }

  const bundle = {
    schema_version: 1,
    kind: "unjudged-executor-attempt",
    evidence_eligible: metadata.evidence_eligible,
    attempt: {
      attempt_id: metadata.attempt_id,
      benchmark_id: metadata.benchmark_id,
      task_id: metadata.task_id,
      condition: metadata.condition,
      repetition: metadata.repetition,
      base_commit: metadata.base_commit,
      recorded_at: metadata.recorded_at,
    },
    execution: selectExecutionEvidence(executionResult, rawJsonl),
    worktree: {
      base_commit: worktreeChanges.base_commit,
      head_commit: worktreeChanges.head_commit,
      capture_mutated_index_with_intent_to_add: true,
      status,
      patch,
    },
    acceptance: {
      accepted_task: null,
      judge: null,
      authority: "external-precommitted-judge-not-run",
    },
  };
  const serialized = Buffer.from(serializeCanonicalJson(bundle), "utf8");
  const bundleHash = createHash("sha256").update(serialized).digest("hex");
  const manifestPath = resolve(resolvedEvidence.path, "attempt.json");
  const checksumPath = resolve(resolvedEvidence.path, "attempt.sha256");
  await writeFile(manifestPath, serialized, { flag: "wx", mode: 0o600 });
  await writeFile(checksumPath, `${bundleHash}  attempt.json\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return {
    manifest: { path: manifestPath, bytes: serialized.length, sha256: bundleHash },
    checksum_path: checksumPath,
    bundle,
  };
}

async function verifyPortableArtifact(descriptor, evidenceDirectory, label) {
  if (!descriptor || typeof descriptor !== "object") throw new TypeError(`${label} is missing`);
  requireString(descriptor.path, `${label}.path`);
  if (isAbsolute(descriptor.path)) throw new TypeError(`${label}.path must be bundle-relative`);
  const absolutePath = resolve(evidenceDirectory, descriptor.path);
  requireInside(evidenceDirectory, absolutePath, `${label}.path`);
  return await verifyArtifact({ ...descriptor, path: absolutePath }, evidenceDirectory, label);
}

export async function verifyAttemptEvidenceBundle({ evidenceDirectory, evidenceRoot }) {
  const resolvedEvidence = await requireContainedDirectory(
    evidenceDirectory,
    evidenceRoot,
    "evidenceDirectory",
  );
  const manifestPath = resolve(resolvedEvidence.path, "attempt.json");
  const checksumPath = resolve(resolvedEvidence.path, "attempt.sha256");
  const manifestBytes = await readFile(manifestPath);
  const manifestHash = createHash("sha256").update(manifestBytes).digest("hex");
  const expectedSidecar = `${manifestHash}  attempt.json\n`;
  if ((await readFile(checksumPath, "utf8")) !== expectedSidecar) {
    throw new Error("attempt.sha256 does not match attempt.json");
  }
  const bundle = JSON.parse(manifestBytes.toString("utf8"));
  if (serializeCanonicalJson(bundle) !== manifestBytes.toString("utf8")) {
    throw new Error("attempt.json is not in canonical form");
  }
  if (
    bundle.schema_version !== 1 ||
    bundle.kind !== "unjudged-executor-attempt" ||
    bundle.acceptance?.accepted_task !== null ||
    bundle.acceptance?.judge !== null
  ) {
    throw new Error("attempt.json violates the unjudged evidence contract");
  }
  validateAttemptMetadata({
    ...bundle.attempt,
    evidence_eligible: bundle.evidence_eligible,
  });
  validateExecutionEvidence(bundle.execution, "execution");
  if (
    bundle.worktree?.base_commit !== bundle.attempt.base_commit ||
    !COMMIT_PATTERN.test(bundle.worktree?.head_commit ?? "") ||
    bundle.worktree?.capture_mutated_index_with_intent_to_add !== true
  ) {
    throw new Error("attempt.json contains inconsistent worktree metadata");
  }
  const [rawJsonl, status, patch] = await Promise.all([
    verifyPortableArtifact(bundle.execution?.raw_jsonl, resolvedEvidence.path, "execution.raw_jsonl"),
    verifyPortableArtifact(bundle.worktree?.status, resolvedEvidence.path, "worktree.status"),
    verifyPortableArtifact(bundle.worktree?.patch, resolvedEvidence.path, "worktree.patch"),
  ]);
  return {
    valid: true,
    manifest_sha256: manifestHash,
    attempt_id: bundle.attempt?.attempt_id ?? null,
    evidence_eligible: bundle.evidence_eligible,
    accepted_task: null,
    bundle: structuredClone(bundle),
    artifacts: {
      raw_jsonl: resolve(resolvedEvidence.path, rawJsonl.path),
      status: resolve(resolvedEvidence.path, status.path),
      patch: resolve(resolvedEvidence.path, patch.path),
    },
  };
}
