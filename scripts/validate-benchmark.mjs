import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serializeCanonicalJson } from "../src/benchmark/evidence-bundle.mjs";
import { loadVerifiedShakedownPackage } from "../src/benchmark/shakedown-qualification-policy.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, "..");
const manifestPath = resolve(repositoryRoot, "benchmark", "manifest.json");
const errors = [];
const warnings = [];

function addError(message) {
  errors.push(message);
}

function addWarning(message) {
  warnings.push(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSha256(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function isGitCommit(value) {
  return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}

function resolveRegisteredPath(registeredPath, label) {
  if (typeof registeredPath !== "string" || registeredPath.trim() === "") {
    addError(`${label} must be a non-empty repository-relative path`);
    return null;
  }
  if (isAbsolute(registeredPath)) {
    addError(`${label} must not be absolute: ${registeredPath}`);
    return null;
  }

  const resolvedPath = resolve(repositoryRoot, registeredPath);
  const relativePath = relative(repositoryRoot, resolvedPath);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    addError(`${label} escapes the controller repository: ${registeredPath}`);
    return null;
  }
  return resolvedPath;
}

async function readRegisteredFile(registeredPath, label) {
  const resolvedPath = resolveRegisteredPath(registeredPath, label);
  if (!resolvedPath) return null;
  try {
    return await readFile(resolvedPath);
  } catch (error) {
    addError(`${label} cannot be read (${registeredPath}): ${error.message}`);
    return null;
  }
}

function hash(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function requireFrozen(value, predicate, label, blockers) {
  if (!predicate(value)) blockers.push(label);
}

let manifest;
try {
  manifest = JSON.parse(await readFile(manifestPath, "utf8"));
} catch (error) {
  throw new Error(`Cannot parse ${manifestPath}: ${error.message}`);
}

if (manifest.schema_version !== 1) addError("schema_version must equal 1");
if (typeof manifest.benchmark_id !== "string" || manifest.benchmark_id === "") {
  addError("benchmark_id must be a non-empty string");
}
if (!["draft", "frozen", "retired"].includes(manifest.status)) {
  addError("status must be draft, frozen, or retired");
}
if (manifest.claim_scope !== "engineering-shakedown-only") {
  addError("the current existing-repository registration must be engineering-shakedown-only");
}
if (!isGitCommit(manifest.source?.upstream_commit)) {
  addError("source.upstream_commit must be a full 40-character commit");
}
const derivedRecipeBuffer = await readRegisteredFile(
  manifest.source?.derived_snapshot_recipe,
  "source.derived_snapshot_recipe",
);
if (derivedRecipeBuffer) {
  try {
    const recipe = JSON.parse(derivedRecipeBuffer.toString("utf8"));
    if (recipe.upstream_commit !== manifest.source.upstream_commit) {
      addError("derived snapshot recipe upstream commit differs from the manifest");
    }
    if (recipe.commit?.expected_commit !== manifest.source.derived_snapshot_commit) {
      addError("derived snapshot recipe expected commit differs from the manifest");
    }
  } catch (error) {
    addError(`source.derived_snapshot_recipe is invalid JSON: ${error.message}`);
  }
}

const commonPrompt = await readRegisteredFile(
  manifest.prompt_contract?.common,
  "prompt_contract.common",
);
if (commonPrompt) {
  const commonText = commonPrompt.toString("utf8");
  const placeholders = commonText.match(/\{\{MEMORY_CONTEXT\}\}/g) ?? [];
  if (placeholders.length !== 1) {
    addError("the common prompt must contain exactly one {{MEMORY_CONTEXT}} placeholder");
  }
  if (
    isSha256(manifest.prompt_contract?.common_sha256) &&
    hash(commonPrompt) !== manifest.prompt_contract.common_sha256
  ) {
    addError("prompt_contract.common_sha256 does not match the common prompt");
  }
}

const tasks = Array.isArray(manifest.tasks) ? manifest.tasks : [];
if (tasks.length !== 4) addError("this pilot must register exactly four tasks");
const taskIds = new Set();
const taskKinds = new Map();
const taskAreas = new Set();

for (const task of tasks) {
  if (!/^DC-\d{2}$/.test(task.id ?? "")) addError(`invalid task id: ${String(task.id)}`);
  if (taskIds.has(task.id)) addError(`duplicate task id: ${task.id}`);
  taskIds.add(task.id);
  taskKinds.set(task.kind, (taskKinds.get(task.kind) ?? 0) + 1);
  if (task.evidence_eligible !== false) {
    addError(`${task.id} must remain evidence_eligible=false after retrieval calibration`);
  }
  if (typeof task.area === "string") taskAreas.add(task.area);

  const prompt = await readRegisteredFile(task.prompt, `${task.id}.prompt`);
  await readRegisteredFile(task.vault_note, `${task.id}.vault_note`);
  if (prompt) {
    const promptText = prompt.toString("utf8");
    if (promptText.includes("{{MEMORY_CONTEXT}}")) {
      addError(`${task.id} task prompt must not contain the condition placeholder`);
    }
    if (isSha256(task.prompt_sha256) && hash(prompt) !== task.prompt_sha256) {
      addError(`${task.id}.prompt_sha256 does not match its prompt`);
    }
  }
}

if (taskKinds.get("feature") !== 2 || taskKinds.get("bug-fix") !== 2) {
  addError("the pilot task mix must contain two features and two bug fixes");
}
if (taskAreas.size < 3) addError("the pilot tasks must span at least three named areas");

const mutationIds = new Set();
for (const mutation of manifest.source?.mutations ?? []) {
  if (typeof mutation.id !== "string" || mutation.id === "") {
    addError("each mutation requires a non-empty id");
  } else if (mutationIds.has(mutation.id)) {
    addError(`duplicate mutation id: ${mutation.id}`);
  } else {
    mutationIds.add(mutation.id);
  }
  const patch = await readRegisteredFile(mutation.patch, `${mutation.id}.patch`);
  if (patch && isSha256(mutation.sha256) && hash(patch) !== mutation.sha256) {
    addError(`${mutation.id}.sha256 does not match its patch`);
  }
}

if (!isPlainObject(manifest.conditions?.A) || manifest.conditions.A.memory !== false) {
  addError("condition A must exist with memory=false");
}
if (!isPlainObject(manifest.conditions?.B) || manifest.conditions.B.memory !== true) {
  addError("condition B must exist with memory=true");
}
const retrievalConfigBuffer = await readRegisteredFile(
  manifest.conditions?.B?.retrieval_config,
  "conditions.B.retrieval_config",
);
if (
  retrievalConfigBuffer &&
  isSha256(manifest.conditions?.B?.retrieval_config_sha256) &&
  hash(retrievalConfigBuffer) !== manifest.conditions.B.retrieval_config_sha256
) {
  addError("conditions.B.retrieval_config_sha256 does not match its config");
}
const orientationRegistrationBuffer = await readRegisteredFile(
  manifest.conditions?.B?.orientation_registration,
  "conditions.B.orientation_registration",
);
if (
  orientationRegistrationBuffer &&
  isSha256(manifest.conditions?.B?.orientation_registration_sha256) &&
  hash(orientationRegistrationBuffer) !== manifest.conditions.B.orientation_registration_sha256
) {
  addError("conditions.B.orientation_registration_sha256 does not match its registration");
}
if (orientationRegistrationBuffer) {
  try {
    const registration = JSON.parse(orientationRegistrationBuffer.toString("utf8"));
    if (registration.status !== "locked" || !isGitCommit(registration.implementation_commit)) {
      addError("orientation registration must name a locked implementation commit");
    }
    if (registration.derived_repository_commit !== manifest.source.derived_snapshot_commit) {
      addError("orientation registration uses a different derived repository commit");
    }
    if (registration.orientation_map?.artifact_sha256 !== manifest.conditions.B.map_sha256) {
      addError("orientation registration map hash differs from the manifest");
    }
    if (registration.retrieval?.config_sha256 !== manifest.conditions.B.retrieval_config_sha256) {
      addError("orientation registration config hash differs from the manifest");
    }
    for (const implementationFile of registration.implementation_files ?? []) {
      const contents = await readRegisteredFile(
        implementationFile.path,
        `orientation implementation ${implementationFile.path}`,
      );
      if (contents && hash(contents) !== implementationFile.sha256) {
        addError(`orientation implementation lock changed: ${implementationFile.path}`);
      }
    }
  } catch (error) {
    addError(`conditions.B.orientation_registration is invalid JSON: ${error.message}`);
  }
}
if (
  manifest.calibration?.retrieval_tuning_used_registered_task_prompts !== true ||
  manifest.calibration?.task_set_evidence_eligible !== false
) {
  addError("calibration leakage and task ineligibility must be recorded explicitly");
}

const schedule = Array.isArray(manifest.schedule) ? manifest.schedule : [];
const seenTaskRepetitions = new Set();
const attemptsPerCondition = { A: 0, B: 0 };
const firstConditionCounts = { A: 0, B: 0 };

for (const block of schedule) {
  if (!taskIds.has(block.task)) addError(`schedule references unknown task: ${block.task}`);
  if (![1, 2, 3].includes(block.repetition)) {
    addError(`${block.task} has invalid repetition: ${String(block.repetition)}`);
  }
  const key = `${block.task}:${block.repetition}`;
  if (seenTaskRepetitions.has(key)) addError(`duplicate schedule block: ${key}`);
  seenTaskRepetitions.add(key);

  if (
    !Array.isArray(block.order) ||
    block.order.length !== 2 ||
    new Set(block.order).size !== 2 ||
    !block.order.includes("A") ||
    !block.order.includes("B")
  ) {
    addError(`${key} order must contain A and B exactly once`);
    continue;
  }
  attemptsPerCondition.A += 1;
  attemptsPerCondition.B += 1;
  firstConditionCounts[block.order[0]] += 1;
}

for (const taskId of taskIds) {
  for (const repetition of [1, 2, 3]) {
    if (!seenTaskRepetitions.has(`${taskId}:${repetition}`)) {
      addError(`missing schedule block: ${taskId}:${repetition}`);
    }
  }
}
if (attemptsPerCondition.A !== 12 || attemptsPerCondition.B !== 12) {
  addError("the schedule must contain 12 attempts per condition");
}
if (firstConditionCounts.A !== firstConditionCounts.B) {
  addError("A-first and B-first schedule blocks must be balanced");
}

if (manifest.measurement?.primary_endpoint !== "accepted_task") {
  addError("measurement.primary_endpoint must be accepted_task");
}
if (manifest.measurement?.inferential_claims !== false) {
  addError("the directional pilot must disable inferential claims");
}

if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.execution?.codex_cli_version ?? "")) {
  addError("execution.codex_cli_version must be an exact semantic version");
}
if (!isSha256(manifest.execution?.codex_cli_binary_sha256)) {
  addError("execution.codex_cli_binary_sha256 must be a SHA-256 hash");
}
if (manifest.execution?.network_policy !== "model-api-egress-only") {
  addError("execution.network_policy must state the model-api-egress-only target policy");
}
if (!isPlainObject(manifest.execution?.isolation)) {
  addError("execution.isolation must explicitly record the four enforcement booleans");
} else {
  for (const field of [
    "executor_container",
    "controller_assets_unreadable",
    "judge_assets_unreadable",
    "network_policy_enforced",
  ]) {
    if (typeof manifest.execution.isolation[field] !== "boolean") {
      addError(`execution.isolation.${field} must be boolean`);
    }
  }
}

const outputSchemaBuffer = await readRegisteredFile(
  manifest.execution?.output_schema,
  "execution.output_schema",
);
if (!isSha256(manifest.execution?.output_schema_sha256)) {
  addError("execution.output_schema_sha256 must be a SHA-256 hash");
} else if (
  outputSchemaBuffer &&
  hash(outputSchemaBuffer) !== manifest.execution.output_schema_sha256
) {
  addError("execution.output_schema_sha256 does not match the executor result schema");
}
if (outputSchemaBuffer) {
  try {
    const schema = JSON.parse(outputSchemaBuffer.toString("utf8"));
    if (schema.type !== "object" || schema.additionalProperties !== false) {
      addError("executor result schema must be a closed object schema");
    }
    const required = [...(schema.required ?? [])].sort();
    if (
      JSON.stringify(required) !==
      JSON.stringify(["changes", "checks", "risks", "status", "summary"])
    ) {
      addError("executor result schema must require status, summary, changes, checks, and risks");
    }
  } catch (error) {
    addError(`execution.output_schema is invalid JSON: ${error.message}`);
  }
}

const attemptEvidenceSchemaBuffer = await readRegisteredFile(
  manifest.evidence?.attempt_schema,
  "evidence.attempt_schema",
);
if (!isSha256(manifest.evidence?.attempt_schema_sha256)) {
  addError("evidence.attempt_schema_sha256 must be a SHA-256 hash");
} else if (
  attemptEvidenceSchemaBuffer &&
  hash(attemptEvidenceSchemaBuffer) !== manifest.evidence.attempt_schema_sha256
) {
  addError("evidence.attempt_schema_sha256 does not match the attempt evidence schema");
}
if (
  manifest.evidence?.bundle_kind !== "unjudged-executor-attempt" ||
  manifest.evidence?.acceptance_authority !== "external-precommitted-judge"
) {
  addError("evidence registration must keep executor attempts unjudged and externalize acceptance");
}
if (attemptEvidenceSchemaBuffer) {
  try {
    const schema = JSON.parse(attemptEvidenceSchemaBuffer.toString("utf8"));
    if (
      schema.type !== "object" ||
      schema.additionalProperties !== false ||
      schema.properties?.kind?.const !== "unjudged-executor-attempt" ||
      schema.properties?.acceptance?.properties?.accepted_task?.const !== null ||
      schema.properties?.acceptance?.properties?.judge?.const !== null
    ) {
      addError("attempt evidence schema must be closed and make unjudged acceptance explicit");
    }
  } catch (error) {
    addError(`evidence.attempt_schema is invalid JSON: ${error.message}`);
  }
}

const patchReplaySchemaBuffer = await readRegisteredFile(
  manifest.evidence?.replay_schema,
  "evidence.replay_schema",
);
if (!isSha256(manifest.evidence?.replay_schema_sha256)) {
  addError("evidence.replay_schema_sha256 must be a SHA-256 hash");
} else if (
  patchReplaySchemaBuffer &&
  hash(patchReplaySchemaBuffer) !== manifest.evidence.replay_schema_sha256
) {
  addError("evidence.replay_schema_sha256 does not match the patch replay schema");
}
if (manifest.evidence?.replay_kind !== "attempt-patch-replay") {
  addError("evidence.replay_kind must identify the registered patch replay contract");
}
if (patchReplaySchemaBuffer) {
  try {
    const schema = JSON.parse(patchReplaySchemaBuffer.toString("utf8"));
    if (
      schema.type !== "object" ||
      schema.additionalProperties !== false ||
      schema.properties?.kind?.const !== "attempt-patch-replay" ||
      schema.properties?.patch_applied?.const !== true ||
      schema.properties?.patch_round_trip_identical?.const !== true ||
      schema.properties?.acceptance?.properties?.accepted_task?.const !== null
    ) {
      addError("patch replay schema must be closed, round-trip exact, and explicitly unjudged");
    }
  } catch (error) {
    addError(`evidence.replay_schema is invalid JSON: ${error.message}`);
  }
}

const judgeRegistrationSchemaBuffer = await readRegisteredFile(
  manifest.evidence?.judge_registration_schema,
  "evidence.judge_registration_schema",
);
if (!isSha256(manifest.evidence?.judge_registration_schema_sha256)) {
  addError("evidence.judge_registration_schema_sha256 must be a SHA-256 hash");
} else if (
  judgeRegistrationSchemaBuffer &&
  hash(judgeRegistrationSchemaBuffer) !== manifest.evidence.judge_registration_schema_sha256
) {
  addError(
    "evidence.judge_registration_schema_sha256 does not match the judge registration schema",
  );
}
if (judgeRegistrationSchemaBuffer) {
  try {
    const schema = JSON.parse(judgeRegistrationSchemaBuffer.toString("utf8"));
    if (
      schema.type !== "object" ||
      schema.additionalProperties !== false ||
      schema.properties?.kind?.const !== "precommitted-node-judge" ||
      schema.properties?.runtime?.properties?.name?.const !== "node" ||
      schema.properties?.checks?.minItems !== 1 ||
      schema.properties?.checks?.items?.additionalProperties !== false
    ) {
      addError("judge registration schema must be closed, precommitted, and runtime-pinned");
    }
  } catch (error) {
    addError(`evidence.judge_registration_schema is invalid JSON: ${error.message}`);
  }
}

const judgeResultSchemaBuffer = await readRegisteredFile(
  manifest.evidence?.judge_result_schema,
  "evidence.judge_result_schema",
);
if (!isSha256(manifest.evidence?.judge_result_schema_sha256)) {
  addError("evidence.judge_result_schema_sha256 must be a SHA-256 hash");
} else if (
  judgeResultSchemaBuffer &&
  hash(judgeResultSchemaBuffer) !== manifest.evidence.judge_result_schema_sha256
) {
  addError("evidence.judge_result_schema_sha256 does not match the judge result schema");
}
if (manifest.evidence?.judge_result_kind !== "external-deterministic-judge-result") {
  addError("evidence.judge_result_kind must identify the external deterministic judge contract");
}
if (judgeResultSchemaBuffer) {
  try {
    const schema = JSON.parse(judgeResultSchemaBuffer.toString("utf8"));
    if (
      schema.type !== "object" ||
      schema.additionalProperties !== false ||
      schema.properties?.kind?.const !== "external-deterministic-judge-result" ||
      schema.properties?.evidence_eligible?.const !== false ||
      schema.properties?.isolation?.properties?.executor_read_barrier_enforced?.const !== false ||
      schema.properties?.checks?.items?.additionalProperties !== false ||
      schema.properties?.acceptance?.properties?.authority?.const !==
        "external-precommitted-judge"
    ) {
      addError(
        "judge result schema must be closed, externally authoritative, and explicitly plumbing-only",
      );
    }
  } catch (error) {
    addError(`evidence.judge_result_schema is invalid JSON: ${error.message}`);
  }
}

const shakedownRegistrationPath = "benchmark/shakedown/registration.json";
const shakedownRegistrationBuffer = await readRegisteredFile(
  shakedownRegistrationPath,
  "public shakedown qualifier registration",
);
const expectedShakedownAssets = [
  ".gitattributes",
  "benchmark/schemas/shakedown-qualification.schema.json",
  "benchmark/schemas/shakedown-task-package.schema.json",
  "scripts/qualify-shakedown.mjs",
  "src/benchmark/bounded-process.mjs",
  "src/benchmark/codex-adapter.mjs",
  "src/benchmark/codex-events.mjs",
  "src/benchmark/evidence-bundle.mjs",
  "src/benchmark/executor-result.mjs",
  "src/benchmark/git-attempt.mjs",
  "src/benchmark/jsonl-process.mjs",
  "src/benchmark/judge-registration.mjs",
  "src/benchmark/shakedown-qualification-cli.mjs",
  "src/benchmark/shakedown-qualification-policy.mjs",
  "src/benchmark/shakedown-qualification.mjs",
].sort((left, right) => left.localeCompare(right));
if (shakedownRegistrationBuffer) {
  try {
    const registrationText = shakedownRegistrationBuffer.toString("utf8");
    const registration = JSON.parse(registrationText);
    if (serializeCanonicalJson(registration) !== registrationText) {
      addError("public shakedown qualifier registration must be canonical JSON");
    }
    const expectedKeys = [
      "assets",
      "claim_scope",
      "controller_recipe",
      "kind",
      "public_index",
      "schema_version",
    ].sort();
    if (JSON.stringify(Object.keys(registration).sort()) !== JSON.stringify(expectedKeys)) {
      addError("public shakedown qualifier registration must be a closed v1 object");
    }
    if (
      registration.schema_version !== 1 ||
      registration.kind !== "shakedown-qualifier-registration" ||
      registration.claim_scope !== "judge-qualification-only"
    ) {
      addError("public shakedown qualifier registration identity is invalid");
    }
    const recipe = registration.controller_recipe;
    if (
      !isPlainObject(recipe) ||
      JSON.stringify(Object.keys(recipe).sort()) !==
        JSON.stringify(
          [
            "author_date",
            "author_email",
            "author_name",
            "commit_message",
            "object_format",
            "recipe_version",
          ].sort(),
        ) ||
      recipe.recipe_version !== 1 ||
      recipe.object_format !== "sha1" ||
      recipe.author_date !== "2026-07-19T00:00:00.000Z" ||
      recipe.author_email !== "qualification@local.invalid" ||
      recipe.author_name !== "AI Development Brain Qualification" ||
      recipe.commit_message !== "qualification: precommit public judge"
    ) {
      addError("public shakedown controller commit recipe is not the fixed v1 recipe");
    }
    const observedAssets = Array.isArray(registration.assets)
      ? registration.assets.map((asset) => asset?.path)
      : [];
    if (JSON.stringify(observedAssets) !== JSON.stringify(expectedShakedownAssets)) {
      addError("public shakedown qualifier must register its exact transitive implementation closure");
    }
    for (const [index, asset] of (registration.assets ?? []).entries()) {
      const label = `public shakedown qualifier asset ${index + 1}`;
      if (
        !isPlainObject(asset) ||
        JSON.stringify(Object.keys(asset).sort()) !== JSON.stringify(["path", "sha256"]) ||
        !isSha256(asset.sha256)
      ) {
        addError(`${label} must be a closed path and SHA-256 registration`);
        continue;
      }
      const bytes = await readRegisteredFile(asset.path, label);
      if (bytes && hash(bytes) !== asset.sha256) addError(`${label} hash mismatch: ${asset.path}`);
    }
    if (
      !isPlainObject(registration.public_index) ||
      JSON.stringify(Object.keys(registration.public_index).sort()) !==
        JSON.stringify(["path", "sha256"]) ||
      registration.public_index.path !== "benchmark/shakedown/index.json" ||
      !isSha256(registration.public_index.sha256)
    ) {
      addError("public shakedown index registration is invalid");
    } else {
      const indexBuffer = await readRegisteredFile(
        registration.public_index.path,
        "public shakedown index",
      );
      if (indexBuffer && hash(indexBuffer) !== registration.public_index.sha256) {
        addError("public shakedown index hash does not match its registration");
      }
    }
    const attributes = await readRegisteredFile(".gitattributes", "public shakedown attributes");
    if (
      attributes &&
      !attributes.toString("utf8").split(/\r?\n/u).includes("benchmark/shakedown/** -text")
    ) {
      addError(".gitattributes must preserve public shakedown assets byte-for-byte");
    }
    for (const [path, kind] of [
      ["benchmark/schemas/shakedown-task-package.schema.json", "public task package"],
      ["benchmark/schemas/shakedown-qualification.schema.json", "qualification record"],
    ]) {
      const schemaBuffer = await readRegisteredFile(path, `${kind} schema`);
      if (!schemaBuffer) continue;
      try {
        const schema = JSON.parse(schemaBuffer.toString("utf8"));
        if (schema.type !== "object" || schema.additionalProperties !== false) {
          addError(`${kind} schema must be a closed object schema`);
        }
        if (
          kind === "qualification record" &&
          (schema.properties?.kind?.const !== "shakedown-judge-qualification" ||
            schema.properties?.qualification_only?.const !== true ||
            schema.properties?.evidence_eligible?.const !== false ||
            schema.properties?.acceptance_effect?.type !== "null" ||
            schema.properties?.attempt_id?.type !== "null" ||
            schema.properties?.benchmark_manifest_mutated?.const !== false)
        ) {
          addError("qualification record schema must remain structurally non-evidence");
        }
        if (
          kind === "public task package" &&
          (schema.properties?.kind?.const !== "public-shakedown-judge-package" ||
            schema.properties?.visibility?.const !== "public-calibration" ||
            schema.properties?.claim_scope?.const !== "judge-qualification-only")
        ) {
          addError("public task package schema must remain calibration-only");
        }
      } catch (error) {
        addError(`${kind} schema is invalid JSON: ${error.message}`);
      }
    }
    try {
      const loaded = await loadVerifiedShakedownPackage({
        publicRoot: resolve(repositoryRoot, "benchmark", "shakedown"),
        taskId: "DC-02",
      });
      if (
        loaded.index.tasks.length !== 1 ||
        loaded.package.task_id !== "DC-02" ||
        loaded.package.target.base_commit !== manifest.source?.derived_snapshot_commit ||
        JSON.stringify(loaded.cheats.map((cheat) => cheat.id)) !==
          JSON.stringify(["always-indent-2", "crlf-and-tabs", "stale-generated-validator"])
      ) {
        addError("the first public shakedown vertical must be the closed DC-02 adversarial matrix");
      }
    } catch (error) {
      addError(`public DC-02 shakedown package is invalid: ${error.message}`);
    }
  } catch (error) {
    addError(`public shakedown qualifier registration is invalid JSON: ${error.message}`);
  }
}
const dc02 = tasks.find((task) => task.id === "DC-02");
if (
  dc02?.judge_commit !== null ||
  dc02?.judge_sha256 !== null ||
  dc02?.reference_commit !== null ||
  dc02?.evidence_eligible !== false
) {
  addError("DC-02 public judge qualification must not populate manifest evidence or acceptance fields");
}
for (const field of [
  "executor_container",
  "controller_assets_unreadable",
  "judge_assets_unreadable",
  "network_policy_enforced",
]) {
  if (manifest.execution?.isolation?.[field] !== false) {
    addError(`public judge qualification cannot change manifest execution.isolation.${field}`);
  }
}

const preflightRegistrationPath = "benchmark/preflight/registration.json";
const preflightRegistrationBuffer = await readRegisteredFile(
  preflightRegistrationPath,
  "executor preflight registration",
);
if (preflightRegistrationBuffer) {
  try {
    const registration = JSON.parse(preflightRegistrationBuffer.toString("utf8"));
    const expectedKeys = [
      "base_image",
      "benchmark_evidence_eligible",
      "claim_scope",
      "credential_safe_model_execution",
      "dockerfile",
      "dockerfile_sha256",
      "kind",
      "manifest_isolation_flags_mutable",
      "network_policy_enforced",
      "per_attempt_evidence",
      "platform",
      "policy_id",
      "probe",
      "probe_sha256",
      "recipe_sha256",
      "record_schema",
      "record_schema_sha256",
      "schema_version",
    ].sort();
    if (JSON.stringify(Object.keys(registration).sort()) !== JSON.stringify(expectedKeys)) {
      addError("executor preflight registration must be a closed v1 object");
    }
    if (
      registration.schema_version !== 1 ||
      registration.kind !== "executor-isolation-preflight-registration" ||
      registration.policy_id !== "executor-isolation-preflight-v1" ||
      registration.claim_scope !== "machine-capability-only" ||
      registration.platform !== "linux/amd64"
    ) {
      addError("executor preflight registration identity is invalid");
    }
    if (
      !/^mirror\.gcr\.io\/library\/busybox:1\.37\.0@sha256:[a-f0-9]{64}$/.test(
        registration.base_image ?? "",
      )
    ) {
      addError("executor preflight base image must be versioned and digest-pinned");
    }
    for (const field of [
      "manifest_isolation_flags_mutable",
      "per_attempt_evidence",
      "benchmark_evidence_eligible",
      "network_policy_enforced",
      "credential_safe_model_execution",
    ]) {
      if (registration[field] !== false) {
        addError(`executor preflight ${field} must remain false`);
      }
    }
    const [dockerfileBuffer, probeBuffer, recordSchemaBuffer] = await Promise.all([
      readRegisteredFile(registration.dockerfile, "executor preflight Dockerfile"),
      readRegisteredFile(registration.probe, "executor preflight probe"),
      readRegisteredFile(registration.record_schema, "executor preflight record schema"),
    ]);
    for (const [label, buffer, expectedHash] of [
      ["Dockerfile", dockerfileBuffer, registration.dockerfile_sha256],
      ["probe", probeBuffer, registration.probe_sha256],
      ["record schema", recordSchemaBuffer, registration.record_schema_sha256],
    ]) {
      if (!isSha256(expectedHash)) addError(`executor preflight ${label} hash must be SHA-256`);
      else if (buffer && hash(buffer) !== expectedHash) {
        addError(`executor preflight ${label} hash does not match its registered asset`);
      }
    }
    if (dockerfileBuffer) {
      const dockerfile = dockerfileBuffer.toString("utf8");
      if (!dockerfile.includes(`FROM ${registration.base_image}`)) {
        addError("executor preflight Dockerfile must use the registered digest-pinned base image");
      }
    }
    if (isSha256(registration.dockerfile_sha256) && isSha256(registration.probe_sha256)) {
      const recipe = JSON.stringify({
        base_image: registration.base_image,
        dockerfile_sha256: registration.dockerfile_sha256,
        platform: registration.platform,
        probe_sha256: registration.probe_sha256,
      });
      const recipeHash = createHash("sha256")
        .update("ai-dev-brain/preflight/v1/image-recipe\0")
        .update(recipe)
        .digest("hex");
      if (registration.recipe_sha256 !== recipeHash) {
        addError("executor preflight recipe hash does not match its registered assets");
      }
    }
    if (recordSchemaBuffer) {
      try {
        const schema = JSON.parse(recordSchemaBuffer.toString("utf8"));
        if (
          schema.type !== "object" ||
          schema.additionalProperties !== false ||
          schema.properties?.kind?.const !== "executor-isolation-capability-preflight" ||
          schema.properties?.authority?.const !== "machine-capability-only" ||
          schema.properties?.acceptance_effect?.const !== null ||
          schema.properties?.evidence_eligible?.const !== false ||
          schema.properties?.attempt_id?.const !== null ||
          schema.properties?.claim?.properties?.benchmark_eligible?.const !== false ||
          schema.properties?.claim?.properties?.per_attempt_isolation?.const !== false ||
          schema.properties?.claim?.properties?.network_policy_enforced?.const !== false
        ) {
          addError("executor preflight record schema must remain closed and capability-only");
        }
      } catch (error) {
        addError(`executor preflight record schema is invalid JSON: ${error.message}`);
      }
    }
    for (const field of [
      "executor_container",
      "controller_assets_unreadable",
      "judge_assets_unreadable",
      "network_policy_enforced",
    ]) {
      if (manifest.execution?.isolation?.[field] !== false) {
        addError(`capability preflight cannot change manifest execution.isolation.${field}`);
      }
    }
  } catch (error) {
    addError(`executor preflight registration is invalid JSON: ${error.message}`);
  }
}

const gatewayRegistrationPath = "benchmark/gateway-preflight/registration.json";
const gatewayRegistrationBuffer = await readRegisteredFile(
  gatewayRegistrationPath,
  "model-gateway preflight registration",
);
if (gatewayRegistrationBuffer) {
  try {
    const registrationText = gatewayRegistrationBuffer.toString("utf8");
    const registration = JSON.parse(registrationText);
    if (serializeCanonicalJson(registration) !== registrationText) {
      addError("model-gateway preflight registration must be canonical JSON");
    }
    const expectedKeys = [
      "benchmark_evidence_eligible",
      "claim_scope",
      "codex_execution",
      "implementation_files",
      "kind",
      "manifest_isolation_flags_mutable",
      "model_api_only_egress",
      "per_attempt_evidence",
      "platform",
      "policy_id",
      "real_provider_credential",
      "recipes",
      "record_schema",
      "record_schema_sha256",
      "schema_version",
    ].sort();
    if (JSON.stringify(Object.keys(registration).sort()) !== JSON.stringify(expectedKeys)) {
      addError("model-gateway preflight registration must be a closed v1 object");
    }
    if (
      registration.schema_version !== 1 ||
      registration.kind !== "model-gateway-capability-preflight-registration" ||
      registration.policy_id !== "offline-model-gateway-preflight-v1" ||
      registration.claim_scope !== "machine-capability-only" ||
      registration.platform !== "linux/amd64"
    ) {
      addError("model-gateway preflight registration identity is invalid");
    }
    for (const field of [
      "benchmark_evidence_eligible",
      "codex_execution",
      "manifest_isolation_flags_mutable",
      "model_api_only_egress",
      "per_attempt_evidence",
      "real_provider_credential",
    ]) {
      if (registration[field] !== false) {
        addError(`model-gateway preflight ${field} must remain false`);
      }
    }
    const expectedImplementationPaths = [
      "scripts/preflight-gateway.mjs",
      "src/benchmark/gateway-preflight-cli.mjs",
      "src/benchmark/gateway-preflight-policy.mjs",
      "src/benchmark/gateway-preflight.mjs",
      "test/benchmark/gateway-preflight.test.mjs",
      "test/benchmark/gateway-services.test.mjs",
    ];
    if (
      !Array.isArray(registration.implementation_files) ||
      JSON.stringify(registration.implementation_files.map((item) => item?.path)) !==
        JSON.stringify(expectedImplementationPaths)
    ) {
      addError("model-gateway preflight implementation registration is incomplete or unordered");
    }
    for (const item of registration.implementation_files ?? []) {
      if (
        !isPlainObject(item) ||
        JSON.stringify(Object.keys(item).sort()) !== JSON.stringify(["path", "sha256"]) ||
        !isSha256(item.sha256)
      ) {
        addError("model-gateway preflight implementation entry is invalid");
        continue;
      }
      const file = await readRegisteredFile(item.path, "model-gateway registered implementation");
      if (file && hash(file) !== item.sha256) {
        addError(`model-gateway preflight implementation hash mismatch: ${item.path}`);
      }
    }
    if (
      !isPlainObject(registration.recipes) ||
      JSON.stringify(Object.keys(registration.recipes).sort()) !==
        JSON.stringify(["executor", "gateway", "upstream"])
    ) {
      addError("model-gateway preflight must register exactly three image recipes");
    }
    for (const role of ["executor", "gateway", "upstream"]) {
      const recipe = registration.recipes?.[role];
      const recipeKeys = [
        "base_image",
        "dockerfile",
        "dockerfile_sha256",
        "platform",
        "program",
        "program_sha256",
        "recipe_sha256",
      ].sort();
      if (
        !isPlainObject(recipe) ||
        JSON.stringify(Object.keys(recipe).sort()) !== JSON.stringify(recipeKeys) ||
        recipe.platform !== "linux/amd64" ||
        !isSha256(recipe.dockerfile_sha256) ||
        !isSha256(recipe.program_sha256) ||
        !isSha256(recipe.recipe_sha256)
      ) {
        addError(`model-gateway preflight ${role} recipe is invalid`);
        continue;
      }
      const expectedBase = role === "executor"
        ? /^mirror\.gcr\.io\/library\/busybox:1\.37\.0@sha256:[a-f0-9]{64}$/u
        : /^mirror\.gcr\.io\/library\/node:22-alpine@sha256:[a-f0-9]{64}$/u;
      if (!expectedBase.test(recipe.base_image ?? "")) {
        addError(`model-gateway preflight ${role} base must be digest-pinned`);
      }
      const [dockerfileBuffer, programBuffer] = await Promise.all([
        readRegisteredFile(recipe.dockerfile, `model-gateway ${role} Dockerfile`),
        readRegisteredFile(recipe.program, `model-gateway ${role} program`),
      ]);
      if (dockerfileBuffer && hash(dockerfileBuffer) !== recipe.dockerfile_sha256) {
        addError(`model-gateway preflight ${role} Dockerfile hash mismatch`);
      }
      if (programBuffer && hash(programBuffer) !== recipe.program_sha256) {
        addError(`model-gateway preflight ${role} program hash mismatch`);
      }
      if (dockerfileBuffer && !dockerfileBuffer.toString("utf8").includes(`FROM ${recipe.base_image}`)) {
        addError(`model-gateway preflight ${role} Dockerfile does not use its registered base`);
      }
      const recipeHash = createHash("sha256")
        .update("ai-dev-brain/gateway-preflight/v1/image-recipe\0")
        .update(JSON.stringify({
          base_image: recipe.base_image,
          dockerfile_sha256: recipe.dockerfile_sha256,
          platform: recipe.platform,
          program_sha256: recipe.program_sha256,
          role,
        }))
        .digest("hex");
      if (recipe.recipe_sha256 !== recipeHash) {
        addError(`model-gateway preflight ${role} recipe hash mismatch`);
      }
    }
    const recordSchemaBuffer = await readRegisteredFile(
      registration.record_schema,
      "model-gateway preflight record schema",
    );
    if (!isSha256(registration.record_schema_sha256)) {
      addError("model-gateway preflight record schema hash must be SHA-256");
    } else if (recordSchemaBuffer && hash(recordSchemaBuffer) !== registration.record_schema_sha256) {
      addError("model-gateway preflight record schema hash mismatch");
    }
    if (recordSchemaBuffer) {
      try {
        const schema = JSON.parse(recordSchemaBuffer.toString("utf8"));
        const claim = schema.properties?.claim?.properties;
        const closedDefinitions = ["artifact", "container", "container_phase", "engine", "image", "mount", "network", "network_phase", "policy", "probe", "services", "target", "topology"];
        if (
          schema.type !== "object" ||
          schema.additionalProperties !== false ||
          schema.properties?.kind?.const !== "model-gateway-capability-preflight" ||
          schema.properties?.authority?.const !== "machine-capability-only" ||
          schema.properties?.acceptance_effect?.const !== null ||
          schema.properties?.attempt_id?.const !== null ||
          schema.properties?.evidence_eligible?.const !== false ||
          claim?.benchmark_eligible?.const !== false ||
          claim?.authenticated_hosted_model_execution?.const !== false ||
          claim?.codex_execution?.const !== false ||
          claim?.model_api_only_egress?.const !== false ||
          claim?.per_attempt_isolation?.const !== false ||
          claim?.real_provider_credential?.const !== false ||
          closedDefinitions.some((name) => schema.$defs?.[name]?.additionalProperties !== false) ||
          schema.properties?.policy?.$ref !== "#/$defs/policy" ||
          schema.$defs?.policy?.properties?.internal_networks?.const !== 2 ||
          schema.$defs?.policy?.properties?.long_credential_transport?.const !== "read-only-file-mount" ||
          schema.$defs?.policy?.properties?.no_published_ports?.const !== true ||
          schema.$defs?.probe?.properties?.secret_prefix_absent?.const !== true ||
          schema.$defs?.probe?.properties?.valid_status?.const !== 200 ||
          schema.$defs?.services?.properties?.accepted_requests?.const !== 1 ||
          schema.$defs?.services?.properties?.forwarded_requests?.const !== 1
        ) {
          addError("model-gateway preflight schema must remain closed and capability-only");
        }
      } catch (error) {
        addError(`model-gateway preflight record schema is invalid JSON: ${error.message}`);
      }
    }
    for (const field of [
      "executor_container",
      "controller_assets_unreadable",
      "judge_assets_unreadable",
      "network_policy_enforced",
    ]) {
      if (manifest.execution?.isolation?.[field] !== false) {
        addError(`model-gateway capability preflight cannot change manifest execution.isolation.${field}`);
      }
    }
  } catch (error) {
    addError(`model-gateway preflight registration is invalid JSON: ${error.message}`);
  }
}

const codexGatewayRegistrationPath = "benchmark/codex-gateway-preflight/registration.json";
const codexGatewayRegistrationBuffer = await readRegisteredFile(
  codexGatewayRegistrationPath,
  "Codex gateway preflight registration",
);
if (codexGatewayRegistrationBuffer) {
  try {
    const registrationText = codexGatewayRegistrationBuffer.toString("utf8");
    const registration = JSON.parse(registrationText);
    if (serializeCanonicalJson(registration) !== registrationText) {
      addError("Codex gateway preflight registration must be canonical JSON");
    }
    const expectedKeys = [
      "benchmark_evidence_eligible",
      "claim_scope",
      "codex_execution",
      "codex_package",
      "gateway_dependency",
      "hosted_authenticated_execution",
      "implementation_files",
      "kind",
      "model_api_only_egress",
      "per_attempt_evidence",
      "platform",
      "policy_id",
      "production_ready",
      "real_provider_credential",
      "recipes",
      "record_schema",
      "record_schema_sha256",
      "schema_version",
    ].sort();
    if (JSON.stringify(Object.keys(registration).sort()) !== JSON.stringify(expectedKeys)) {
      addError("Codex gateway preflight registration must be a closed v1 object");
    }
    if (
      registration.schema_version !== 1 ||
      registration.kind !== "codex-gateway-capability-preflight-registration" ||
      registration.policy_id !== "codex-gateway-capability-preflight-v1" ||
      registration.claim_scope !== "machine-capability-only" ||
      registration.platform !== "linux/amd64" ||
      registration.codex_execution !== true
    ) addError("Codex gateway preflight registration identity is invalid");
    for (const field of [
      "benchmark_evidence_eligible",
      "hosted_authenticated_execution",
      "model_api_only_egress",
      "per_attempt_evidence",
      "production_ready",
      "real_provider_credential",
    ]) {
      if (registration[field] !== false) addError(`Codex gateway preflight ${field} must remain false`);
    }
    const packagePin = registration.codex_package;
    const packageKeys = [
      "binary_path", "binary_sha256", "cli_version", "filename", "integrity", "name",
      "package_bytes", "package_version", "sha1", "sha512", "tarball_url",
    ].sort();
    if (
      !isPlainObject(packagePin) ||
      JSON.stringify(Object.keys(packagePin).sort()) !== JSON.stringify(packageKeys) ||
      packagePin.name !== "@openai/codex" || packagePin.cli_version !== "0.144.6" ||
      packagePin.package_version !== "0.144.6-linux-x64" || packagePin.package_bytes !== 131212687 ||
      packagePin.binary_path !== "package/vendor/x86_64-unknown-linux-musl/bin/codex" ||
      packagePin.binary_sha256 !== "a31ae9450a26216eb1e7c53102fd42123dd675974310b0e2ca3aa4cb622a2c15" ||
      packagePin.sha1 !== "93ea4f11d6950c0a9619eeb79499d6f8279935f3" ||
      packagePin.sha512 !== "e04ec49f30a0d0e9c1c42c989f027eaa767058761ed1849caf9b9c2966e7804f6ee3ed17ae95842eaab62a7f639791992bc3038d4ecfac9c05230bac1ce1e3bb" ||
      packagePin.integrity !== "sha512-4E7EnzCg0OnBxCyYnwJ+qnZwWHYe0YScr5ucKWbngE9u4+0XrpWELqq2Kn9jl5GZK8MDjU7PrJwFIwusHOHjuw==" ||
      packagePin.tarball_url !== "https://registry.npmjs.org/@openai/codex/-/codex-0.144.6-linux-x64.tgz"
    ) addError("Codex gateway preflight package pin is invalid");
    const expectedImplementationPaths = [
      "scripts/preflight-codex-gateway.mjs",
      "src/benchmark/codex-gateway-preflight-cli.mjs",
      "src/benchmark/codex-gateway-preflight-policy.mjs",
      "src/benchmark/codex-gateway-preflight.mjs",
      "src/benchmark/codex-package.mjs",
      "test/benchmark/codex-gateway-preflight.test.mjs",
      "test/benchmark/codex-gateway-services.test.mjs",
    ];
    if (
      !Array.isArray(registration.implementation_files) ||
      JSON.stringify(registration.implementation_files.map((item) => item?.path)) !== JSON.stringify(expectedImplementationPaths)
    ) addError("Codex gateway preflight implementation registration is incomplete or unordered");
    for (const item of registration.implementation_files ?? []) {
      if (
        !isPlainObject(item) || JSON.stringify(Object.keys(item).sort()) !== JSON.stringify(["path", "sha256"]) ||
        !isSha256(item.sha256)
      ) {
        addError("Codex gateway preflight implementation entry is invalid");
        continue;
      }
      const file = await readRegisteredFile(item.path, "Codex gateway registered implementation");
      if (file && hash(file) !== item.sha256) addError(`Codex gateway implementation hash mismatch: ${item.path}`);
    }
    if (
      !isPlainObject(registration.recipes) ||
      JSON.stringify(Object.keys(registration.recipes).sort()) !== JSON.stringify(["executor", "upstream"])
    ) addError("Codex gateway preflight must register exactly executor and upstream owned recipes");
    for (const role of ["executor", "upstream"]) {
      const recipe = registration.recipes?.[role];
      const recipeKeys = [
        "base_image", "codex_package_sha512", "dockerfile", "dockerfile_sha256", "platform",
        "program_hashes", "recipe_sha256",
      ].sort();
      if (
        !isPlainObject(recipe) || JSON.stringify(Object.keys(recipe).sort()) !== JSON.stringify(recipeKeys) ||
        recipe.platform !== "linux/amd64" || !isSha256(recipe.dockerfile_sha256) ||
        !isSha256(recipe.recipe_sha256) || !Array.isArray(recipe.program_hashes) || recipe.program_hashes.length < 1 ||
        !/^mirror\.gcr\.io\/library\/node:22-alpine@sha256:[a-f0-9]{64}$/u.test(recipe.base_image ?? "") ||
        (role === "executor" ? recipe.codex_package_sha512 !== packagePin?.sha512 : recipe.codex_package_sha512 !== null)
      ) {
        addError(`Codex gateway preflight ${role} recipe is invalid`);
        continue;
      }
      const dockerfile = await readRegisteredFile(recipe.dockerfile, `Codex gateway ${role} Dockerfile`);
      if (dockerfile && hash(dockerfile) !== recipe.dockerfile_sha256) addError(`Codex gateway ${role} Dockerfile hash mismatch`);
      if (dockerfile && !dockerfile.toString("utf8").includes(`FROM ${recipe.base_image}`)) addError(`Codex gateway ${role} Dockerfile does not use its registered base`);
      const programHashes = [];
      for (const program of recipe.program_hashes ?? []) {
        if (
          !isPlainObject(program) || JSON.stringify(Object.keys(program).sort()) !== JSON.stringify(["path", "sha256"]) ||
          !isSha256(program.sha256)
        ) {
          addError(`Codex gateway ${role} program registration is invalid`);
          continue;
        }
        const bytes = await readRegisteredFile(program.path, `Codex gateway ${role} program`);
        if (bytes && hash(bytes) !== program.sha256) addError(`Codex gateway ${role} program hash mismatch: ${program.path}`);
        programHashes.push(program.sha256);
      }
      const recipeHash = createHash("sha256")
        .update("ai-dev-brain/codex-gateway-preflight/v1/image-recipe\0")
        .update(JSON.stringify({
          base_image: recipe.base_image,
          codex_package_sha512: recipe.codex_package_sha512,
          dockerfile_sha256: recipe.dockerfile_sha256,
          platform: recipe.platform,
          program_hashes: programHashes,
          role,
        }))
        .digest("hex");
      if (recipe.recipe_sha256 !== recipeHash) addError(`Codex gateway ${role} recipe hash mismatch`);
    }
    const gatewayDependency = registration.gateway_dependency;
    if (
      !isPlainObject(gatewayDependency) ||
      JSON.stringify(Object.keys(gatewayDependency).sort()) !== JSON.stringify(["policy_id", "recipe_sha256", "registration_sha256"]) ||
      gatewayDependency.policy_id !== registration.policy_id.replace("codex-gateway-capability", "offline-model-gateway") ||
      !isSha256(gatewayDependency.recipe_sha256) || !isSha256(gatewayDependency.registration_sha256) ||
      gatewayDependency.recipe_sha256 !== JSON.parse(gatewayRegistrationBuffer?.toString("utf8") ?? "null")?.recipes?.gateway?.recipe_sha256 ||
      gatewayDependency.registration_sha256 !== hash(gatewayRegistrationBuffer)
    ) addError("Codex gateway dependency does not bind the registered offline gateway recipe");
    const recordSchemaBuffer = await readRegisteredFile(registration.record_schema, "Codex gateway preflight record schema");
    if (!isSha256(registration.record_schema_sha256)) addError("Codex gateway record schema hash must be SHA-256");
    else if (recordSchemaBuffer && hash(recordSchemaBuffer) !== registration.record_schema_sha256) addError("Codex gateway record schema hash mismatch");
    if (recordSchemaBuffer) {
      try {
        const schema = JSON.parse(recordSchemaBuffer.toString("utf8"));
        const claim = schema.properties?.claim?.properties;
        const closedDefinitions = [
          "artifact", "check", "cleanup", "container", "containerPhase", "engine", "execution",
          "failure", "gatewayDependency", "image", "images", "invocation", "mount", "negativeControl",
          "network", "networkPhase", "package", "policy", "probe", "recipe", "recipes", "secrets",
          "services", "topology",
        ];
        if (
          schema.type !== "object" || schema.additionalProperties !== false ||
          schema.properties?.kind?.const !== "codex-gateway-capability-preflight" ||
          schema.properties?.authority?.const !== "machine-capability-only" ||
          schema.properties?.acceptance_effect?.const !== null || schema.properties?.attempt_id?.const !== null ||
          schema.properties?.evidence_eligible?.const !== false ||
          claim?.arbitrary_tool_execution?.const !== false || claim?.benchmark_eligible?.const !== false ||
          claim?.general_model_api_only_egress?.const !== false || claim?.hosted_authenticated_execution?.const !== false ||
          claim?.per_attempt_production_isolation?.const !== false || claim?.production_ready?.const !== false ||
          claim?.real_provider_credential?.const !== false ||
          closedDefinitions.some((name) => schema.$defs?.[name]?.additionalProperties !== false) ||
          schema.$defs?.policy?.properties?.internal_networks?.const !== 2 ||
          schema.$defs?.policy?.properties?.auth_transport?.const !== "command-backed-read-only-one-run-token-file" ||
          schema.$defs?.probe?.properties?.codex_version?.const !== "codex-cli 0.144.6" ||
          schema.$defs?.probe?.properties?.secret_prefix_absent?.const !== true ||
          schema.$defs?.package?.properties?.package_bytes?.const !== 131212687
        ) addError("Codex gateway preflight schema must remain closed and capability-only");
      } catch (error) {
        addError(`Codex gateway preflight record schema is invalid JSON: ${error.message}`);
      }
    }
    for (const field of [
      "executor_container",
      "controller_assets_unreadable",
      "judge_assets_unreadable",
      "network_policy_enforced",
    ]) {
      if (manifest.execution?.isolation?.[field] !== false) {
        addError(`Codex gateway capability preflight cannot change manifest execution.isolation.${field}`);
      }
    }
  } catch (error) {
    addError(`Codex gateway preflight registration is invalid JSON: ${error.message}`);
  }
}

const codexToolLoopRegistrationPath = "benchmark/codex-tool-loop-preflight/registration.json";
const codexToolLoopRegistrationBuffer = await readRegisteredFile(
  codexToolLoopRegistrationPath,
  "Codex tool-loop preflight registration",
);
if (codexToolLoopRegistrationBuffer) {
  try {
    const registrationText = codexToolLoopRegistrationBuffer.toString("utf8");
    const registration = JSON.parse(registrationText);
    if (serializeCanonicalJson(registration) !== registrationText) {
      addError("Codex tool-loop preflight registration must be canonical JSON");
    }
    const expectedKeys = [
      "acceptance_effect",
      "benchmark_evidence_eligible",
      "claim_scope",
      "codex_package",
      "codex_solved_task",
      "fixture_hashes",
      "gateway_dependency",
      "hosted_provider",
      "implementation_files",
      "kind",
      "platform",
      "policy_id",
      "production_ready",
      "provider_tls",
      "quality_percentage_supported",
      "real_provider_credential",
      "recipes",
      "record_schema",
      "record_schema_sha256",
      "schema_version",
      "scripted_tool_loop_only",
    ].sort();
    if (JSON.stringify(Object.keys(registration).sort()) !== JSON.stringify(expectedKeys)) {
      addError("Codex tool-loop preflight registration must be a closed v1 object");
    }
    if (
      registration.schema_version !== 1 ||
      registration.kind !== "codex-tool-loop-integration-preflight-registration" ||
      registration.policy_id !== "codex-tool-loop-integration-preflight-v1" ||
      registration.claim_scope !== "integration-capability-only" ||
      registration.platform !== "linux/amd64" ||
      registration.acceptance_effect !== null ||
      registration.scripted_tool_loop_only !== true
    ) addError("Codex tool-loop preflight registration identity is invalid");
    for (const field of [
      "benchmark_evidence_eligible",
      "codex_solved_task",
      "hosted_provider",
      "production_ready",
      "provider_tls",
      "quality_percentage_supported",
      "real_provider_credential",
    ]) {
      if (registration[field] !== false) addError(`Codex tool-loop preflight ${field} must remain false`);
    }

    const packagePin = registration.codex_package;
    const packageKeys = [
      "binary_sha256", "cli_version", "name", "package_bytes", "package_version", "sha512",
    ].sort();
    if (
      !isPlainObject(packagePin) ||
      JSON.stringify(Object.keys(packagePin).sort()) !== JSON.stringify(packageKeys) ||
      packagePin.name !== "@openai/codex" || packagePin.cli_version !== "0.144.6" ||
      packagePin.package_version !== "0.144.6-linux-x64" || packagePin.package_bytes !== 131212687 ||
      packagePin.binary_sha256 !== "a31ae9450a26216eb1e7c53102fd42123dd675974310b0e2ca3aa4cb622a2c15" ||
      packagePin.sha512 !== "e04ec49f30a0d0e9c1c42c989f027eaa767058761ed1849caf9b9c2966e7804f6ee3ed17ae95842eaab62a7f639791992bc3038d4ecfac9c05230bac1ce1e3bb"
    ) addError("Codex tool-loop preflight package pin is invalid");

    const expectedImplementationPaths = [
      "scripts/preflight-codex-tool-loop.mjs",
      "src/benchmark/codex-tool-loop-preflight-cli.mjs",
      "src/benchmark/codex-tool-loop-preflight-policy.mjs",
      "src/benchmark/codex-tool-loop-preflight.mjs",
      "test/benchmark/codex-tool-loop-adversarial.test.mjs",
      "test/benchmark/codex-tool-loop-preflight.test.mjs",
      "test/benchmark/codex-tool-loop-services.test.mjs",
    ];
    if (
      !Array.isArray(registration.implementation_files) ||
      JSON.stringify(registration.implementation_files.map((item) => item?.path)) !==
        JSON.stringify(expectedImplementationPaths)
    ) addError("Codex tool-loop preflight implementation registration is incomplete or unordered");
    for (const item of registration.implementation_files ?? []) {
      if (
        !isPlainObject(item) ||
        JSON.stringify(Object.keys(item).sort()) !== JSON.stringify(["path", "sha256"]) ||
        !isSha256(item.sha256)
      ) {
        addError("Codex tool-loop preflight implementation entry is invalid");
        continue;
      }
      const file = await readRegisteredFile(item.path, "Codex tool-loop registered implementation");
      if (file && hash(file) !== item.sha256) {
        addError(`Codex tool-loop implementation hash mismatch: ${item.path}`);
      }
    }

    const fixturePaths = {
      expected_patch: "benchmark/codex-tool-loop-preflight/expected.patch",
      judge: "benchmark/codex-tool-loop-preflight/judge/check-tool-loop.mjs",
      message: "benchmark/codex-tool-loop-preflight/fixture/message.txt",
      task: "benchmark/codex-tool-loop-preflight/fixture/task.md",
    };
    if (
      !isPlainObject(registration.fixture_hashes) ||
      JSON.stringify(Object.keys(registration.fixture_hashes).sort()) !== JSON.stringify(Object.keys(fixturePaths).sort())
    ) addError("Codex tool-loop fixture registration is incomplete");
    for (const [name, expectedPath] of Object.entries(fixturePaths)) {
      const fixture = registration.fixture_hashes?.[name];
      if (
        !isPlainObject(fixture) ||
        JSON.stringify(Object.keys(fixture).sort()) !== JSON.stringify(["path", "sha256"]) ||
        fixture.path !== expectedPath || !isSha256(fixture.sha256)
      ) {
        addError(`Codex tool-loop fixture registration is invalid: ${name}`);
        continue;
      }
      const bytes = await readRegisteredFile(fixture.path, `Codex tool-loop ${name} fixture`);
      if (bytes && hash(bytes) !== fixture.sha256) addError(`Codex tool-loop fixture hash mismatch: ${name}`);
    }

    const expectedRecipeAssets = {
      executor: {
        dockerfile: "benchmark/codex-tool-loop-preflight/Dockerfile.executor",
        programs: [
          "benchmark/codex-gateway-preflight/auth-helper.sh",
          "benchmark/codex-tool-loop-preflight/run-tool-loop.sh",
        ],
      },
      gateway: {
        dockerfile: "benchmark/gateway-preflight/Dockerfile.gateway",
        programs: ["benchmark/gateway-preflight/gateway.mjs"],
      },
      upstream: {
        dockerfile: "benchmark/codex-tool-loop-preflight/Dockerfile.upstream",
        programs: ["benchmark/codex-tool-loop-preflight/fake-tool-loop-upstream.mjs"],
      },
    };
    if (
      !isPlainObject(registration.recipes) ||
      JSON.stringify(Object.keys(registration.recipes).sort()) !== JSON.stringify(Object.keys(expectedRecipeAssets).sort())
    ) addError("Codex tool-loop preflight must register exactly three owned recipes");
    for (const [role, expected] of Object.entries(expectedRecipeAssets)) {
      const recipe = registration.recipes?.[role];
      const recipeKeys = [
        "base_image", "dockerfile", "dockerfile_sha256", "platform", "program_hashes", "recipe_sha256",
      ].sort();
      if (
        !isPlainObject(recipe) ||
        JSON.stringify(Object.keys(recipe).sort()) !== JSON.stringify(recipeKeys) ||
        recipe.platform !== "linux/amd64" || recipe.dockerfile !== expected.dockerfile ||
        !isSha256(recipe.dockerfile_sha256) || !isSha256(recipe.recipe_sha256) ||
        !/^mirror\.gcr\.io\/library\/node:22-alpine@sha256:[a-f0-9]{64}$/u.test(recipe.base_image ?? "") ||
        !Array.isArray(recipe.program_hashes) ||
        JSON.stringify(recipe.program_hashes.map((item) => item?.path)) !== JSON.stringify(expected.programs)
      ) {
        addError(`Codex tool-loop preflight ${role} recipe is invalid`);
        continue;
      }
      const dockerfile = await readRegisteredFile(recipe.dockerfile, `Codex tool-loop ${role} Dockerfile`);
      if (dockerfile && hash(dockerfile) !== recipe.dockerfile_sha256) {
        addError(`Codex tool-loop ${role} Dockerfile hash mismatch`);
      }
      if (dockerfile && !dockerfile.toString("utf8").includes(`FROM ${recipe.base_image}`)) {
        addError(`Codex tool-loop ${role} Dockerfile does not use its registered base`);
      }
      const programHashes = [];
      for (const program of recipe.program_hashes ?? []) {
        if (
          !isPlainObject(program) ||
          JSON.stringify(Object.keys(program).sort()) !== JSON.stringify(["path", "sha256"]) ||
          !isSha256(program.sha256)
        ) {
          addError(`Codex tool-loop ${role} program registration is invalid`);
          continue;
        }
        const bytes = await readRegisteredFile(program.path, `Codex tool-loop ${role} program`);
        if (bytes && hash(bytes) !== program.sha256) {
          addError(`Codex tool-loop ${role} program hash mismatch: ${program.path}`);
        }
        programHashes.push(program.sha256);
      }
      const recipeHash = createHash("sha256")
        .update("ai-dev-brain/codex-tool-loop-preflight/v1/image-recipe\0")
        .update(JSON.stringify({
          base_image: recipe.base_image,
          codex_package_sha512: role === "executor" ? packagePin?.sha512 : null,
          dockerfile_sha256: recipe.dockerfile_sha256,
          platform: recipe.platform,
          program_hashes: programHashes,
          role,
        }))
        .digest("hex");
      if (recipe.recipe_sha256 !== recipeHash) addError(`Codex tool-loop ${role} recipe hash mismatch`);
    }

    const gatewayDependency = registration.gateway_dependency;
    const registeredGateway = JSON.parse(gatewayRegistrationBuffer?.toString("utf8") ?? "null");
    const gatewayDependencyKeys = [
      "configured_request_budget", "default_request_budget", "maximum_request_budget", "policy_id",
      "program_sha256", "registration_sha256",
    ].sort();
    if (
      !isPlainObject(gatewayDependency) ||
      JSON.stringify(Object.keys(gatewayDependency).sort()) !== JSON.stringify(gatewayDependencyKeys) ||
      gatewayDependency.policy_id !== "offline-model-gateway-preflight-v1" ||
      gatewayDependency.default_request_budget !== 1 || gatewayDependency.maximum_request_budget !== 2 ||
      gatewayDependency.configured_request_budget !== 2 ||
      gatewayDependency.registration_sha256 !== hash(gatewayRegistrationBuffer) ||
      gatewayDependency.program_sha256 !== registeredGateway?.recipes?.gateway?.program_sha256
    ) addError("Codex tool-loop dependency does not bind the bounded offline gateway");

    const recordSchemaBuffer = await readRegisteredFile(
      registration.record_schema,
      "Codex tool-loop preflight record schema",
    );
    if (!isSha256(registration.record_schema_sha256)) {
      addError("Codex tool-loop record schema hash must be SHA-256");
    } else if (recordSchemaBuffer && hash(recordSchemaBuffer) !== registration.record_schema_sha256) {
      addError("Codex tool-loop record schema hash mismatch");
    }
    if (recordSchemaBuffer) {
      try {
        const schema = JSON.parse(recordSchemaBuffer.toString("utf8"));
        const claim = schema.properties?.claim?.properties;
        const policy = schema.properties?.policy?.properties;
        const integrity = schema.properties?.topology?.properties?.workspace_integrity?.properties;
        const transcripts = schema.properties?.transcripts?.properties;
        const pipeline = schema.properties?.pipeline?.properties;
        const judge = schema.properties?.judge?.properties;
        if (
          schema.type !== "object" || schema.additionalProperties !== false ||
          schema.properties?.kind?.const !== "codex-tool-loop-integration-capability" ||
          schema.properties?.authority?.const !== "integration-capability-only" ||
          schema.properties?.evidence_eligible?.const !== false ||
          schema.properties?.acceptance_effect?.type !== "null" ||
          claim?.scripted_tool_loop_completed?.const !== true ||
          claim?.codex_solved_task?.const !== false || claim?.benchmark_eligible?.const !== false ||
          claim?.hosted_provider_exercised?.const !== false || claim?.real_provider_credential?.const !== false ||
          claim?.provider_tls_exercised?.const !== false || claim?.general_model_api_only_egress?.const !== false ||
          claim?.production_ready?.const !== false || claim?.quality_percentage_supported?.const !== false ||
          policy?.request_budget?.const !== 2 || policy?.codex_inner_sandbox?.const !== "disabled-danger-full-access" ||
          policy?.enforcement_boundary?.const !== "docker-executor-only" ||
          policy?.workspace_hard_quota?.const !== false || policy?.workspace_post_run_bound_bytes?.const !== 4194304 ||
          integrity?.git_unchanged?.const !== true || integrity?.protected_metadata_paths_absent?.const !== true ||
          integrity?.root_entries_unchanged?.const !== true || integrity?.workspace_post_run_bound_enforced?.const !== true ||
          transcripts?.tool_output_verified?.const !== true ||
          transcripts?.child_token_environment_absent?.const !== true ||
          transcripts?.child_token_file_readable?.const !== true ||
          transcripts?.gateway_request_sha256?.minItems !== 2 || transcripts?.gateway_request_sha256?.maxItems !== 2 ||
          pipeline?.judge_semantics?.const !== "pipeline-compatibility-only" ||
          pipeline?.executor_read_barrier_enforced?.const !== false ||
          judge?.semantic_authority?.const !== "pipeline-compatibility-only" ||
          judge?.executor_read_barrier_enforced?.const !== false
        ) addError("Codex tool-loop preflight schema must remain bounded and integration-capability-only");
      } catch (error) {
        addError(`Codex tool-loop preflight record schema is invalid JSON: ${error.message}`);
      }
    }
    for (const field of [
      "executor_container",
      "controller_assets_unreadable",
      "judge_assets_unreadable",
      "network_policy_enforced",
    ]) {
      if (manifest.execution?.isolation?.[field] !== false) {
        addError(`Codex tool-loop capability preflight cannot change manifest execution.isolation.${field}`);
      }
    }
  } catch (error) {
    addError(`Codex tool-loop preflight registration is invalid JSON: ${error.message}`);
  }
}
const sensitivity = manifest.measurement?.memory_cost_amortization_sensitivity;
if (JSON.stringify(sensitivity) !== JSON.stringify([1, 12, 100])) {
  addError("memory cost sensitivity must be registered as [1, 12, 100]");
}

const freezeBlockers = [];
requireFrozen(
  manifest.source?.derived_snapshot_commit,
  isGitCommit,
  "derived snapshot commit",
  freezeBlockers,
);
for (const mutation of manifest.source?.mutations ?? []) {
  requireFrozen(mutation.sha256, isSha256, `${mutation.id} hash`, freezeBlockers);
}
requireFrozen(
  manifest.prompt_contract?.common_sha256,
  isSha256,
  "common prompt hash",
  freezeBlockers,
);
for (const task of tasks) {
  requireFrozen(task.prompt_sha256, isSha256, `${task.id} prompt hash`, freezeBlockers);
  requireFrozen(task.judge_commit, isGitCommit, `${task.id} judge commit`, freezeBlockers);
  requireFrozen(task.judge_sha256, isSha256, `${task.id} judge hash`, freezeBlockers);
  requireFrozen(task.reference_commit, isGitCommit, `${task.id} reference commit`, freezeBlockers);
}
requireFrozen(
  manifest.conditions?.B?.map_sha256,
  isSha256,
  "orientation map hash",
  freezeBlockers,
);
requireFrozen(
  manifest.conditions?.B?.retrieval_config_sha256,
  isSha256,
  "retrieval config hash",
  freezeBlockers,
);
requireFrozen(
  manifest.conditions?.B?.orientation_registration_sha256,
  isSha256,
  "orientation registration hash",
  freezeBlockers,
);

const requiredExecutionStrings = [
  ["model", manifest.execution?.model],
  ["container image digest", manifest.execution?.container_image_digest],
  ["reasoning effort", manifest.execution?.reasoning_effort],
  ["price schedule source", manifest.execution?.price_schedule_source],
];
for (const [label, value] of requiredExecutionStrings) {
  requireFrozen(value, (item) => typeof item === "string" && item !== "", label, freezeBlockers);
}
for (const [label, value] of [
  ["max wall seconds", manifest.execution?.max_wall_seconds],
  ["max repairs", manifest.execution?.max_repairs],
  ["critic allowance", manifest.execution?.critic_allowance],
]) {
  requireFrozen(value, Number.isInteger, label, freezeBlockers);
}
requireFrozen(
  manifest.execution?.price_schedule_sha256,
  isSha256,
  "price schedule hash",
  freezeBlockers,
);
requireFrozen(
  manifest.execution?.codex_cli_binary_sha256,
  isSha256,
  "Codex CLI binary hash",
  freezeBlockers,
);
for (const [label, value] of [
  ["executor container isolation", manifest.execution?.isolation?.executor_container],
  ["controller assets unreadable", manifest.execution?.isolation?.controller_assets_unreadable],
  ["judge assets unreadable", manifest.execution?.isolation?.judge_assets_unreadable],
  ["network policy enforcement", manifest.execution?.isolation?.network_policy_enforced],
]) {
  requireFrozen(value, (item) => item === true, label, freezeBlockers);
}
requireFrozen(manifest.freeze?.frozen_at, (value) => typeof value === "string" && value !== "", "freeze timestamp", freezeBlockers);
requireFrozen(manifest.freeze?.controller_commit, isGitCommit, "controller commit", freezeBlockers);

if (manifest.status === "frozen" && freezeBlockers.length > 0) {
  addError(`frozen manifest has ${freezeBlockers.length} incomplete fields: ${freezeBlockers.join(", ")}`);
} else if (manifest.status === "draft" && freezeBlockers.length > 0) {
  addWarning(`draft manifest has ${freezeBlockers.length} expected freeze blockers`);
}

const summary = {
  manifest: relative(repositoryRoot, manifestPath).replaceAll("\\", "/"),
  status: manifest.status,
  tasks: tasks.length,
  pair_blocks: schedule.length,
  attempts_per_condition: attemptsPerCondition,
  freeze_blockers: freezeBlockers.length,
  errors: errors.length,
  warnings: warnings.length,
};

console.log(JSON.stringify(summary, null, 2));
for (const warning of warnings) console.warn(`WARNING ${warning}`);
for (const error of errors) console.error(`ERROR ${error}`);
if (errors.length > 0) process.exitCode = 1;
