import { createHash } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { serializeCanonicalJson } from "./evidence-bundle.mjs";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const MAX_JSON_BYTES = 1_000_000;
const MAX_JUDGE_BYTES = 1_000_000;
const MAX_PATCH_BYTES = 2_000_000;
const decoder = new TextDecoder("utf-8", { fatal: true });

function requireInside(root, candidate, label) {
  const child = relative(root, candidate);
  if (child.startsWith("..") || isAbsolute(child)) {
    throw new TypeError(`${label} must remain inside ${root}`);
  }
}

export function requireExactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const observed = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (observed.length !== wanted.length || observed.some((key, index) => key !== wanted[index])) {
    throw new TypeError(`${label} has unexpected or missing fields`);
  }
}

export function requireId(value, label) {
  if (!ID_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a portable identifier`);
}

export function requireHash(value, label) {
  if (!SHA256_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a lowercase SHA-256`);
}

export function requireCommit(value, label) {
  if (!COMMIT_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a full Git object ID`);
}

function requireInteger(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(`${label} must be an integer from ${minimum} through ${maximum}`);
  }
}

function portableSegments(value, label, { target = false } = {}) {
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
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new TypeError(`${label} contains an empty or traversal segment`);
  }
  if (target) {
    if (
      segments.some(
        (segment) => segment.toLowerCase() === ".git" || segment.toLowerCase() === "node_modules",
      )
    ) {
      throw new TypeError(`${label} targets a protected Git or dependency path`);
    }
  } else if (segments.some((segment) => segment.startsWith("."))) {
    throw new TypeError(`${label} contains a hidden segment`);
  }
  return segments;
}

export function requirePortableAssetPath(value, label) {
  return portableSegments(value, label);
}

export function requirePortableTargetPath(value, label) {
  return portableSegments(value, label, { target: true });
}

export function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function hashFile(path) {
  return sha256Bytes(await readFile(path));
}

async function resolveRegularAsset(root, portablePath, maximumBytes, label) {
  const segments = requirePortableAssetPath(portablePath, label);
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    const information = await lstat(current);
    if (information.isSymbolicLink()) throw new TypeError(`${label} must not cross a link`);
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

async function readCanonicalJsonAsset(root, portablePath, expectedHash, label) {
  requireHash(expectedHash, `${label} hash`);
  const asset = await resolveRegularAsset(root, portablePath, MAX_JSON_BYTES, label);
  const bytes = await readFile(asset.path);
  const sha256 = sha256Bytes(bytes);
  if (sha256 !== expectedHash) throw new Error(`${label} hash mismatch`);
  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    throw new TypeError(`${label} must be valid UTF-8`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TypeError(`${label} must be valid JSON`);
  }
  if (serializeCanonicalJson(value) !== text) throw new TypeError(`${label} must be canonical JSON`);
  return { value, path: asset.path, bytes: bytes.length, sha256 };
}

function requireSortedUniqueStrings(values, label, { targetPaths = false } = {}) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 64) {
    throw new TypeError(`${label} must contain 1 through 64 values`);
  }
  const seen = new Set();
  for (const [index, value] of values.entries()) {
    if (targetPaths) requirePortableTargetPath(value, `${label}[${index}]`);
    else requireId(value, `${label}[${index}]`);
    if (seen.has(value)) throw new TypeError(`${label} contains a duplicate`);
    seen.add(value);
  }
  const sorted = [...values].sort();
  if (values.some((value, index) => value !== sorted[index])) {
    throw new TypeError(`${label} must be sorted`);
  }
  return seen;
}

function validatePostApply(value, label, allowedPaths) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) {
    throw new TypeError(`${label} must contain 1 through 64 file hashes`);
  }
  const observed = new Set();
  for (const [index, entry] of value.entries()) {
    const entryLabel = `${label}[${index}]`;
    requireExactKeys(entry, ["path", "sha256"], entryLabel);
    requirePortableTargetPath(entry.path, `${entryLabel}.path`);
    requireHash(entry.sha256, `${entryLabel}.sha256`);
    if (!allowedPaths.has(entry.path)) throw new Error(`${entryLabel}.path is outside allowed_paths`);
    if (observed.has(entry.path)) throw new TypeError(`${label} contains a duplicate path`);
    observed.add(entry.path);
  }
  const sorted = [...value].sort((left, right) => left.path.localeCompare(right.path));
  if (value.some((entry, index) => entry.path !== sorted[index].path)) {
    throw new TypeError(`${label} must be sorted by path`);
  }
  return observed;
}

function validateVariant(value, label, allowedPaths, { cheat }) {
  const expectedKeys = cheat
    ? ["id", "patch", "patch_sha256", "expected", "intended_catchers", "post_apply"]
    : ["patch", "patch_sha256", "expected", "post_apply"];
  requireExactKeys(value, expectedKeys, label);
  if (cheat) {
    requireId(value.id, `${label}.id`);
    requireSortedUniqueStrings(value.intended_catchers, `${label}.intended_catchers`);
    if (value.expected !== "rejected") throw new TypeError(`${label}.expected must be rejected`);
  } else if (value.expected !== "passed") {
    throw new TypeError(`${label}.expected must be passed`);
  }
  requirePortableAssetPath(value.patch, `${label}.patch`);
  requireHash(value.patch_sha256, `${label}.patch_sha256`);
  return validatePostApply(value.post_apply, `${label}.post_apply`, allowedPaths);
}

export function validateTaskPackage(value, expectedTaskId) {
  requireExactKeys(
    value,
    [
      "schema_version",
      "kind",
      "task_id",
      "visibility",
      "claim_scope",
      "target",
      "setup",
      "allowed_paths",
      "judge",
      "matrix",
      "reference",
      "cheats",
    ],
    "task package",
  );
  if (
    value.schema_version !== 1 ||
    value.kind !== "public-shakedown-judge-package" ||
    value.visibility !== "public-calibration" ||
    value.claim_scope !== "judge-qualification-only"
  ) {
    throw new TypeError("task package identity is unsupported");
  }
  requireId(value.task_id, "task package task_id");
  if (value.task_id !== expectedTaskId) throw new Error("task package task_id mismatch");
  requireExactKeys(value.target, ["repository", "version", "base_commit"], "task target");
  if (
    typeof value.target.repository !== "string" ||
    value.target.repository.length < 1 ||
    value.target.repository.length > 500 ||
    typeof value.target.version !== "string" ||
    value.target.version.length < 1 ||
    value.target.version.length > 100
  ) {
    throw new TypeError("task target repository or version is invalid");
  }
  requireCommit(value.target.base_commit, "task target base_commit");
  if (!Array.isArray(value.setup) || value.setup.length !== 0) {
    throw new TypeError("task setup must be empty in qualification v1");
  }
  const allowedPaths = requireSortedUniqueStrings(value.allowed_paths, "task allowed_paths", {
    targetPaths: true,
  });

  requireExactKeys(
    value.judge,
    [
      "id",
      "script",
      "script_sha256",
      "result_kind",
      "scenario_ids",
      "timeout_ms",
      "max_stdout_bytes",
      "max_stderr_bytes",
    ],
    "task judge",
  );
  requireId(value.judge.id, "task judge id");
  requirePortableAssetPath(value.judge.script, "task judge script");
  requireHash(value.judge.script_sha256, "task judge script hash");
  requireId(value.judge.result_kind, "task judge result_kind");
  const scenarioIds = requireSortedUniqueStrings(
    [...value.judge.scenario_ids].sort(),
    "task judge sorted scenario_ids",
  );
  if (value.judge.scenario_ids.some((id) => !scenarioIds.has(id))) {
    throw new TypeError("task judge scenario_ids are invalid");
  }
  if (new Set(value.judge.scenario_ids).size !== value.judge.scenario_ids.length) {
    throw new TypeError("task judge scenario_ids contain a duplicate");
  }
  requireInteger(value.judge.timeout_ms, 100, 600_000, "task judge timeout_ms");
  requireInteger(value.judge.max_stdout_bytes, 1, 10_000_000, "task judge max_stdout_bytes");
  requireInteger(value.judge.max_stderr_bytes, 1, 10_000_000, "task judge max_stderr_bytes");

  requireExactKeys(value.matrix, ["base", "reference", "cheats"], "task matrix");
  if (
    value.matrix.base !== "rejected" ||
    value.matrix.reference !== "passed" ||
    value.matrix.cheats !== "rejected"
  ) {
    throw new TypeError("task matrix must require base/cheat rejection and reference passage");
  }
  validateVariant(value.reference, "task reference", allowedPaths, { cheat: false });
  if (!Array.isArray(value.cheats) || value.cheats.length < 1 || value.cheats.length > 16) {
    throw new TypeError("task cheats must contain 1 through 16 variants");
  }
  const cheatIds = new Set();
  for (const [index, cheat] of value.cheats.entries()) {
    validateVariant(cheat, `task cheats[${index}]`, allowedPaths, { cheat: true });
    if (cheatIds.has(cheat.id)) throw new TypeError("task cheats contain a duplicate id");
    cheatIds.add(cheat.id);
    for (const catcher of cheat.intended_catchers) {
      if (!value.judge.scenario_ids.includes(catcher)) {
        throw new Error(`cheat ${cheat.id} names an unknown intended catcher`);
      }
    }
  }
  return { allowedPaths };
}

export function inspectPatchBytes(bytes, label) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_PATCH_BYTES) {
    throw new TypeError(`${label} must be a bounded non-empty patch`);
  }
  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    throw new TypeError(`${label} must be UTF-8 Git patch data`);
  }
  if (text.includes("\0") || text.includes("\r") || !text.endsWith("\n")) {
    throw new TypeError(`${label} must be NUL-free LF-terminated data`);
  }
  const forbidden = [
    /^deleted file mode /mu,
    /^rename (?:from|to) /mu,
    /^copy (?:from|to) /mu,
    /^old mode /mu,
    /^new mode /mu,
    /^Submodule /mu,
  ];
  if (forbidden.some((pattern) => pattern.test(text))) {
    throw new TypeError(`${label} contains a forbidden delete, rename, copy, mode, or submodule change`);
  }
  const paths = [];
  const seen = new Set();
  for (const line of text.split("\n")) {
    if (!line.startsWith("diff --git ")) continue;
    const match = /^diff --git a\/([^\s]+) b\/([^\s]+)$/u.exec(line);
    if (!match || match[1] !== match[2]) {
      throw new TypeError(`${label} contains an ambiguous or cross-path diff header`);
    }
    requirePortableTargetPath(match[1], `${label} target path`);
    if (seen.has(match[1])) throw new TypeError(`${label} contains a duplicate diff path`);
    seen.add(match[1]);
    paths.push(match[1]);
  }
  if (paths.length < 1) throw new TypeError(`${label} contains no file diff`);
  return { paths, sha256: sha256Bytes(bytes) };
}

function equalSets(left, right) {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

async function verifyVariantAsset(taskRoot, value, label) {
  const asset = await resolveRegularAsset(taskRoot, value.patch, MAX_PATCH_BYTES, `${label} patch`);
  const bytes = await readFile(asset.path);
  const inspected = inspectPatchBytes(bytes, `${label} patch`);
  if (inspected.sha256 !== value.patch_sha256) throw new Error(`${label} patch hash mismatch`);
  const registered = new Set(value.post_apply.map((entry) => entry.path));
  const observed = new Set(inspected.paths);
  if (!equalSets(registered, observed)) {
    throw new Error(`${label} post_apply paths differ from the patch paths`);
  }
  return { path: asset.path, bytes, sha256: inspected.sha256, paths: inspected.paths };
}

function validateIndex(value) {
  requireExactKeys(value, ["schema_version", "kind", "claim_scope", "tasks"], "shakedown index");
  if (
    value.schema_version !== 1 ||
    value.kind !== "public-shakedown-qualification-index" ||
    value.claim_scope !== "judge-qualification-only"
  ) {
    throw new TypeError("shakedown index identity is unsupported");
  }
  if (!Array.isArray(value.tasks) || value.tasks.length < 1 || value.tasks.length > 64) {
    throw new TypeError("shakedown index tasks must contain 1 through 64 entries");
  }
  const ids = new Set();
  for (const [index, task] of value.tasks.entries()) {
    const label = `shakedown index tasks[${index}]`;
    requireExactKeys(task, ["task_id", "package", "package_sha256"], label);
    requireId(task.task_id, `${label}.task_id`);
    requirePortableAssetPath(task.package, `${label}.package`);
    requireHash(task.package_sha256, `${label}.package_sha256`);
    if (ids.has(task.task_id)) throw new TypeError("shakedown index contains a duplicate task_id");
    ids.add(task.task_id);
  }
}

export async function loadVerifiedShakedownPackage({ publicRoot, taskId }) {
  requireId(taskId, "taskId");
  if (!isAbsolute(publicRoot ?? "")) throw new TypeError("publicRoot must be absolute");
  const root = await realpath(publicRoot);
  if (!(await stat(root)).isDirectory()) throw new TypeError("publicRoot must be a directory");
  const indexAsset = await resolveRegularAsset(root, "index.json", MAX_JSON_BYTES, "shakedown index");
  const indexBytes = await readFile(indexAsset.path);
  const indexSha256 = sha256Bytes(indexBytes);
  let indexText;
  try {
    indexText = decoder.decode(indexBytes);
  } catch {
    throw new TypeError("shakedown index must be valid UTF-8");
  }
  let index;
  try {
    index = JSON.parse(indexText);
  } catch {
    throw new TypeError("shakedown index must be valid JSON");
  }
  if (serializeCanonicalJson(index) !== indexText) throw new TypeError("shakedown index must be canonical JSON");
  validateIndex(index);
  const registration = index.tasks.find((entry) => entry.task_id === taskId);
  if (!registration) throw new Error(`task ${taskId} is not registered in the public shakedown index`);
  const taskAsset = await readCanonicalJsonAsset(
    root,
    registration.package,
    registration.package_sha256,
    `task ${taskId} package`,
  );
  validateTaskPackage(taskAsset.value, taskId);
  const taskRoot = await realpath(resolve(taskAsset.path, ".."));
  requireInside(root, taskRoot, "task package root");
  const judgeAsset = await resolveRegularAsset(
    taskRoot,
    taskAsset.value.judge.script,
    MAX_JUDGE_BYTES,
    "task judge script",
  );
  const judgeBytes = await readFile(judgeAsset.path);
  const judgeSha256 = sha256Bytes(judgeBytes);
  if (judgeSha256 !== taskAsset.value.judge.script_sha256) {
    throw new Error("task judge script hash mismatch");
  }
  const reference = await verifyVariantAsset(taskRoot, taskAsset.value.reference, "reference");
  const cheats = [];
  for (const cheat of taskAsset.value.cheats) {
    cheats.push({
      id: cheat.id,
      intended_catchers: [...cheat.intended_catchers],
      asset: await verifyVariantAsset(taskRoot, cheat, `cheat ${cheat.id}`),
      definition: structuredClone(cheat),
    });
  }
  return {
    public_root: root,
    index: structuredClone(index),
    index_path: indexAsset.path,
    index_sha256: indexSha256,
    package: structuredClone(taskAsset.value),
    package_path: taskAsset.path,
    package_sha256: taskAsset.sha256,
    task_root: taskRoot,
    judge: { path: judgeAsset.path, bytes: judgeBytes, sha256: judgeSha256 },
    reference: { asset: reference, definition: structuredClone(taskAsset.value.reference) },
    cheats,
  };
}
