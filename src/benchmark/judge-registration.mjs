import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { hashFileSha256 } from "./codex-adapter.mjs";
import { serializeCanonicalJson } from "./evidence-bundle.mjs";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MAX_REGISTRATION_BYTES = 1_000_000;
const MAX_SCRIPT_BYTES = 5_000_000;
const decoder = new TextDecoder("utf-8", { fatal: true });

function requireInside(root, candidate, label) {
  const child = relative(root, candidate);
  if (child.startsWith("..") || isAbsolute(child)) {
    throw new TypeError(`${label} must remain inside the judge-assets worktree`);
  }
}

function requireExactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const observed = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (observed.length !== wanted.length || observed.some((key, index) => key !== wanted[index])) {
    throw new TypeError(`${label} has unexpected or missing fields`);
  }
}

function requireId(value, label) {
  if (!ID_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a portable identifier`);
}

function requireHash(value, label) {
  if (!SHA256_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a lowercase SHA-256`);
}

function requireInteger(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(`${label} must be an integer from ${minimum} through ${maximum}`);
  }
}

export function requirePortableJudgePath(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 500 ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.includes(":") ||
    isAbsolute(value)
  ) {
    throw new TypeError(`${label} must be a bounded portable relative path`);
  }
  const segments = value.split("/");
  if (
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === ".." || segment.startsWith("."),
    )
  ) {
    throw new TypeError(`${label} contains a hidden, empty, or traversal segment`);
  }
  return segments;
}

async function resolveRegularAsset(root, portablePath, maximumBytes, label) {
  const segments = requirePortableJudgePath(portablePath, label);
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    const information = await lstat(current);
    if (information.isSymbolicLink()) {
      throw new TypeError(`${label} must not cross a symlink or reparse point`);
    }
  }
  const candidate = resolve(root, ...segments);
  requireInside(root, candidate, label);
  const canonical = await realpath(candidate);
  requireInside(root, canonical, label);
  const information = await stat(canonical);
  if (!information.isFile()) throw new TypeError(`${label} must be a regular file`);
  if (information.size > maximumBytes) throw new TypeError(`${label} exceeds its byte limit`);
  return { path: canonical, bytes: information.size };
}

export function validateJudgeRegistration(value, expectedTaskId, expectedBaseCommit) {
  requireExactKeys(
    value,
    ["schema_version", "kind", "judge_id", "task_id", "target_base_commit", "runtime", "checks"],
    "registration",
  );
  if (value.schema_version !== 1 || value.kind !== "precommitted-node-judge") {
    throw new TypeError("registration kind or schema version is unsupported");
  }
  requireId(value.judge_id, "registration.judge_id");
  requireId(value.task_id, "registration.task_id");
  if (value.task_id !== expectedTaskId) throw new Error("judge registration task_id mismatch");
  if (!COMMIT_PATTERN.test(value.target_base_commit ?? "")) {
    throw new TypeError("registration.target_base_commit must be a full Git object ID");
  }
  if (value.target_base_commit !== expectedBaseCommit) {
    throw new Error("judge registration target_base_commit mismatch");
  }
  requireExactKeys(value.runtime, ["name", "version", "executable_sha256"], "registration.runtime");
  if (value.runtime.name !== "node" || !/^\d+\.\d+\.\d+$/u.test(value.runtime.version ?? "")) {
    throw new TypeError("registration.runtime must pin a semantic Node version");
  }
  requireHash(value.runtime.executable_sha256, "registration.runtime.executable_sha256");
  if (!Array.isArray(value.checks) || value.checks.length < 1 || value.checks.length > 32) {
    throw new TypeError("registration.checks must contain 1 through 32 checks");
  }

  const ids = new Set();
  for (const [index, check] of value.checks.entries()) {
    const label = `registration.checks[${index}]`;
    requireExactKeys(
      check,
      [
        "id",
        "script",
        "script_sha256",
        "arguments",
        "timeout_ms",
        "max_stdout_bytes",
        "max_stderr_bytes",
        "required",
      ],
      label,
    );
    requireId(check.id, `${label}.id`);
    if (ids.has(check.id)) throw new TypeError(`duplicate judge check id: ${check.id}`);
    ids.add(check.id);
    requirePortableJudgePath(check.script, `${label}.script`);
    requireHash(check.script_sha256, `${label}.script_sha256`);
    if (!Array.isArray(check.arguments) || check.arguments.length > 32) {
      throw new TypeError(`${label}.arguments must contain at most 32 strings`);
    }
    for (const [argumentIndex, argument] of check.arguments.entries()) {
      if (typeof argument !== "string" || argument.length > 2_048 || argument.includes("\0")) {
        throw new TypeError(`${label}.arguments[${argumentIndex}] must be a bounded NUL-free string`);
      }
    }
    requireInteger(check.timeout_ms, 100, 600_000, `${label}.timeout_ms`);
    requireInteger(check.max_stdout_bytes, 1, 10_000_000, `${label}.max_stdout_bytes`);
    requireInteger(check.max_stderr_bytes, 1, 10_000_000, `${label}.max_stderr_bytes`);
    if (check.required !== true) throw new TypeError(`${label}.required must be true`);
  }
}

export async function loadVerifiedJudgeRegistration({
  assetsWorktree,
  assetsWorktreeRoot,
  registrationPath,
  expectedRegistrationSha256,
  expectedTaskId,
  expectedBaseCommit,
  runtimeExecutable,
  runtimeVersion = process.versions.node,
}) {
  requireHash(expectedRegistrationSha256, "expectedRegistrationSha256");
  if (!isAbsolute(runtimeExecutable ?? "")) throw new TypeError("runtimeExecutable must be absolute");
  const root = await realpath(assetsWorktree);
  const allowedRoot = await realpath(assetsWorktreeRoot);
  requireInside(allowedRoot, root, "assetsWorktree");

  const registrationAsset = await resolveRegularAsset(
    root,
    registrationPath,
    MAX_REGISTRATION_BYTES,
    "registrationPath",
  );
  const registrationBytes = await readFile(registrationAsset.path);
  const registrationSha256 = await hashFileSha256(registrationAsset.path);
  if (registrationSha256 !== expectedRegistrationSha256) {
    throw new Error("judge registration hash differs from the precommitted hash");
  }
  let registrationText;
  try {
    registrationText = decoder.decode(registrationBytes);
  } catch {
    throw new TypeError("judge registration must be valid UTF-8 JSON");
  }
  let registration;
  try {
    registration = JSON.parse(registrationText);
  } catch {
    throw new TypeError("judge registration must be valid JSON");
  }
  if (serializeCanonicalJson(registration) !== registrationText) {
    throw new TypeError("judge registration must use canonical JSON serialization");
  }
  validateJudgeRegistration(registration, expectedTaskId, expectedBaseCommit);

  const runtimePath = await realpath(runtimeExecutable);
  if (!(await stat(runtimePath)).isFile()) throw new TypeError("runtimeExecutable must be a regular file");
  const runtimeSha256 = await hashFileSha256(runtimePath);
  if (
    registration.runtime.version !== runtimeVersion ||
    registration.runtime.executable_sha256 !== runtimeSha256
  ) {
    throw new Error("judge runtime version or executable hash differs from the registration");
  }

  const checks = [];
  for (const check of registration.checks) {
    const script = await resolveRegularAsset(root, check.script, MAX_SCRIPT_BYTES, `check ${check.id} script`);
    const scriptSha256 = await hashFileSha256(script.path);
    if (scriptSha256 !== check.script_sha256) {
      throw new Error(`judge script hash differs for check ${check.id}`);
    }
    checks.push({ ...structuredClone(check), script_path: script.path });
  }

  return {
    registration: structuredClone(registration),
    registration_path: registrationAsset.path,
    registration_sha256: registrationSha256,
    runtime: { path: runtimePath, name: "node", version: runtimeVersion, executable_sha256: runtimeSha256 },
    checks,
  };
}
