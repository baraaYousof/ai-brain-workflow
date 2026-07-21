import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";
import {
  chmod,
  copyFile,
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
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { runBoundedProcess } from "./bounded-process.mjs";
import { hashFileSha256 } from "./codex-adapter.mjs";
import { CodexEventCollector } from "./codex-events.mjs";
import { CODEX_PREFLIGHT_PACKAGE, verifyCodexPackageFile } from "./codex-package.mjs";
import {
  CODEX_TOOL_LOOP_LIMITATIONS,
  CODEX_TOOL_LOOP_MODEL,
  CODEX_TOOL_LOOP_POLICY,
  CODEX_TOOL_LOOP_REQUEST_BUDGET,
  CodexToolLoopPreflightError,
  buildCodexToolLoopContainerArguments,
  buildCodexToolLoopNetworkArguments,
  codexToolLoopEnvironment,
  codexToolLoopInvocationArguments,
  computeCodexToolLoopRecipe,
  publicCodexToolLoopPolicy,
  toolLoopSha256,
} from "./codex-tool-loop-preflight-policy.mjs";
import {
  prepareAttemptEvidenceDirectory,
  serializeCanonicalJson,
  verifyAttemptEvidenceBundle,
  writeAttemptEvidenceBundle,
} from "./evidence-bundle.mjs";
import { captureWorktreeChanges, createGitEnvironment, runGitCommand } from "./git-attempt.mjs";
import { runPrecommittedJudge, verifyJudgeResult } from "./judge-runner.mjs";
import { replayAttemptPatch, verifyPatchReplayRecord } from "./patch-replay.mjs";
import { resolveDockerExecutable } from "./isolation-preflight.mjs";

const RECORD_NAME = "codex-tool-loop-preflight.json";
const RECORD_HASH_NAME = "codex-tool-loop-preflight.sha256";
const RUN_ID_PATTERN = /^codex-tool-loop-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const GIT_COMMIT_PATTERN = /^[a-f0-9]{40}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const CONTAINER_ID_PATTERN = /^[a-f0-9]{64}$/u;
const TARGET_TASK_ID = "SYNTH-TOOL-LOOP";
const TARGET_BENCHMARK_ID = "synthetic-tool-loop-v1";
const MAX_SYNTHETIC_WORKSPACE_BYTES = 4 * 1024 * 1024;
const MAX_SYNTHETIC_WORKSPACE_FILES = 512;
const IMPLEMENTATION_FILES = Object.freeze([
  "scripts/preflight-codex-tool-loop.mjs",
  "src/benchmark/codex-tool-loop-preflight-cli.mjs",
  "src/benchmark/codex-tool-loop-preflight-policy.mjs",
  "src/benchmark/codex-tool-loop-preflight.mjs",
  "test/benchmark/codex-tool-loop-adversarial.test.mjs",
  "test/benchmark/codex-tool-loop-preflight.test.mjs",
  "test/benchmark/codex-tool-loop-services.test.mjs",
]);
const ASSETS = Object.freeze({
  executor: Object.freeze({
    dockerfile: "benchmark/codex-tool-loop-preflight/Dockerfile.executor",
    programs: Object.freeze([
      "benchmark/codex-gateway-preflight/auth-helper.sh",
      "benchmark/codex-tool-loop-preflight/run-tool-loop.sh",
    ]),
  }),
  gateway: Object.freeze({
    dockerfile: "benchmark/gateway-preflight/Dockerfile.gateway",
    programs: Object.freeze(["benchmark/gateway-preflight/gateway.mjs"]),
  }),
  upstream: Object.freeze({
    dockerfile: "benchmark/codex-tool-loop-preflight/Dockerfile.upstream",
    programs: Object.freeze([
      "benchmark/codex-tool-loop-preflight/fake-tool-loop-upstream.mjs",
    ]),
  }),
});
const SUPPORT_ASSETS = Object.freeze({
  expectedPatch: "benchmark/codex-tool-loop-preflight/expected.patch",
  judge: "benchmark/codex-tool-loop-preflight/judge/check-tool-loop.mjs",
  message: "benchmark/codex-tool-loop-preflight/fixture/message.txt",
  registration: "benchmark/codex-tool-loop-preflight/registration.json",
  schema: "benchmark/schemas/codex-tool-loop-integration-preflight.schema.json",
  task: "benchmark/codex-tool-loop-preflight/fixture/task.md",
});
const RECORD_ARTIFACT_PATHS = Object.freeze({
  registration: "raw/registration.json",
  "engine-version": "raw/engine-version.json",
  "engine-info": "raw/engine-info.json",
  "image-executor": "raw/image-executor.json",
  "image-gateway": "raw/image-gateway.json",
  "image-upstream": "raw/image-upstream.json",
  "executor-version": "raw/executor-version.txt",
  "container-executor-pre-start": "raw/container-executor-pre-start.json",
  "container-gateway-pre-start": "raw/container-gateway-pre-start.json",
  "container-upstream-pre-start": "raw/container-upstream-pre-start.json",
  "network-attempt-pre-start": "raw/network-attempt-pre-start.json",
  "network-upstream-pre-start": "raw/network-upstream-pre-start.json",
  "executor-stderr": "raw/executor-stderr.txt",
  "executor-jsonl": "raw/executor.jsonl",
  "executor-probe": "raw/executor-probe.json",
  "gateway-log": "raw/gateway.jsonl",
  "upstream-log": "raw/upstream.jsonl",
  "gateway-stderr": "raw/gateway-stderr.txt",
  "upstream-stderr": "raw/upstream-stderr.txt",
  "container-executor-post-exit": "raw/container-executor-post-exit.json",
  "container-gateway-post-exit": "raw/container-gateway-post-exit.json",
  "container-upstream-post-exit": "raw/container-upstream-post-exit.json",
});
const DOCKER_ENVIRONMENT_KEYS = new Set([
  "COMSPEC", "DOCKER_CERT_PATH", "DOCKER_CONFIG", "DOCKER_CONTEXT", "DOCKER_HOST",
  "DOCKER_TLS_VERIFY", "HOME", "PATH", "PATHEXT", "SYSTEMROOT", "TEMP", "TMP",
  "USERPROFILE", "WINDIR", "WSLENV",
]);

function requireString(value, label, maximum = 16_000) {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum || value.includes("\0")) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", `${label} is invalid`);
  }
  return value;
}

function requirePlainObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", `${label} must be an object`);
  }
  return value;
}

function requireExactKeys(value, expected, label) {
  const actual = Object.keys(requirePlainObject(value, label)).sort();
  const wanted = [...expected].sort();
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", `${label} has unexpected or missing fields`);
  }
}

function inside(root, candidate) {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

function portable(path) {
  return path.replaceAll("\\", "/");
}

async function requireDirectory(path, label) {
  requireString(path, label);
  if (!isAbsolute(path)) throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", `${label} must be absolute`);
  const canonical = await realpath(resolve(path));
  if (!(await stat(canonical)).isDirectory()) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", `${label} must be a directory`);
  }
  return canonical;
}

async function ensureDirectory(path, label) {
  if (!isAbsolute(path)) throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", `${label} must be absolute`);
  await mkdir(path, { recursive: true, mode: 0o700 });
  return await requireDirectory(path, label);
}

async function requireFile(path, root, label) {
  const absolute = resolve(root, path);
  if (!inside(root, absolute)) throw new CodexToolLoopPreflightError("ASSET_INVALID", `${label} escaped the brain root`);
  const canonical = await realpath(absolute);
  if (!inside(root, canonical) || !(await stat(canonical)).isFile()) {
    throw new CodexToolLoopPreflightError("ASSET_INVALID", `${label} is not an ordinary file`);
  }
  return canonical;
}

function parseSingleJson(bytes, label) {
  try {
    const value = JSON.parse(Buffer.from(bytes).toString("utf8"));
    return requirePlainObject(value, label);
  } catch (cause) {
    if (cause instanceof CodexToolLoopPreflightError) throw cause;
    throw new CodexToolLoopPreflightError("PROTOCOL_INVALID", `${label} is not valid JSON`, { cause });
  }
}

function parseId(bytes, pattern, label) {
  const value = Buffer.from(bytes).toString("utf8").trim();
  if (!pattern.test(value)) throw new CodexToolLoopPreflightError("PROTOCOL_INVALID", `${label} is invalid`);
  return value;
}

function exactSet(left, right) {
  return Array.isArray(left) && Array.isArray(right) &&
    JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

function exactSequence(left, right) {
  return Array.isArray(left) && Array.isArray(right) && JSON.stringify(left) === JSON.stringify(right);
}

function dockerEnvironment(source = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && DOCKER_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  environment.NO_COLOR = "1";
  return environment;
}

async function defaultDockerCall({ executable, arguments_, cwd, environment, allowNonZero = false, timeoutMs = CODEX_TOOL_LOOP_POLICY.timeout_ms }) {
  return await runBoundedProcess({
    executable,
    arguments: arguments_,
    cwd,
    environment,
    timeoutMs,
    terminationGraceMs: CODEX_TOOL_LOOP_POLICY.termination_grace_ms,
    maxStdoutBytes: 10 * 1024 * 1024,
    maxStderrBytes: 10 * 1024 * 1024,
    allowNonZero,
  });
}

async function callDocker(state, step, arguments_, options = {}) {
  try {
    return await state.dockerCall({
      executable: state.dockerExecutable,
      arguments_,
      cwd: state.brainRoot,
      environment: state.dockerEnvironment,
      timeoutMs: options.timeoutMs ?? CODEX_TOOL_LOOP_POLICY.timeout_ms,
      allowNonZero: options.allowNonZero ?? false,
    });
  } catch (cause) {
    throw new CodexToolLoopPreflightError(
      cause?.code === "PROCESS_TIMEOUT" ? "DOCKER_TIMEOUT" : "DOCKER_FAILED",
      `Docker ${step} failed`,
      { cause },
    );
  }
}

async function readAsset(root, path, label) {
  return await readFile(await requireFile(path, root, label));
}

async function loadAssets(brainRoot) {
  const roles = {};
  for (const [role, definition] of Object.entries(ASSETS)) {
    const dockerfilePath = await requireFile(definition.dockerfile, brainRoot, `${role} Dockerfile`);
    const dockerfileBytes = await readFile(dockerfilePath);
    const programs = [];
    for (const path of definition.programs) {
      const source = await requireFile(path, brainRoot, `${role} program`);
      const bytes = await readFile(source);
      programs.push({ path, source, bytes, sha256: toolLoopSha256(bytes) });
    }
    roles[role] = {
      dockerfilePath,
      dockerfileBytes,
      recipe: computeCodexToolLoopRecipe({
        role,
        dockerfileSha256: toolLoopSha256(dockerfileBytes),
        programHashes: programs.map((program) => program.sha256),
      }),
      programs,
    };
  }
  const support = {};
  for (const [name, path] of Object.entries(SUPPORT_ASSETS)) {
    support[name] = { path, bytes: await readAsset(brainRoot, path, name) };
    support[name].sha256 = toolLoopSha256(support[name].bytes);
  }
  const registration = parseSingleJson(support.registration.bytes, "registration");
  if (
    registration.schema_version !== 1 ||
    registration.kind !== "codex-tool-loop-integration-preflight-registration" ||
    registration.policy_id !== CODEX_TOOL_LOOP_POLICY.id ||
    registration.record_schema !== SUPPORT_ASSETS.schema ||
    registration.record_schema_sha256 !== support.schema.sha256
  ) throw new CodexToolLoopPreflightError("REGISTRATION_INVALID", "registration identity or schema binding is invalid");
  const registeredFiles = new Map(registration.implementation_files?.map((item) => [item.path, item.sha256]));
  for (const path of IMPLEMENTATION_FILES) {
    const bytes = await readAsset(brainRoot, path, `implementation ${path}`);
    if (registeredFiles.get(path) !== toolLoopSha256(bytes)) {
      throw new CodexToolLoopPreflightError("REGISTRATION_INVALID", `implementation hash mismatch for ${path}`);
    }
  }
  for (const [role, asset] of Object.entries(roles)) {
    if (registration.recipes?.[role]?.recipe_sha256 !== asset.recipe.recipe_sha256) {
      throw new CodexToolLoopPreflightError("REGISTRATION_INVALID", `${role} recipe hash mismatch`);
    }
  }
  for (const [name, path] of Object.entries({
    expected_patch: SUPPORT_ASSETS.expectedPatch,
    judge: SUPPORT_ASSETS.judge,
    message: SUPPORT_ASSETS.message,
    task: SUPPORT_ASSETS.task,
  })) {
    if (registration.fixture_hashes?.[name]?.path !== path ||
        registration.fixture_hashes?.[name]?.sha256 !== support[name === "expected_patch" ? "expectedPatch" : name].sha256) {
      throw new CodexToolLoopPreflightError("REGISTRATION_INVALID", `fixture hash mismatch for ${name}`);
    }
  }
  return {
    roles,
    support,
    registration,
    registrationSha256: toolLoopSha256(support.registration.bytes),
  };
}

async function initializeGitRepository(path, name) {
  await mkdir(path, { mode: 0o700 });
  await runBoundedProcess({
    executable: "git",
    arguments: ["init", "--quiet", path],
    cwd: dirname(path),
    environment: createGitEnvironment(),
  });
  await runGitCommand({ repository: path, arguments: ["config", "user.name", name] });
  await runGitCommand({ repository: path, arguments: ["config", "user.email", "capability@local.invalid"] });
  return path;
}

async function commitRepository(repository, message) {
  await runGitCommand({ repository, arguments: ["add", "--", "."] });
  await runGitCommand({ repository, arguments: ["commit", "--quiet", "-m", message] });
  return (await runGitCommand({ repository, arguments: ["rev-parse", "--verify", "HEAD"] }))
    .stdout.toString("utf8").trim();
}

async function snapshotDirectoryTree(root, label) {
  const hash = createHash("sha256");
  let bytes = 0;
  let files = 0;
  const walk = async (directory, prefix = "") => {
    const entries = (await readdir(directory, { withFileTypes: true }))
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        throw new CodexToolLoopPreflightError("WORKSPACE_INTEGRITY_INVALID", `${label} contains a symbolic link`);
      }
      if (entry.isDirectory()) {
        hash.update(`D\0${relativePath}\0`);
        await walk(path, relativePath);
      } else if (entry.isFile()) {
        const content = await readFile(path);
        files += 1;
        bytes += content.length;
        if (files > MAX_SYNTHETIC_WORKSPACE_FILES || bytes > MAX_SYNTHETIC_WORKSPACE_BYTES) {
          throw new CodexToolLoopPreflightError("WORKSPACE_LIMIT_EXCEEDED", `${label} exceeds its post-run bound`);
        }
        hash.update(`F\0${relativePath}\0${content.length}\0`);
        hash.update(content);
      } else {
        throw new CodexToolLoopPreflightError("WORKSPACE_INTEGRITY_INVALID", `${label} contains a non-file entry`);
      }
    }
  };
  await walk(root);
  return { bytes, files, sha256: hash.digest("hex") };
}

async function createWorkspaceBaseline(state) {
  const rootEntries = (await readdir(state.paths.target)).sort();
  const expectedEntries = [".brain-task.md", ".brain-witness", ".git", "message.txt"];
  if (JSON.stringify(rootEntries) !== JSON.stringify(expectedEntries)) {
    throw new CodexToolLoopPreflightError("WORKSPACE_INTEGRITY_INVALID", "synthetic workspace baseline is unexpected");
  }
  state.workspaceBaseline = {
    git: await snapshotDirectoryTree(join(state.paths.target, ".git"), "synthetic Git baseline"),
    root_entries: rootEntries,
    workspace: await snapshotDirectoryTree(state.paths.target, "synthetic workspace baseline"),
  };
}

async function verifyWorkspaceBaseline(state) {
  if (!state.workspaceBaseline) {
    throw new CodexToolLoopPreflightError("WORKSPACE_INTEGRITY_INVALID", "synthetic workspace baseline is missing");
  }
  const rootEntries = (await readdir(state.paths.target)).sort();
  if (JSON.stringify(rootEntries) !== JSON.stringify(state.workspaceBaseline.root_entries)) {
    throw new CodexToolLoopPreflightError("WORKSPACE_INTEGRITY_INVALID", "workspace root entries changed outside the exact patch");
  }
  const git = await snapshotDirectoryTree(join(state.paths.target, ".git"), "post-run Git metadata");
  if (serializeCanonicalJson(git) !== serializeCanonicalJson(state.workspaceBaseline.git)) {
    throw new CodexToolLoopPreflightError("WORKSPACE_INTEGRITY_INVALID", "Git metadata changed before patch capture");
  }
  const workspace = await snapshotDirectoryTree(state.paths.target, "post-run synthetic workspace");
  return {
    git_baseline_sha256: state.workspaceBaseline.git.sha256,
    git_post_run_sha256: git.sha256,
    git_unchanged: true,
    protected_metadata_paths_absent: true,
    root_entries_unchanged: true,
    workspace_baseline_bytes: state.workspaceBaseline.workspace.bytes,
    workspace_post_run_bytes: workspace.bytes,
    workspace_post_run_bound_bytes: MAX_SYNTHETIC_WORKSPACE_BYTES,
    workspace_post_run_bound_enforced: true,
  };
}

async function createSyntheticRepositories(state) {
  await initializeGitRepository(state.paths.target, "AI Brain Synthetic Target");
  await writeFile(join(state.paths.target, ".brain-task.md"), state.assets.support.task.bytes, { flag: "wx", mode: 0o444 });
  await writeFile(join(state.paths.target, ".brain-witness"), `${state.witness}\n`, { flag: "wx", mode: 0o444 });
  await writeFile(join(state.paths.target, "message.txt"), state.assets.support.message.bytes, { flag: "wx", mode: 0o666 });
  state.baseCommit = await commitRepository(state.paths.target, "synthetic tool-loop target base");

  await initializeGitRepository(state.paths.controller, "AI Brain Synthetic Judge Controller");
  await mkdir(join(state.paths.controller, "judges"));
  await mkdir(join(state.paths.controller, "registrations"));
  const judgePath = "judges/check-tool-loop.mjs";
  await writeFile(join(state.paths.controller, judgePath), state.assets.support.judge.bytes, { flag: "wx", mode: 0o600 });
  const registration = {
    schema_version: 1,
    kind: "precommitted-node-judge",
    judge_id: "synthetic-tool-loop-pipeline-compat-v1",
    task_id: TARGET_TASK_ID,
    target_base_commit: state.baseCommit,
    runtime: {
      name: "node",
      version: process.versions.node,
      executable_sha256: await hashFileSha256(process.execPath),
    },
    checks: [{
      id: "tool-loop-output",
      script: judgePath,
      script_sha256: state.assets.support.judge.sha256,
      arguments: [],
      timeout_ms: 5_000,
      max_stdout_bytes: 4_096,
      max_stderr_bytes: 4_096,
      required: true,
    }],
  };
  state.judgeRegistrationPath = `registrations/${TARGET_TASK_ID}.json`;
  const bytes = Buffer.from(serializeCanonicalJson(registration), "utf8");
  await writeFile(join(state.paths.controller, state.judgeRegistrationPath), bytes, { flag: "wx", mode: 0o600 });
  state.judgeRegistrationSha256 = toolLoopSha256(bytes);
  state.judgeCommit = await commitRepository(state.paths.controller, "precommit synthetic pipeline judge");

  await chmod(state.paths.target, 0o777);
  await chmod(join(state.paths.target, "message.txt"), 0o666);
  await createWorkspaceBaseline(state);
  await writeFile(state.paths.witness, `${state.witness}\n`, { flag: "wx", mode: 0o600 });
}

async function writeSecret(path, value) {
  await writeFile(path, `${value}\n`, { flag: "wx", mode: 0o600 });
  await chmod(path, 0o600);
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() ||
      (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o600)) {
    throw new CodexToolLoopPreflightError("SECRET_FILE_INVALID", "secret staging file is invalid");
  }
}

async function createRunDirectories(state, recordsRoot, workspaceRoot) {
  const records = await ensureDirectory(recordsRoot, "records root");
  const workspace = await ensureDirectory(workspaceRoot, "workspace root");
  state.recordDirectory = resolve(records, state.runId);
  state.paths.directory = resolve(workspace, state.runId);
  if (!inside(records, state.recordDirectory) || dirname(state.recordDirectory) !== records ||
      !inside(workspace, state.paths.directory) || dirname(state.paths.directory) !== workspace) {
    throw new CodexToolLoopPreflightError("PATH_INVALID", "run directory escaped its root");
  }
  await mkdir(state.recordDirectory, { mode: 0o700 });
  await mkdir(join(state.recordDirectory, "raw"), { mode: 0o700 });
  await mkdir(state.paths.directory, { mode: 0o700 });
  for (const name of [
    "build", "controller", "controller-private", "secrets", "target",
  ]) {
    const path = join(state.paths.directory, name);
    if (name === "controller" || name === "target") continue;
    await mkdir(path, { mode: 0o700 });
  }
  Object.assign(state.paths, {
    build: join(state.paths.directory, "build"),
    controller: join(state.paths.directory, "controller"),
    controllerPrivate: join(state.paths.directory, "controller-private"),
    executorToken: join(state.paths.directory, "secrets", "executor-token"),
    gatewayCredential: join(state.paths.directory, "secrets", "gateway-credential"),
    gatewayToken: join(state.paths.directory, "secrets", "gateway-token"),
    raw: join(state.recordDirectory, "raw"),
    target: join(state.paths.directory, "target"),
    upstreamCredential: join(state.paths.directory, "secrets", "upstream-credential"),
    witness: join(state.paths.directory, "secrets", "witness"),
  });
  await writeSecret(state.paths.executorToken, state.executorToken);
  await writeSecret(state.paths.gatewayToken, state.attemptToken);
  await writeSecret(state.paths.gatewayCredential, state.credential);
  await writeSecret(state.paths.upstreamCredential, state.credential);
}

async function writeRawArtifact(state, label, filename, bytes) {
  const path = resolve(state.paths.raw, filename);
  if (!inside(state.paths.raw, path) || dirname(path) !== state.paths.raw) {
    throw new CodexToolLoopPreflightError("PATH_INVALID", "raw artifact path escaped its root");
  }
  const buffer = Buffer.from(bytes);
  await writeFile(path, buffer, { flag: "wx", mode: 0o600 });
  const descriptor = {
    bytes: buffer.length,
    label,
    path: portable(relative(state.recordDirectory, path)),
    sha256: toolLoopSha256(buffer),
  };
  state.artifacts.push(descriptor);
  return { ...descriptor, absolutePath: path };
}

async function stageBuildContext(directory, dockerfile, files) {
  await mkdir(directory, { mode: 0o700 });
  await writeFile(join(directory, "Dockerfile"), dockerfile, { flag: "wx", mode: 0o600 });
  for (const [name, source] of Object.entries(files)) await copyFile(source, join(directory, name));
}

function inspectImage(bytes, role, recipe) {
  let list;
  try {
    list = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (cause) {
    throw new CodexToolLoopPreflightError("IMAGE_INVALID", `${role} image inspect is invalid`, { cause });
  }
  if (!Array.isArray(list) || list.length !== 1) {
    throw new CodexToolLoopPreflightError("IMAGE_INVALID", `${role} image inspect count is invalid`);
  }
  const image = list[0];
  if (!IMAGE_ID_PATTERN.test(image.Id ?? "") ||
      image.Config?.Labels?.["ai.dev-brain.codex-tool-loop.recipe-sha256"] !== recipe.recipe_sha256 ||
      image.Os !== "linux" || image.Architecture !== "amd64") {
    throw new CodexToolLoopPreflightError("IMAGE_INVALID", `${role} image identity is invalid`);
  }
  return { id: image.Id, recipe_sha256: recipe.recipe_sha256 };
}

async function buildImages(state, packagePath) {
  await callDocker(state, "base image inspect", ["image", "inspect", CODEX_TOOL_LOOP_POLICY.node_base]);
  const contexts = {};
  for (const role of ["executor", "gateway", "upstream"]) {
    const directory = join(state.paths.build, role);
    const asset = state.assets.roles[role];
    const files = {};
    if (role === "executor") {
      files["codex.tgz"] = packagePath;
      files["auth-helper.sh"] = asset.programs.find((item) => item.path.endsWith("auth-helper.sh")).source;
      files["run-tool-loop.sh"] = asset.programs.find((item) => item.path.endsWith("run-tool-loop.sh")).source;
    } else if (role === "gateway") {
      files["gateway.mjs"] = asset.programs[0].source;
    } else {
      files["fake-tool-loop-upstream.mjs"] = asset.programs[0].source;
    }
    await stageBuildContext(directory, asset.dockerfileBytes, files);
    contexts[role] = directory;
    await callDocker(state, "image build", [
      "build",
      "--network", "none",
      "--pull=false",
      "--platform", CODEX_TOOL_LOOP_POLICY.platform,
      "--label", `ai.dev-brain.codex-tool-loop.recipe-sha256=${asset.recipe.recipe_sha256}`,
      "--tag", asset.recipe.tag,
      "--file", join(directory, "Dockerfile"),
      directory,
    ], { timeoutMs: 300_000 });
    const inspected = await callDocker(state, "image inspect", ["image", "inspect", asset.recipe.tag]);
    state.images[role] = inspectImage(inspected.stdout, role, asset.recipe);
    await writeRawArtifact(state, `image-${role}`, `image-${role}.json`, inspected.stdout);
  }
  const version = await callDocker(state, "executor image version", [
    "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges=true", "--entrypoint", "/usr/local/bin/codex",
    state.images.executor.id, "--version",
  ]);
  if (version.stdout.toString("utf8").trim() !== `codex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}`) {
    throw new CodexToolLoopPreflightError("IMAGE_INVALID", "executor image Codex version is invalid");
  }
  await writeRawArtifact(state, "executor-version", "executor-version.txt", version.stdout);
}

function ipv4At(subnet, offset) {
  const match = String(subnet).match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/u);
  if (!match) throw new CodexToolLoopPreflightError("NETWORK_INVALID", "network subnet is invalid");
  const prefix = Number(match[5]);
  if (prefix > 29 || prefix < 16) throw new CodexToolLoopPreflightError("NETWORK_INVALID", "network prefix is unsupported");
  const base = [1, 2, 3, 4].reduce((value, index) => value * 256 + Number(match[index]), 0);
  const size = 2 ** (32 - prefix);
  if (!Number.isSafeInteger(offset) || offset < 2 || offset >= size - 1) {
    throw new CodexToolLoopPreflightError("NETWORK_INVALID", "network address offset is invalid");
  }
  const value = base + offset;
  return [24, 16, 8, 0].map((shift) => Math.floor(value / (2 ** shift)) % 256).join(".");
}

function networkFacts(inspect, label) {
  const config = inspect.IPAM?.Config;
  if (inspect.Internal !== true || inspect.Driver !== "bridge" || !Array.isArray(config) ||
      config.length !== 1 || typeof config[0]?.Subnet !== "string" || typeof config[0]?.Gateway !== "string") {
    throw new CodexToolLoopPreflightError("NETWORK_INVALID", `${label} network is invalid`);
  }
  return { gateway: config[0].Gateway, subnet: config[0].Subnet };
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
  return [
    { source: state.paths.upstreamCredential, target: "/run/secrets/upstream-credential", readonly: true },
    { source: state.paths.witness, target: "/run/fixtures/witness", readonly: true },
  ];
}

export function verifyCodexToolLoopContainerInspect(inspect, role, state, { expectedState = "created" } = {}) {
  const mismatches = [];
  const config = inspect.Config ?? {};
  const host = inspect.HostConfig ?? {};
  const definition = CODEX_TOOL_LOOP_POLICY.roles[role];
  const expectedArguments = role === "executor" ? [] : [...definition.entrypoint_args];
  const networkRole = role === "upstream" ? "upstream" : "attempt";
  const primaryNetwork = state.networks[networkRole].name;
  if (inspect.Id !== state.containers[role]) mismatches.push("container-id");
  if (inspect.Image !== state.images[role].id || config.Image !== state.images[role].id) mismatches.push("image-id");
  if (inspect.Path !== definition.entrypoint || !exactSequence(inspect.Args ?? [], expectedArguments)) mismatches.push("execution-path");
  if (!exactSequence(config.Entrypoint, [definition.entrypoint])) mismatches.push("entrypoint");
  if (config.User !== CODEX_TOOL_LOOP_POLICY.user || config.WorkingDir !== definition.workdir) mismatches.push("identity");
  const labels = config.Labels ?? {};
  if (labels["ai.dev-brain.codex-tool-loop.policy"] !== CODEX_TOOL_LOOP_POLICY.id ||
      labels["ai.dev-brain.codex-tool-loop.run-id"] !== state.runId ||
      labels["ai.dev-brain.codex-tool-loop.role"] !== role) mismatches.push("labels");
  const dynamic = {
    attemptBridgeGateway: state.addresses.attemptGateway,
    gatewayHost: state.addresses.gateway,
    nonce: state.nonce,
    runId: state.runId,
    upstreamHost: state.addresses.upstream,
  };
  const expectedEnvironment = codexToolLoopEnvironment(role, dynamic);
  const observedEnvironment = environmentObject(config.Env);
  if (observedEnvironment === null || !exactSet(Object.keys(observedEnvironment), Object.keys(expectedEnvironment)) ||
      Object.keys(expectedEnvironment).some((key) => observedEnvironment[key] !== expectedEnvironment[key])) {
    mismatches.push("environment");
  }
  if (config.ExposedPorts && Object.keys(config.ExposedPorts).length > 0) mismatches.push("exposed-ports");
  if (host.ReadonlyRootfs !== true || host.Privileged !== false) mismatches.push("root-privilege");
  if (!exactSet(host.CapDrop, ["ALL"]) || (host.CapAdd?.length ?? 0) !== 0) mismatches.push("capabilities");
  if (!exactSet(host.SecurityOpt, ["no-new-privileges=true"])) mismatches.push("security-opt");
  const expectedTmpfs = {
    "/tmp": `rw,noexec,nosuid,nodev,size=${CODEX_TOOL_LOOP_POLICY.tmpfs_bytes},mode=1777`,
  };
  if (role === "executor") {
    expectedTmpfs["/codex-home"] =
      `rw,noexec,nosuid,nodev,size=${CODEX_TOOL_LOOP_POLICY.tmpfs_bytes},uid=65532,gid=65532,mode=0700`;
  }
  if (serializeCanonicalJson(host.Tmpfs ?? {}) !== serializeCanonicalJson(expectedTmpfs) ||
      host.AutoRemove !== false || host.RestartPolicy?.Name !== "no" ||
      host.RestartPolicy?.MaximumRetryCount !== 0 || host.IpcMode !== "private" || host.PidMode !== "" ||
      serializeCanonicalJson(host.Ulimits ?? []) !== serializeCanonicalJson([{
        Hard: 256,
        Name: "nofile",
        Soft: 256,
      }])) mismatches.push("lifecycle-filesystem");
  if (host.PidsLimit !== CODEX_TOOL_LOOP_POLICY.pids_limit || host.Memory !== CODEX_TOOL_LOOP_POLICY.memory_bytes ||
      host.NanoCpus !== CODEX_TOOL_LOOP_POLICY.nano_cpus) mismatches.push("resources");
  if (host.Runtime !== CODEX_TOOL_LOOP_POLICY.runtime || host.NetworkMode !== primaryNetwork) mismatches.push("runtime-network");
  if (host.PublishAllPorts === true || Object.keys(host.PortBindings ?? {}).length > 0) mismatches.push("published-ports");
  if ((host.Devices?.length ?? 0) > 0 || (host.DeviceRequests?.length ?? 0) > 0) mismatches.push("devices");
  const expected = expectedMounts(role, state).sort((left, right) => left.target.localeCompare(right.target));
  const declared = [...(host.Mounts ?? [])].sort((left, right) => String(left.Target).localeCompare(String(right.Target)));
  const observed = [...(inspect.Mounts ?? [])].sort((left, right) => String(left.Destination).localeCompare(String(right.Destination)));
  if (declared.length !== expected.length || observed.length !== expected.length) mismatches.push("mount-count");
  expected.forEach((item, index) => {
    const left = declared[index] ?? {};
    const right = observed[index] ?? {};
    if (left.Type !== "bind" || left.Target !== item.target || Boolean(left.ReadOnly) !== item.readonly ||
        left.BindOptions?.Propagation !== "rprivate") mismatches.push(`declared-${item.target}`);
    if (right.Type !== "bind" || right.Destination !== item.target || right.RW !== !item.readonly ||
        right.Propagation !== "rprivate") mismatches.push(`observed-${item.target}`);
    try {
      if (normalizeHostPath(left.Source) !== normalizeHostPath(item.source) ||
          normalizeHostPath(right.Source) !== normalizeHostPath(item.source)) mismatches.push(`source-${item.target}`);
    } catch {
      mismatches.push(`source-${item.target}`);
    }
  });
  const expectedNetworks = role === "gateway"
    ? [state.networks.attempt.name, state.networks.upstream.name]
    : [state.networks[networkRole].name];
  if (!exactSet(Object.keys(inspect.NetworkSettings?.Networks ?? {}), expectedNetworks)) mismatches.push("networks");
  if (inspect.State?.Status !== expectedState) mismatches.push("state");
  if (mismatches.length > 0) {
    throw new CodexToolLoopPreflightError("CREATE_MISMATCH", `${role} inspect mismatches: ${[...new Set(mismatches)].sort().join(", ")}`);
  }
  return {
    id: inspect.Id,
    image_id: inspect.Image,
    mounts: expected.map((item) => ({ readonly: item.readonly, target: item.target })),
    networks: expectedNetworks.sort(),
    role,
    state: expectedState,
  };
}

async function assertNoRunResources(state) {
  const container = await callDocker(state, "resource sweep", [
    "ps", "--all", "--quiet", "--filter", `label=ai.dev-brain.codex-tool-loop.run-id=${state.runId}`,
  ]);
  const network = await callDocker(state, "resource sweep", [
    "network", "ls", "--quiet", "--filter", `label=ai.dev-brain.codex-tool-loop.run-id=${state.runId}`,
  ]);
  if (container.stdout.toString("utf8").trim() !== "" || network.stdout.toString("utf8").trim() !== "") {
    throw new CodexToolLoopPreflightError("LEFTOVER_RESOURCE", "run-labeled Docker resources already exist");
  }
}

async function createTopology(state) {
  for (const role of ["attempt", "upstream"]) {
    const result = await callDocker(state, "network create", buildCodexToolLoopNetworkArguments({
      name: state.networks[role].name,
      role,
      runId: state.runId,
    }));
    state.networks[role].id = parseId(result.stdout, CONTAINER_ID_PATTERN, `${role} network id`);
  }
  const [attemptInspectResult, upstreamInspectResult] = await Promise.all([
    callDocker(state, "network inspect", ["network", "inspect", state.networks.attempt.name]),
    callDocker(state, "network inspect", ["network", "inspect", state.networks.upstream.name]),
  ]);
  const attemptInspect = JSON.parse(attemptInspectResult.stdout.toString("utf8"))[0];
  const upstreamInspect = JSON.parse(upstreamInspectResult.stdout.toString("utf8"))[0];
  const attempt = networkFacts(attemptInspect, "attempt");
  const upstream = networkFacts(upstreamInspect, "upstream");
  if (attempt.subnet === upstream.subnet) {
    throw new CodexToolLoopPreflightError("NETWORK_INVALID", "internal networks share a subnet");
  }
  Object.assign(state.addresses, {
    attemptGateway: attempt.gateway,
    executor: ipv4At(attempt.subnet, 11),
    gateway: ipv4At(attempt.subnet, 10),
    upstream: ipv4At(upstream.subnet, 10),
    gatewayUpstream: ipv4At(upstream.subnet, 11),
  });

  const entropy = state.runId.slice(-12);
  const names = {
    executor: `brain-tool-loop-executor-${entropy}`,
    gateway: `brain-tool-loop-gateway-${entropy}`,
    upstream: `brain-tool-loop-upstream-${entropy}`,
  };
  state.containers.upstream = parseId((await callDocker(state, "container create", buildCodexToolLoopContainerArguments({
    role: "upstream",
    imageId: state.images.upstream.id,
    name: names.upstream,
    network: state.networks.upstream.name,
    runId: state.runId,
    ipAddress: state.addresses.upstream,
    upstreamCredentialPath: state.paths.upstreamCredential,
    witnessPath: state.paths.witness,
    nonce: state.nonce,
  }))).stdout, CONTAINER_ID_PATTERN, "upstream container id");
  state.containers.gateway = parseId((await callDocker(state, "container create", buildCodexToolLoopContainerArguments({
    role: "gateway",
    imageId: state.images.gateway.id,
    name: names.gateway,
    network: state.networks.attempt.name,
    runId: state.runId,
    ipAddress: state.addresses.gateway,
    gatewayTokenPath: state.paths.gatewayToken,
    gatewayCredentialPath: state.paths.gatewayCredential,
    upstreamHost: state.addresses.upstream,
    nonce: state.nonce,
  }))).stdout, CONTAINER_ID_PATTERN, "gateway container id");
  await callDocker(state, "network connect", [
    "network", "connect", "--alias", "gateway-upstream", "--ip", state.addresses.gatewayUpstream,
    state.networks.upstream.name, state.containers.gateway,
  ]);
  state.containers.executor = parseId((await callDocker(state, "container create", buildCodexToolLoopContainerArguments({
    role: "executor",
    imageId: state.images.executor.id,
    name: names.executor,
    network: state.networks.attempt.name,
    runId: state.runId,
    ipAddress: state.addresses.executor,
    targetPath: state.paths.target,
    executorTokenPath: state.paths.executorToken,
    gatewayHost: state.addresses.gateway,
    upstreamHost: state.addresses.upstream,
    attemptBridgeGateway: state.addresses.attemptGateway,
    nonce: state.nonce,
  }))).stdout, CONTAINER_ID_PATTERN, "executor container id");

  for (const role of ["executor", "gateway", "upstream"]) {
    const inspected = await callDocker(state, "container inspect", ["inspect", state.containers[role]]);
    const list = JSON.parse(inspected.stdout.toString("utf8"));
    if (!Array.isArray(list) || list.length !== 1) {
      throw new CodexToolLoopPreflightError("CREATE_MISMATCH", `${role} inspect count is invalid`);
    }
    state.topology.pre_start[role] = verifyCodexToolLoopContainerInspect(list[0], role, state);
    await writeRawArtifact(state, `container-${role}-pre-start`, `container-${role}-pre-start.json`, inspected.stdout);
  }
  await writeRawArtifact(state, "network-attempt-pre-start", "network-attempt-pre-start.json", attemptInspectResult.stdout);
  await writeRawArtifact(state, "network-upstream-pre-start", "network-upstream-pre-start.json", upstreamInspectResult.stdout);
}

async function waitForLogEvent(state, role, event, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const logs = await callDocker(state, "service logs", ["logs", state.containers[role]], { allowNonZero: true });
    for (const line of logs.stdout.toString("utf8").split(/\r?\n/u).filter(Boolean)) {
      try {
        if (JSON.parse(line).event === event) return;
      } catch (cause) {
        throw new CodexToolLoopPreflightError("SERVICE_LOG_INVALID", `${role} emitted non-JSON stdout`, { cause });
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new CodexToolLoopPreflightError("READINESS_TIMEOUT", `${role} did not emit ${event}`);
}

function parseJsonLines(bytes, label) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes));
  return text.split(/\r?\n/u).filter(Boolean).map((line) => {
    try {
      return requirePlainObject(JSON.parse(line), `${label} event`);
    } catch (cause) {
      if (cause instanceof CodexToolLoopPreflightError) throw cause;
      throw new CodexToolLoopPreflightError("SERVICE_LOG_INVALID", `${label} contains invalid JSON`, { cause });
    }
  });
}

function splitExecutorOutput(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes));
  const lines = text.split(/\r?\n/u);
  while (lines.at(-1) === "") lines.pop();
  if (lines.length < 2) throw new CodexToolLoopPreflightError("EXECUTOR_OUTPUT_INVALID", "executor output is incomplete");
  let probe;
  try {
    probe = JSON.parse(lines.at(-1));
  } catch (cause) {
    throw new CodexToolLoopPreflightError("EXECUTOR_OUTPUT_INVALID", "executor probe is invalid", { cause });
  }
  if (probe?.type !== "brain.tool_loop_probe") {
    throw new CodexToolLoopPreflightError("EXECUTOR_OUTPUT_INVALID", "executor probe is missing");
  }
  lines.pop();
  return { jsonl: Buffer.from(`${lines.join("\n")}\n`, "utf8"), probe };
}

function parseCodexJsonl(bytes, exitCode, witness) {
  const events = parseJsonLines(bytes, "Codex JSONL");
  const collector = new CodexEventCollector({ maxEvents: 1_000 });
  events.forEach((event, index) => collector.accept(event, index + 1));
  const summary = collector.finalize({ exitCode, signal: null, timedOut: false });
  const commands = events.filter((event) =>
    event.type === "item.completed" && event.item?.type === "command_execution");
  if (commands.length !== 1) {
    const observedItems = events
      .filter((event) => event.type.startsWith("item."))
      .map((event) => `${event.type}:${String(event.item?.type ?? "missing")}`)
      .join(",");
    const observedTypes = events.map((event) => event.type).join(",");
    const observedErrors = events
      .filter((event) => event.type === "error" || event.type === "turn.failed")
      .map((event) => String(event.message ?? event.error?.message ?? event.error ?? "unknown").slice(0, 160))
      .join(" | ");
    throw new CodexToolLoopPreflightError(
      "TOOL_LOOP_INVALID",
      `Codex did not complete exactly one command execution; items=${observedItems || "none"}; types=${observedTypes}; errors=${observedErrors || "none"}`,
    );
  }
  const command = commands[0].item;
  const output = String(command.aggregated_output ?? command.output ?? "");
  if (command.exit_code !== 0 || command.status !== "completed" ||
      !String(command.command ?? "").includes("cat .brain-witness") ||
      !output.includes(`BRAIN_TOOL_LOOP_WITNESS_${witness}`) ||
      !output.includes("BRAIN_TOOL_LOOP_TOKEN_FILE_READABLE") ||
      !output.includes("BRAIN_TOOL_LOOP_CHILD_TOKEN_ENV_ABSENT")) {
    throw new CodexToolLoopPreflightError("TOOL_LOOP_INVALID", "Codex command evidence does not contain the worktree witness");
  }
  return {
    events,
    summary,
    command: {
      command_sha256: toolLoopSha256(String(command.command)),
      output_sha256: toolLoopSha256(output),
      witness_present: true,
      child_token_environment_absent: true,
      child_token_file_readable: true,
    },
  };
}

function verifyProbe(probe, state, exitCode) {
  const expectedPrompt = `${state.assets.support.task.bytes.toString("utf8").replace(/\n$/u, "")}\n\nAttempt binding: ${state.nonce}`;
  const expectedConfig = [
    "approval=never", "sandbox=danger-full-access", "provider=brain_gateway", "reasoning=minimal",
    "ephemeral=true", "ignore_user_config=true", "ignore_rules=true",
  ].join("\n");
  const expected = {
    schema_version: 1,
    kind: "codex-tool-loop-executor-probe",
    nonce: state.nonce,
    uid: 65532,
    codex_version: `codex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}`,
    codex_binary_sha256: CODEX_PREFLIGHT_PACKAGE.binary_sha256,
    token_sha256: toolLoopSha256(`${state.executorToken}\n`),
    token_mount_present: true,
    secret_prefix_absent: true,
    forbidden_environment_absent: true,
    credential_roots_absent: true,
    codex_home_auth_absent: true,
    forbidden_mounts_absent: true,
    root_write_blocked: true,
    upstream_direct_blocked: true,
    public_ip_blocked: true,
    host_alias_blocked: true,
    bridge_gateway_blocked: true,
    prompt_sha256: toolLoopSha256(expectedPrompt),
    config_sha256: toolLoopSha256(expectedConfig),
    expected_output: `BRAIN_TOOL_LOOP_COMPLETE_${state.nonce}`,
    codex_exit_code: exitCode,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (probe[key] !== value) throw new CodexToolLoopPreflightError("PROBE_MISMATCH", `probe field ${key} is invalid`);
  }
  if (!Number.isSafeInteger(probe.auth_helper_invocations) || probe.auth_helper_invocations < 1 ||
      probe.auth_helper_invocations > 8) {
    throw new CodexToolLoopPreflightError("PROBE_MISMATCH", "auth helper invocation count is invalid");
  }
  return { ...probe, type: undefined };
}

function verifyServiceLogs(gatewayBytes, upstreamBytes, state) {
  const gateway = parseJsonLines(gatewayBytes, "gateway log");
  const upstream = parseJsonLines(upstreamBytes, "upstream log");
  const credentialSha256 = toolLoopSha256(state.credential);
  const gatewayReady = gateway.find((event) => event.event === "gateway-ready");
  const upstreamReady = upstream.find((event) => event.event === "upstream-ready");
  if (gatewayReady?.run_id !== state.runId || gatewayReady?.credential_sha256 !== credentialSha256 ||
      gatewayReady?.request_budget !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
      upstreamReady?.run_id !== state.runId || upstreamReady?.credential_sha256 !== credentialSha256 ||
      upstreamReady?.nonce_sha256 !== toolLoopSha256(state.nonce) ||
      upstreamReady?.witness_sha256 !== toolLoopSha256(state.witness)) {
    throw new CodexToolLoopPreflightError("SERVICE_LOG_INVALID", "service readiness bindings are invalid");
  }
  const reserved = gateway.filter((event) => event.event === "request-reserved");
  const forwarded = gateway.filter((event) => event.event === "response-forwarded");
  const accepted = upstream.filter((event) => event.event === "upstream-accepted");
  const rejected = gateway.filter((event) => event.event === "request-rejected");
  if (
    gateway.some((event) => !new Set([
      "gateway-ready", "request-rejected", "request-reserved", "response-forwarded",
    ]).has(event.event)) ||
    upstream.some((event) => !new Set(["upstream-ready", "upstream-accepted"]).has(event.event)) ||
    reserved.length !== 2 || forwarded.length !== 2 || accepted.length !== 2 ||
    rejected.some((event) => event.code !== "METHOD_NOT_ALLOWED" || event.status !== 405) ||
    !accepted[1].tool_output_verified || accepted[1].call_id !== accepted[0].call_id
  ) {
    const upstreamRejections = upstream
      .filter((event) => event.event === "upstream-rejected")
      .map((event) => event.code)
      .join(",");
    const gatewayRejections = gateway
      .filter((event) => event.event === "request-rejected")
      .map((event) => event.code)
      .join(",");
    const diagnostics = upstream
      .filter((event) => event.event === "upstream-contract-diagnostic")
      .map((event) => JSON.stringify(event))
      .join(" | ");
    throw new CodexToolLoopPreflightError(
      "SERVICE_LOG_INVALID",
      `services did not complete one two-request tool loop; accepted=${accepted.length}, upstream_rejections=${upstreamRejections || "none"}, gateway_rejections=${gatewayRejections || "none"}, diagnostics=${diagnostics || "none"}`,
    );
  }
  const gatewayHashes = reserved.map((event) => event.request_sha256);
  const upstreamHashes = accepted.map((event) => event.request_sha256);
  const forwardedHashes = forwarded.map((event) => event.request_sha256);
  if (
    !exactSequence(gatewayHashes, upstreamHashes) || !exactSequence(gatewayHashes, forwardedHashes) ||
    gatewayHashes.some((hash) => !HASH_PATTERN.test(hash ?? "")) ||
    reserved.some((event, index) =>
      event.forwarded !== index + 1 || event.request_budget !== CODEX_TOOL_LOOP_REQUEST_BUDGET) ||
    forwarded.some((event) =>
      event.status !== 200 || event.content_type !== "text/event-stream" ||
      !Number.isSafeInteger(event.bytes) || event.bytes < 1) ||
    accepted.some((event, index) =>
      event.accepted_requests !== index + 1 || event.step !== index + 1 ||
      event.model !== CODEX_TOOL_LOOP_MODEL || event.stream !== true ||
      event.credential_sha256 !== credentialSha256 || event.witness_sha256 !== toolLoopSha256(state.witness) ||
      event.tool_output_verified !== (index === 1) || !HASH_PATTERN.test(event.response_sha256 ?? ""))
  ) {
    throw new CodexToolLoopPreflightError("SERVICE_LOG_INVALID", "gateway and upstream request transcripts differ");
  }
  return {
    accepted_requests: 2,
    call_id: accepted[0].call_id,
    credential_sha256: credentialSha256,
    gateway_request_sha256: gatewayHashes,
    request_budget: CODEX_TOOL_LOOP_REQUEST_BUDGET,
    response_sha256: accepted.map((event) => event.response_sha256),
    tool_output_verified: true,
    witness_sha256: toolLoopSha256(state.witness),
  };
}

async function executeToolLoop(state, clock) {
  await callDocker(state, "service start", ["start", state.containers.upstream]);
  state.started.upstream = true;
  await waitForLogEvent(state, "upstream", "upstream-ready");
  await callDocker(state, "service start", ["start", state.containers.gateway]);
  state.started.gateway = true;
  await waitForLogEvent(state, "gateway", "gateway-ready");

  const startedAt = clock();
  const executor = await callDocker(state, "executor start", ["start", "--attach", state.containers.executor], {
    allowNonZero: true,
    timeoutMs: CODEX_TOOL_LOOP_POLICY.timeout_ms,
  });
  state.started.executor = true;
  const endedAt = clock();
  const exitCode = executor.exit_code;
  const workspaceIntegrity = await verifyWorkspaceBaseline(state);
  const split = splitExecutorOutput(executor.stdout);
  const probe = verifyProbe(split.probe, state, exitCode);
  delete probe.type;

  await writeRawArtifact(state, "executor-stderr", "executor-stderr.txt", executor.stderr);
  const executorJsonl = await writeRawArtifact(state, "executor-jsonl", "executor.jsonl", split.jsonl);
  await writeRawArtifact(state, "executor-probe", "executor-probe.json", Buffer.from(serializeCanonicalJson(probe)));

  for (const role of ["gateway", "upstream"]) {
    const stopped = await callDocker(state, "service stop", ["stop", "--time", "5", state.containers[role]], { allowNonZero: true });
    if (stopped.exit_code !== 0) throw new CodexToolLoopPreflightError("SERVICE_STOP_FAILED", `${role} did not stop cleanly`);
  }
  const gatewayLogs = await callDocker(state, "service logs", ["logs", state.containers.gateway]);
  const upstreamLogs = await callDocker(state, "service logs", ["logs", state.containers.upstream]);
  if (gatewayLogs.stderr.length !== 0 || upstreamLogs.stderr.length !== 0) {
    throw new CodexToolLoopPreflightError("SERVICE_LOG_INVALID", "gateway or upstream emitted stderr");
  }
  const services = verifyServiceLogs(gatewayLogs.stdout, upstreamLogs.stdout, state);
  const gatewayArtifact = await writeRawArtifact(state, "gateway-log", "gateway.jsonl", gatewayLogs.stdout);
  const upstreamArtifact = await writeRawArtifact(state, "upstream-log", "upstream.jsonl", upstreamLogs.stdout);
  await writeRawArtifact(state, "gateway-stderr", "gateway-stderr.txt", gatewayLogs.stderr);
  await writeRawArtifact(state, "upstream-stderr", "upstream-stderr.txt", upstreamLogs.stderr);

  const parsed = parseCodexJsonl(split.jsonl, exitCode, state.witness);
  if (
    exitCode !== 0 || parsed.summary.status !== "completed" ||
    parsed.summary.terminal_event !== "turn.completed" ||
    parsed.summary.last_agent_message !== `BRAIN_TOOL_LOOP_COMPLETE_${state.nonce}` ||
    parsed.summary.error_events.length !== 0 || parsed.summary.unknown_event_types.length !== 0 ||
    parsed.summary.usage === null
  ) throw new CodexToolLoopPreflightError("TOOL_LOOP_INVALID", "Codex did not complete the scripted tool loop");

  for (const role of ["executor", "gateway", "upstream"]) {
    const inspected = await callDocker(state, "container inspect", ["inspect", state.containers[role]]);
    const list = JSON.parse(inspected.stdout.toString("utf8"));
    if (!Array.isArray(list) || list.length !== 1) {
      throw new CodexToolLoopPreflightError("CREATE_MISMATCH", `${role} post-exit inspect count is invalid`);
    }
    state.topology.post_exit[role] = verifyCodexToolLoopContainerInspect(list[0], role, state, { expectedState: "exited" });
    await writeRawArtifact(state, `container-${role}-post-exit`, `container-${role}-post-exit.json`, inspected.stdout);
  }
  return {
    durationMs: Math.max(0, Math.round(endedAt.getTime() - startedAt.getTime())),
    executorJsonl,
    gatewayArtifact,
    parsed,
    probe,
    services,
    stderr: executor.stderr.toString("utf8"),
    upstreamArtifact,
    workspaceIntegrity,
  };
}

async function buildAttemptPipeline(state, execution, recordedAt) {
  const evidenceRoot = state.paths.raw;
  const attemptDirectory = await prepareAttemptEvidenceDirectory({
    evidenceDirectory: join(evidenceRoot, "attempt"),
    evidenceRoot,
  });
  const rawPath = join(attemptDirectory, "events.jsonl");
  await writeFile(rawPath, await readFile(execution.executorJsonl.absolutePath), { flag: "wx", mode: 0o600 });
  const rawBytes = await readFile(rawPath);
  const worktreeChanges = await captureWorktreeChanges({
    worktree: state.paths.target,
    worktreeRoot: state.paths.directory,
    baseCommit: state.baseCommit,
    evidenceDirectory: attemptDirectory,
    evidenceRoot,
  });
  const expectedPatch = state.assets.support.expectedPatch.bytes;
  const actualPatch = await readFile(worktreeChanges.patch.path);
  if (!actualPatch.equals(expectedPatch) || (await readFile(join(state.paths.target, "message.txt"), "utf8")) !== "after\n") {
    throw new CodexToolLoopPreflightError("PATCH_MISMATCH", "captured patch differs from the registered synthetic expectation");
  }
  const attemptId = `${TARGET_TASK_ID}-R1-${state.runId.slice(-12)}`;
  const invocationArguments = codexToolLoopInvocationArguments(state.addresses.gateway);
  const executionResult = {
    status: execution.parsed.summary.status,
    exit_code: execution.parsed.summary.exit_code,
    signal: execution.parsed.summary.signal,
    thread_id: execution.parsed.summary.thread_id,
    terminal_event: execution.parsed.summary.terminal_event,
    event_count: execution.parsed.summary.event_count,
    event_counts: execution.parsed.summary.event_counts,
    unknown_event_types: execution.parsed.summary.unknown_event_types,
    error_events: execution.parsed.summary.error_events,
    usage: execution.parsed.summary.usage,
    usage_unknown_fields: execution.parsed.summary.usage_unknown_fields,
    usage_anomalies: execution.parsed.summary.usage_anomalies,
    duration_ms: execution.durationMs,
    stderr: execution.stderr,
    stderr_truncated: false,
    termination_forced: false,
    executor_result: {
      valid: true,
      value: {
        status: "completed",
        summary: "one scripted synthetic shell tool loop completed",
        changes: ["message.txt"],
        checks: ["registered patch matched", "worktree witness returned"],
        risks: ["integration capability only"],
      },
      errors: [],
    },
    invocation: {
      executable: "/usr/local/bin/codex",
      arguments: invocationArguments,
      cwd: "/workspace",
      prompt_sha256: execution.probe.prompt_sha256,
      config_sha256: execution.probe.config_sha256,
      raw_jsonl_path: rawPath,
    },
    raw_jsonl: {
      path: rawPath,
      bytes: rawBytes.length,
      sha256: toolLoopSha256(rawBytes),
    },
  };
  const attempt = await writeAttemptEvidenceBundle({
    evidenceDirectory: attemptDirectory,
    evidenceRoot,
    metadata: {
      attempt_id: attemptId,
      benchmark_id: TARGET_BENCHMARK_ID,
      task_id: TARGET_TASK_ID,
      condition: "A",
      repetition: 1,
      base_commit: state.baseCommit,
      evidence_eligible: false,
      recorded_at: recordedAt,
    },
    executionResult,
    worktreeChanges,
  });
  const replayRoot = join(state.paths.controllerPrivate, "replay-worktrees");
  const assetsRoot = join(state.paths.controllerPrivate, "judge-assets");
  const judgeRoot = join(state.paths.controllerPrivate, "judge-targets");
  const lockRoot = join(state.paths.controllerPrivate, "locks");
  for (const directory of [replayRoot, assetsRoot, judgeRoot, lockRoot]) await mkdir(directory, { mode: 0o700 });
  const replay = await replayAttemptPatch({
    attemptEvidenceDirectory: attemptDirectory,
    evidenceRoot,
    repository: state.paths.target,
    repositoryRoot: state.paths.directory,
    replayWorktree: join(replayRoot, `${attemptId}-replay`),
    replayWorktreeRoot: replayRoot,
    recordedAt: new Date(new Date(recordedAt).getTime() + 1).toISOString(),
  });
  const judge = await runPrecommittedJudge({
    attemptEvidenceDirectory: attemptDirectory,
    evidenceRoot,
    targetRepository: state.paths.target,
    targetRepositoryRoot: state.paths.directory,
    controllerRepository: state.paths.controller,
    controllerRepositoryRoot: state.paths.directory,
    controllerPrivateRoot: state.paths.controllerPrivate,
    assetsWorktreeRoot: assetsRoot,
    judgeWorktreeRoot: judgeRoot,
    lockPath: join(lockRoot, "judge.lock"),
    judgeCommit: state.judgeCommit,
    registrationPath: state.judgeRegistrationPath,
    registrationSha256: state.judgeRegistrationSha256,
    recordedAt: new Date(new Date(recordedAt).getTime() + 2).toISOString(),
    executorReadBarrierEnforced: false,
  });
  const [verifiedAttempt, verifiedReplay, verifiedJudge] = await Promise.all([
    verifyAttemptEvidenceBundle({ evidenceDirectory: attemptDirectory, evidenceRoot }),
    verifyPatchReplayRecord({ attemptEvidenceDirectory: attemptDirectory, evidenceRoot }),
    verifyJudgeResult({
      attemptEvidenceDirectory: attemptDirectory,
      evidenceRoot,
      targetRepository: state.paths.target,
      targetRepositoryRoot: state.paths.directory,
      controllerRepository: state.paths.controller,
      controllerRepositoryRoot: state.paths.directory,
    }),
  ]);
  if (verifiedAttempt.evidence_eligible !== false || verifiedReplay.accepted_task !== null ||
      verifiedJudge.accepted_task !== true || judge.record.isolation.executor_read_barrier_enforced !== false) {
    throw new CodexToolLoopPreflightError("PIPELINE_INVALID", "attempt, replay, or pipeline judge result is invalid");
  }
  return {
    attempt_id: attemptId,
    attempt_manifest_sha256: attempt.manifest.sha256,
    expected_patch_sha256: state.assets.support.expectedPatch.sha256,
    patch_sha256: worktreeChanges.patch.sha256,
    replay_manifest_sha256: replay.manifest.sha256,
    judge_manifest_sha256: judge.manifest.sha256,
    judge_accepted: true,
    judge_semantics: "pipeline-compatibility-only",
    executor_read_barrier_enforced: false,
  };
}

async function scanPersistedTree(root, forbiddenValues) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) throw new CodexToolLoopPreflightError("ARTIFACT_INVALID", "record tree contains a symbolic link");
    if (entry.isDirectory()) await scanPersistedTree(path, forbiddenValues);
    else if (!entry.isFile()) throw new CodexToolLoopPreflightError("ARTIFACT_INVALID", "record tree contains a non-file entry");
    else {
      const bytes = await readFile(path);
      if (forbiddenValues.some((value) => value && bytes.includes(Buffer.from(value)))) {
        throw new CodexToolLoopPreflightError("SECRET_LEAK_DETECTED", "record tree contains credential or token bytes");
      }
    }
  }
}

async function cleanupRun(state) {
  const errors = [];
  for (const role of ["executor", "gateway", "upstream"]) {
    if (!state.containers[role]) continue;
    const result = await callDocker(state, "cleanup", ["rm", "--force", state.containers[role]], { allowNonZero: true }).catch(() => null);
    if (!result || result.exit_code !== 0) errors.push(`container-${role}`);
  }
  for (const role of ["attempt", "upstream"]) {
    if (!state.networks[role].id) continue;
    const result = await callDocker(state, "cleanup", ["network", "rm", state.networks[role].name], { allowNonZero: true }).catch(() => null);
    if (!result || result.exit_code !== 0) errors.push(`network-${role}`);
  }
  if (state.paths.directory) {
    await rm(state.paths.directory, { recursive: true, force: false, maxRetries: 2 }).catch(() => errors.push("temporary-workspace"));
  }
  await assertNoRunResources(state).catch(() => errors.push("labeled-resource-sweep"));
  if (state.paths.directory && await lstat(state.paths.directory).catch(() => null)) errors.push("temporary-workspace-present");
  state.cleanup = {
    complete: errors.length === 0,
    containers_removed: !errors.some((value) => value.startsWith("container")),
    networks_removed: !errors.some((value) => value.startsWith("network") || value === "labeled-resource-sweep"),
    secrets_removed: !errors.some((value) => value.includes("workspace")),
    temporary_files_removed: !errors.some((value) => value.includes("workspace")),
    errors,
  };
  if (errors.length > 0) throw new CodexToolLoopPreflightError("CLEANUP_FAILED", `cleanup failed: ${errors.join(", ")}`);
}

function claimStatement() {
  return "Pinned Codex CLI rust-v0.144.6 completed one scripted synthetic two-request command-tool loop inside a Docker executor with Codex's built-in sandbox disabled (--sandbox danger-full-access); Docker was the sole filesystem and network enforcement boundary. Integration capability only, evidence_eligible:false; not defense-in-depth or production isolation.";
}

function validateClaimWording(statement) {
  const required = [
    "Codex's built-in sandbox disabled",
    "Docker was the sole filesystem and network enforcement boundary",
    "Integration capability only",
    "not defense-in-depth or production isolation",
  ];
  const banned = ["secure execution", "isolated by Codex", "benchmark result", "% code quality"];
  if (!required.every((value) => statement.includes(value)) ||
      banned.some((value) => statement.toLowerCase().includes(value.toLowerCase()))) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "claim wording crossed its capability boundary");
  }
}

function createRecord(state, execution, pipeline, recordedAt) {
  if (!state.cleanup?.complete) throw new CodexToolLoopPreflightError("CLEANUP_FAILED", "record cannot be created before verified cleanup");
  return {
    schema_version: 1,
    kind: "codex-tool-loop-integration-capability",
    authority: "integration-capability-only",
    evidence_eligible: false,
    acceptance_effect: null,
    run_id: state.runId,
    recorded_at: recordedAt,
    registration_sha256: state.assets.registrationSha256,
    claim: {
      statement: claimStatement(),
      scripted_tool_loop_completed: true,
      codex_solved_task: false,
      benchmark_eligible: false,
      hosted_provider_exercised: false,
      real_provider_credential: false,
      provider_tls_exercised: false,
      general_model_api_only_egress: false,
      production_ready: false,
      quality_percentage_supported: false,
    },
    limitations: [...CODEX_TOOL_LOOP_LIMITATIONS],
    source: {
      brain_commit: state.brainCommit,
      task_id: TARGET_TASK_ID,
      benchmark_id: TARGET_BENCHMARK_ID,
      synthetic: true,
    },
    package: {
      name: CODEX_PREFLIGHT_PACKAGE.name,
      package_version: CODEX_PREFLIGHT_PACKAGE.package_version,
      cli_version: CODEX_PREFLIGHT_PACKAGE.cli_version,
      package_sha512: CODEX_PREFLIGHT_PACKAGE.sha512,
      binary_sha256: CODEX_PREFLIGHT_PACKAGE.binary_sha256,
    },
    engine: state.engine,
    policy: publicCodexToolLoopPolicy(),
    configuration: {
      model: CODEX_TOOL_LOOP_MODEL,
      request_budget: CODEX_TOOL_LOOP_REQUEST_BUDGET,
      prompt_sha256: execution.probe.prompt_sha256,
      config_sha256: execution.probe.config_sha256,
      task_packet_sha256: state.assets.support.task.sha256,
      expected_patch_sha256: state.assets.support.expectedPatch.sha256,
    },
    images: Object.fromEntries(Object.entries(state.images).map(([role, image]) => [role, { ...image }])),
    topology: {
      internal_networks: 2,
      executor_writable_bind_mounts: ["/workspace"],
      executor_forbidden_mounts_absent: true,
      docker_socket_absent: true,
      pre_start: state.topology.pre_start,
      post_exit: state.topology.post_exit,
      workspace_integrity: execution.workspaceIntegrity,
    },
    transcripts: {
      executor_jsonl_sha256: execution.executorJsonl.sha256,
      gateway_log_sha256: execution.gatewayArtifact.sha256,
      upstream_log_sha256: execution.upstreamArtifact.sha256,
      gateway_request_sha256: execution.services.gateway_request_sha256,
      upstream_response_sha256: execution.services.response_sha256,
      call_id: execution.services.call_id,
      tool_command_sha256: execution.parsed.command.command_sha256,
      tool_output_sha256: execution.parsed.command.output_sha256,
      child_token_environment_absent: execution.parsed.command.child_token_environment_absent,
      child_token_file_readable: execution.parsed.command.child_token_file_readable,
      worktree_witness_sha256: execution.services.witness_sha256,
      tool_output_verified: true,
      final_output: `BRAIN_TOOL_LOOP_COMPLETE_${state.nonce}`,
      codex_event_count: execution.parsed.summary.event_count,
      usage: execution.parsed.summary.usage,
    },
    pipeline: { ...pipeline },
    judge: {
      accepted: true,
      semantic_authority: "pipeline-compatibility-only",
      executor_read_barrier_enforced: false,
    },
    cleanup: state.cleanup,
    artifacts: state.artifacts,
  };
}

async function writeRecord(state, record) {
  const bytes = Buffer.from(serializeCanonicalJson(record), "utf8");
  if (bytes.length > CODEX_TOOL_LOOP_POLICY.max_record_bytes) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "record exceeds its byte limit");
  }
  const sha256 = toolLoopSha256(bytes);
  await writeFile(join(state.recordDirectory, RECORD_NAME), bytes, { flag: "wx", mode: 0o600 });
  await writeFile(join(state.recordDirectory, RECORD_HASH_NAME), `${sha256}  ${RECORD_NAME}\n`, { flag: "wx", mode: 0o600 });
  return { bytes: bytes.length, sha256 };
}

async function verifyArtifactDescriptor(descriptor, directory) {
  requireExactKeys(descriptor, ["bytes", "label", "path", "sha256"], "artifact descriptor");
  requireString(descriptor.label, "artifact label", 128);
  requireString(descriptor.path, "artifact path", 512);
  if (isAbsolute(descriptor.path) || !Number.isSafeInteger(descriptor.bytes) || descriptor.bytes < 0 ||
      !HASH_PATTERN.test(descriptor.sha256 ?? "")) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "artifact descriptor is invalid");
  }
  const path = resolve(directory, descriptor.path);
  if (!inside(directory, path)) throw new CodexToolLoopPreflightError("RECORD_INVALID", "artifact path escaped the record");
  const canonical = await realpath(path);
  if (!inside(directory, canonical)) throw new CodexToolLoopPreflightError("RECORD_INVALID", "artifact realpath escaped the record");
  const information = await stat(canonical);
  if (!information.isFile() || information.size !== descriptor.bytes ||
      await hashFileSha256(canonical) !== descriptor.sha256) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", `artifact ${descriptor.label} failed verification`);
  }
}

function validateRecordShape(record) {
  requireExactKeys(record, [
    "schema_version", "kind", "authority", "evidence_eligible", "acceptance_effect", "run_id",
    "recorded_at", "registration_sha256", "claim", "limitations", "source", "package", "engine",
    "policy", "configuration", "images", "topology", "transcripts", "pipeline", "judge", "cleanup",
    "artifacts",
  ], "record");
  if (record.schema_version !== 1 || record.kind !== "codex-tool-loop-integration-capability" ||
      record.authority !== "integration-capability-only" || record.evidence_eligible !== false ||
      record.acceptance_effect !== null || !RUN_ID_PATTERN.test(record.run_id ?? "") ||
      !HASH_PATTERN.test(record.registration_sha256 ?? "")) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "record identity is invalid");
  }
  if (new Date(record.recorded_at).toISOString() !== record.recorded_at) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "record timestamp is invalid");
  }
  requireExactKeys(record.claim, [
    "statement", "scripted_tool_loop_completed", "codex_solved_task", "benchmark_eligible",
    "hosted_provider_exercised", "real_provider_credential", "provider_tls_exercised",
    "general_model_api_only_egress", "production_ready", "quality_percentage_supported",
  ], "claim");
  if (record.claim.statement !== claimStatement() || record.claim.scripted_tool_loop_completed !== true ||
      record.claim.codex_solved_task !== false || record.claim.benchmark_eligible !== false ||
      record.claim.hosted_provider_exercised !== false || record.claim.real_provider_credential !== false ||
      record.claim.provider_tls_exercised !== false || record.claim.general_model_api_only_egress !== false ||
      record.claim.production_ready !== false || record.claim.quality_percentage_supported !== false) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "claim boundary is invalid");
  }
  validateClaimWording(record.claim.statement);
  requireExactKeys(record.source, ["benchmark_id", "brain_commit", "synthetic", "task_id"], "source");
  requireExactKeys(record.package, [
    "binary_sha256", "cli_version", "name", "package_sha512", "package_version",
  ], "package");
  requireExactKeys(record.engine, [
    "architecture", "executable_sha256", "kernel_version", "operating_system", "security_options",
    "server_version",
  ], "engine");
  requireExactKeys(record.configuration, [
    "config_sha256", "expected_patch_sha256", "model", "prompt_sha256", "request_budget",
    "task_packet_sha256",
  ], "configuration");
  if (record.configuration.request_budget !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
      record.configuration.model !== CODEX_TOOL_LOOP_MODEL) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "capability assertions are inconsistent");
  }
  requireExactKeys(record.images, ["executor", "gateway", "upstream"], "images");
  requireExactKeys(record.topology, [
    "docker_socket_absent", "executor_forbidden_mounts_absent", "executor_writable_bind_mounts",
    "internal_networks", "post_exit", "pre_start", "workspace_integrity",
  ], "topology");
  requireExactKeys(record.transcripts, [
    "call_id", "child_token_environment_absent", "child_token_file_readable", "codex_event_count",
    "executor_jsonl_sha256", "final_output", "gateway_log_sha256", "gateway_request_sha256",
    "tool_command_sha256", "tool_output_sha256", "tool_output_verified", "upstream_log_sha256",
    "upstream_response_sha256", "usage", "worktree_witness_sha256",
  ], "transcripts");
  const pipelineKeys = [
    "attempt_id", "attempt_manifest_sha256", "executor_read_barrier_enforced", "expected_patch_sha256",
    "judge_accepted", "judge_manifest_sha256", "judge_semantics", "patch_sha256", "replay_manifest_sha256",
  ];
  const observedPipelineKeys = Object.keys(requirePlainObject(record.pipeline, "pipeline")).sort();
  if (
    JSON.stringify(observedPipelineKeys) !== JSON.stringify([...pipelineKeys].sort()) &&
    JSON.stringify(observedPipelineKeys) !== JSON.stringify([...pipelineKeys, "attemptDirectory"].sort())
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "pipeline has unexpected or missing fields");
  requireExactKeys(record.judge, ["accepted", "executor_read_barrier_enforced", "semantic_authority"], "judge");
  requireExactKeys(record.cleanup, [
    "complete", "containers_removed", "errors", "networks_removed", "secrets_removed",
    "temporary_files_removed",
  ], "cleanup");

  if (
    record.source.brain_commit === undefined || !GIT_COMMIT_PATTERN.test(record.source.brain_commit) ||
    record.source.task_id !== TARGET_TASK_ID || record.source.benchmark_id !== TARGET_BENCHMARK_ID ||
    record.source.synthetic !== true || record.package.name !== CODEX_PREFLIGHT_PACKAGE.name ||
    record.package.package_version !== CODEX_PREFLIGHT_PACKAGE.package_version ||
    record.package.cli_version !== CODEX_PREFLIGHT_PACKAGE.cli_version ||
    record.package.package_sha512 !== CODEX_PREFLIGHT_PACKAGE.sha512 ||
    record.package.binary_sha256 !== CODEX_PREFLIGHT_PACKAGE.binary_sha256 ||
    record.engine.architecture !== "x86_64" || !HASH_PATTERN.test(record.engine.executable_sha256 ?? "") ||
    typeof record.engine.kernel_version !== "string" || record.engine.kernel_version.length === 0 ||
    typeof record.engine.operating_system !== "string" || record.engine.operating_system.length === 0 ||
    !Array.isArray(record.engine.security_options) ||
    !(record.engine.server_version === null || typeof record.engine.server_version === "string")
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "source, package, or engine boundary is invalid");
  if (JSON.stringify(record.limitations) !== JSON.stringify([...CODEX_TOOL_LOOP_LIMITATIONS]) ||
      serializeCanonicalJson(record.policy) !== serializeCanonicalJson(publicCodexToolLoopPolicy())) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "policy or limitations differ from v1");
  }
  if (record.configuration?.request_budget !== 2 || record.configuration?.model !== CODEX_TOOL_LOOP_MODEL ||
      record.transcripts?.tool_output_verified !== true ||
      record.transcripts?.child_token_environment_absent !== true ||
      record.transcripts?.child_token_file_readable !== true ||
      record.pipeline?.judge_semantics !== "pipeline-compatibility-only" ||
      record.pipeline?.judge_accepted !== true || record.pipeline?.executor_read_barrier_enforced !== false ||
      record.judge?.accepted !== true || record.judge?.semantic_authority !== "pipeline-compatibility-only" ||
      record.judge?.executor_read_barrier_enforced !== false || record.cleanup?.complete !== true ||
      record.cleanup?.containers_removed !== true || record.cleanup?.networks_removed !== true ||
      record.cleanup?.secrets_removed !== true || record.cleanup?.temporary_files_removed !== true ||
      !Array.isArray(record.cleanup?.errors) || record.cleanup.errors.length !== 0) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "capability assertions are inconsistent");
  }
  if (
    record.topology.internal_networks !== 2 || record.topology.docker_socket_absent !== true ||
    record.topology.executor_forbidden_mounts_absent !== true ||
    !exactSequence(record.topology.executor_writable_bind_mounts, ["/workspace"])
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "topology claim is invalid");
  requireExactKeys(record.topology.pre_start, ["executor", "gateway", "upstream"], "pre-start topology");
  requireExactKeys(record.topology.post_exit, ["executor", "gateway", "upstream"], "post-exit topology");
  const entropy = record.run_id.slice(-12);
  const expectedNetworks = {
    executor: [`brain-tool-loop-attempt-${entropy}`],
    gateway: [`brain-tool-loop-attempt-${entropy}`, `brain-tool-loop-upstream-${entropy}`],
    upstream: [`brain-tool-loop-upstream-${entropy}`],
  };
  const expectedMounts = {
    executor: [
      { readonly: true, target: "/run/secrets/attempt-token" },
      { readonly: false, target: "/workspace" },
    ],
    gateway: [
      { readonly: true, target: "/run/secrets/attempt-token" },
      { readonly: true, target: "/run/secrets/upstream-credential" },
    ],
    upstream: [
      { readonly: true, target: "/run/fixtures/witness" },
      { readonly: true, target: "/run/secrets/upstream-credential" },
    ],
  };
  for (const role of ["executor", "gateway", "upstream"]) {
    requireExactKeys(record.images[role], ["id", "recipe_sha256"], `${role} image`);
    if (!IMAGE_ID_PATTERN.test(record.images[role].id ?? "") ||
        !HASH_PATTERN.test(record.images[role].recipe_sha256 ?? "")) {
      throw new CodexToolLoopPreflightError("RECORD_INVALID", `${role} image boundary is invalid`);
    }
    for (const [phase, state] of [["pre_start", "created"], ["post_exit", "exited"]]) {
      const facts = record.topology[phase][role];
      requireExactKeys(facts, ["id", "image_id", "mounts", "networks", "role", "state"], `${phase} ${role}`);
      if (!Array.isArray(facts.mounts) || !Array.isArray(facts.networks)) {
        throw new CodexToolLoopPreflightError("RECORD_INVALID", `${phase} ${role} topology is invalid`);
      }
      for (const mount of facts.mounts) requireExactKeys(mount, ["readonly", "target"], `${role} mount`);
      if (!CONTAINER_ID_PATTERN.test(facts.id ?? "") || facts.image_id !== record.images[role].id ||
          facts.role !== role || facts.state !== state ||
          serializeCanonicalJson(facts.mounts) !== serializeCanonicalJson(expectedMounts[role]) ||
          !exactSequence(facts.networks, expectedNetworks[role])) {
        throw new CodexToolLoopPreflightError("RECORD_INVALID", `${phase} ${role} topology is invalid`);
      }
    }
    if (record.topology.pre_start[role].id !== record.topology.post_exit[role].id) {
      throw new CodexToolLoopPreflightError("RECORD_INVALID", `${role} container identity changed`);
    }
  }
  const integrity = record.topology?.workspace_integrity;
  requireExactKeys(integrity, [
    "git_baseline_sha256", "git_post_run_sha256", "git_unchanged", "protected_metadata_paths_absent",
    "root_entries_unchanged", "workspace_baseline_bytes", "workspace_post_run_bound_bytes",
    "workspace_post_run_bound_enforced", "workspace_post_run_bytes",
  ], "workspace integrity");
  if (integrity?.git_unchanged !== true || integrity?.protected_metadata_paths_absent !== true ||
      integrity?.root_entries_unchanged !== true || integrity?.workspace_post_run_bound_enforced !== true ||
      integrity?.workspace_post_run_bound_bytes !== MAX_SYNTHETIC_WORKSPACE_BYTES ||
      !Number.isSafeInteger(integrity.workspace_baseline_bytes) || integrity.workspace_baseline_bytes < 1 ||
      !Number.isSafeInteger(integrity.workspace_post_run_bytes) || integrity.workspace_post_run_bytes < 1 ||
      integrity.workspace_post_run_bytes > MAX_SYNTHETIC_WORKSPACE_BYTES ||
      integrity.git_baseline_sha256 !== integrity.git_post_run_sha256) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "workspace integrity boundary is invalid");
  }
  const completion = /^BRAIN_TOOL_LOOP_COMPLETE_([a-f0-9]{64})$/u.exec(record.transcripts.final_output ?? "");
  requireExactKeys(record.transcripts.usage, [
    "cached_input_tokens", "input_tokens", "output_tokens", "reasoning_output_tokens",
  ], "transcript usage");
  if (
    completion === null || record.transcripts.call_id !== `call_brain_${completion[1].slice(0, 24)}` ||
    !Number.isSafeInteger(record.transcripts.codex_event_count) || record.transcripts.codex_event_count < 1 ||
    !Array.isArray(record.transcripts.gateway_request_sha256) ||
    record.transcripts.gateway_request_sha256.length !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
    !Array.isArray(record.transcripts.upstream_response_sha256) ||
    record.transcripts.upstream_response_sha256.length !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
    [...record.transcripts.gateway_request_sha256, ...record.transcripts.upstream_response_sha256]
      .some((value) => !HASH_PATTERN.test(value ?? "")) ||
    Object.values(record.transcripts.usage).some((value) => !Number.isSafeInteger(value) || value < 0) ||
    record.pipeline.attempt_id !== `${TARGET_TASK_ID}-R1-${entropy}` ||
    record.pipeline.expected_patch_sha256 !== record.configuration.expected_patch_sha256 ||
    record.pipeline.patch_sha256 !== record.configuration.expected_patch_sha256
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "transcript or pipeline binding is invalid");
  for (const hash of [
    record.configuration.prompt_sha256,
    record.configuration.config_sha256,
    record.configuration.task_packet_sha256,
    record.configuration.expected_patch_sha256,
    record.transcripts.executor_jsonl_sha256,
    record.transcripts.gateway_log_sha256,
    record.transcripts.upstream_log_sha256,
    record.transcripts.tool_command_sha256,
    record.transcripts.tool_output_sha256,
    record.transcripts.worktree_witness_sha256,
    integrity.git_baseline_sha256,
    integrity.git_post_run_sha256,
    record.pipeline.attempt_manifest_sha256,
    record.pipeline.expected_patch_sha256,
    record.pipeline.patch_sha256,
    record.pipeline.replay_manifest_sha256,
    record.pipeline.judge_manifest_sha256,
  ]) if (!HASH_PATTERN.test(hash ?? "")) throw new CodexToolLoopPreflightError("RECORD_INVALID", "record contains an invalid hash");
  if (!Array.isArray(record.artifacts) ||
      !exactSequence(record.artifacts.map((item) => item.label), Object.keys(RECORD_ARTIFACT_PATHS)) ||
      record.artifacts.some((item) => RECORD_ARTIFACT_PATHS[item.label] !== item.path)) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "artifact registry is invalid");
  }
}

function verifyRecordedRegistration(registrationBytes, record) {
  const registration = parseSingleJson(registrationBytes, "recorded registration");
  requireExactKeys(registration, [
    "acceptance_effect", "benchmark_evidence_eligible", "claim_scope", "codex_package",
    "codex_solved_task", "fixture_hashes", "gateway_dependency", "hosted_provider",
    "implementation_files", "kind", "platform", "policy_id", "production_ready", "provider_tls",
    "quality_percentage_supported", "real_provider_credential", "recipes", "record_schema",
    "record_schema_sha256", "schema_version", "scripted_tool_loop_only",
  ], "recorded registration");
  if (
    registration.schema_version !== 1 ||
    registration.kind !== "codex-tool-loop-integration-preflight-registration" ||
    registration.policy_id !== CODEX_TOOL_LOOP_POLICY.id ||
    registration.claim_scope !== "integration-capability-only" ||
    registration.platform !== CODEX_TOOL_LOOP_POLICY.platform ||
    registration.acceptance_effect !== null || registration.scripted_tool_loop_only !== true ||
    [
      registration.benchmark_evidence_eligible,
      registration.codex_solved_task,
      registration.hosted_provider,
      registration.production_ready,
      registration.provider_tls,
      registration.quality_percentage_supported,
      registration.real_provider_credential,
    ].some((value) => value !== false)
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded registration authority is invalid");
  requireExactKeys(registration.codex_package, [
    "binary_sha256", "cli_version", "name", "package_bytes", "package_version", "sha512",
  ], "registered package");
  if (
    registration.codex_package.name !== CODEX_PREFLIGHT_PACKAGE.name ||
    registration.codex_package.package_version !== CODEX_PREFLIGHT_PACKAGE.package_version ||
    registration.codex_package.cli_version !== CODEX_PREFLIGHT_PACKAGE.cli_version ||
    registration.codex_package.package_bytes !== CODEX_PREFLIGHT_PACKAGE.package_bytes ||
    registration.codex_package.sha512 !== CODEX_PREFLIGHT_PACKAGE.sha512 ||
    registration.codex_package.binary_sha256 !== CODEX_PREFLIGHT_PACKAGE.binary_sha256
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded registration package pin is invalid");
  requireExactKeys(registration.gateway_dependency, [
    "configured_request_budget", "default_request_budget", "maximum_request_budget", "policy_id",
    "program_sha256", "registration_sha256",
  ], "registered gateway dependency");
  if (
    registration.gateway_dependency.policy_id !== "offline-model-gateway-preflight-v1" ||
    registration.gateway_dependency.default_request_budget !== 1 ||
    registration.gateway_dependency.maximum_request_budget !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
    registration.gateway_dependency.configured_request_budget !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
    !HASH_PATTERN.test(registration.gateway_dependency.program_sha256 ?? "") ||
    !HASH_PATTERN.test(registration.gateway_dependency.registration_sha256 ?? "")
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded gateway dependency is invalid");
  if (!Array.isArray(registration.implementation_files) || registration.implementation_files.length < 1) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded implementation registry is invalid");
  }
  const implementationPaths = new Set();
  for (const item of registration.implementation_files) {
    requireExactKeys(item, ["path", "sha256"], "registered implementation");
    if (typeof item.path !== "string" || item.path.length === 0 || isAbsolute(item.path) ||
        implementationPaths.has(item.path) || !HASH_PATTERN.test(item.sha256 ?? "")) {
      throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded implementation entry is invalid");
    }
    implementationPaths.add(item.path);
  }
  requireExactKeys(registration.fixture_hashes, ["expected_patch", "judge", "message", "task"], "registered fixtures");
  for (const [name, fixture] of Object.entries(registration.fixture_hashes)) {
    requireExactKeys(fixture, ["path", "sha256"], `registered ${name} fixture`);
    if (typeof fixture.path !== "string" || isAbsolute(fixture.path) || !HASH_PATTERN.test(fixture.sha256 ?? "")) {
      throw new CodexToolLoopPreflightError("RECORD_INVALID", `registered ${name} fixture is invalid`);
    }
  }
  if (
    registration.fixture_hashes.expected_patch.sha256 !== record.configuration.expected_patch_sha256 ||
    registration.record_schema !== SUPPORT_ASSETS.schema ||
    !HASH_PATTERN.test(registration.record_schema_sha256 ?? "")
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded fixture or schema binding is invalid");
  requireExactKeys(registration.recipes, ["executor", "gateway", "upstream"], "registered recipes");
  for (const role of ["executor", "gateway", "upstream"]) {
    const recipe = registration.recipes[role];
    requireExactKeys(recipe, [
      "base_image", "dockerfile", "dockerfile_sha256", "platform", "program_hashes", "recipe_sha256",
    ], `registered ${role} recipe`);
    if (
      recipe.base_image !== CODEX_TOOL_LOOP_POLICY.node_base || recipe.platform !== CODEX_TOOL_LOOP_POLICY.platform ||
      typeof recipe.dockerfile !== "string" || isAbsolute(recipe.dockerfile) ||
      !HASH_PATTERN.test(recipe.dockerfile_sha256 ?? "") ||
      recipe.recipe_sha256 !== record.images[role].recipe_sha256 ||
      !Array.isArray(recipe.program_hashes) || recipe.program_hashes.length < 1
    ) throw new CodexToolLoopPreflightError("RECORD_INVALID", `recorded ${role} recipe is invalid`);
    for (const program of recipe.program_hashes) {
      requireExactKeys(program, ["path", "sha256"], `registered ${role} program`);
      if (typeof program.path !== "string" || isAbsolute(program.path) || !HASH_PATTERN.test(program.sha256 ?? "")) {
        throw new CodexToolLoopPreflightError("RECORD_INVALID", `recorded ${role} program is invalid`);
      }
    }
  }
  return registration;
}

function verifyRecordedServiceEvidence(gatewayBytes, upstreamBytes, record) {
  const gateway = parseJsonLines(gatewayBytes, "recorded gateway log");
  const upstream = parseJsonLines(upstreamBytes, "recorded upstream log");
  if (gateway.some((event) => !new Set([
    "gateway-ready", "request-rejected", "request-reserved", "response-forwarded",
  ]).has(event.event)) || upstream.some((event) => !new Set([
    "upstream-ready", "upstream-accepted",
  ]).has(event.event))) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded service log has an unexpected event");
  }
  const readyGateway = gateway.filter((event) => event.event === "gateway-ready");
  const readyUpstream = upstream.filter((event) => event.event === "upstream-ready");
  const reserved = gateway.filter((event) => event.event === "request-reserved");
  const forwarded = gateway.filter((event) => event.event === "response-forwarded");
  const rejected = gateway.filter((event) => event.event === "request-rejected");
  const accepted = upstream.filter((event) => event.event === "upstream-accepted");
  if (readyGateway.length !== 1 || readyUpstream.length !== 1 ||
      reserved.length !== 2 || forwarded.length !== 2 || accepted.length !== 2) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded service flow is incomplete");
  }
  requireExactKeys(readyGateway[0], ["credential_sha256", "event", "request_budget", "run_id"], "gateway readiness");
  requireExactKeys(readyUpstream[0], [
    "credential_sha256", "event", "nonce_sha256", "run_id", "witness_sha256",
  ], "upstream readiness");
  const nonce = record.transcripts.final_output.slice("BRAIN_TOOL_LOOP_COMPLETE_".length);
  if (
    readyGateway[0].run_id !== record.run_id || readyUpstream[0].run_id !== record.run_id ||
    readyGateway[0].request_budget !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
    !HASH_PATTERN.test(readyGateway[0].credential_sha256 ?? "") ||
    readyGateway[0].credential_sha256 !== readyUpstream[0].credential_sha256 ||
    readyUpstream[0].nonce_sha256 !== toolLoopSha256(nonce) ||
    readyUpstream[0].witness_sha256 !== record.transcripts.worktree_witness_sha256
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded service readiness is invalid");
  for (const event of rejected) {
    requireExactKeys(event, ["code", "event", "status"], "gateway rejection");
    if (event.code !== "METHOD_NOT_ALLOWED" || event.status !== 405) {
      throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded gateway rejection is invalid");
    }
  }
  for (let index = 0; index < 2; index += 1) {
    requireExactKeys(reserved[index], ["event", "forwarded", "request_budget", "request_sha256"], "gateway reservation");
    requireExactKeys(forwarded[index], [
      "bytes", "content_type", "event", "request_sha256", "status",
    ], "gateway forwarding");
    requireExactKeys(accepted[index], [
      "accepted_requests", "body_bytes", "call_id", "credential_sha256", "event", "model",
      "request_sha256", "response_sha256", "step", "stream", "tool_output_verified", "witness_sha256",
    ], "upstream acceptance");
    if (
      reserved[index].forwarded !== index + 1 ||
      reserved[index].request_budget !== CODEX_TOOL_LOOP_REQUEST_BUDGET ||
      reserved[index].request_sha256 !== record.transcripts.gateway_request_sha256[index] ||
      forwarded[index].request_sha256 !== reserved[index].request_sha256 ||
      forwarded[index].content_type !== "text/event-stream" || forwarded[index].status !== 200 ||
      !Number.isSafeInteger(forwarded[index].bytes) || forwarded[index].bytes < 1 ||
      accepted[index].accepted_requests !== index + 1 || accepted[index].step !== index + 1 ||
      !Number.isSafeInteger(accepted[index].body_bytes) || accepted[index].body_bytes < 1 ||
      accepted[index].call_id !== record.transcripts.call_id ||
      accepted[index].credential_sha256 !== readyGateway[0].credential_sha256 ||
      accepted[index].model !== CODEX_TOOL_LOOP_MODEL || accepted[index].stream !== true ||
      accepted[index].request_sha256 !== reserved[index].request_sha256 ||
      accepted[index].response_sha256 !== record.transcripts.upstream_response_sha256[index] ||
      accepted[index].tool_output_verified !== (index === 1) ||
      accepted[index].witness_sha256 !== record.transcripts.worktree_witness_sha256
    ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded service transcript is inconsistent");
  }
}

function verifyRecordedExecutorProbe(bytes, record) {
  const probe = parseSingleJson(bytes, "recorded executor probe");
  if (serializeCanonicalJson(probe) !== bytes.toString("utf8")) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded executor probe is not canonical");
  }
  requireExactKeys(probe, [
    "auth_helper_invocations", "bridge_gateway_blocked", "codex_binary_sha256", "codex_exit_code",
    "codex_home_auth_absent", "codex_version", "config_sha256", "credential_roots_absent",
    "expected_output", "forbidden_environment_absent", "forbidden_mounts_absent", "host_alias_blocked",
    "kind", "nonce", "prompt_sha256", "public_ip_blocked", "root_write_blocked", "schema_version",
    "secret_prefix_absent", "token_mount_present", "token_sha256", "uid", "upstream_direct_blocked",
  ], "recorded executor probe");
  const nonce = record.transcripts.final_output.slice("BRAIN_TOOL_LOOP_COMPLETE_".length);
  if (
    probe.schema_version !== 1 || probe.kind !== "codex-tool-loop-executor-probe" || probe.nonce !== nonce ||
    probe.uid !== 65532 || probe.codex_version !== `codex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}` ||
    probe.codex_binary_sha256 !== CODEX_PREFLIGHT_PACKAGE.binary_sha256 || probe.codex_exit_code !== 0 ||
    probe.prompt_sha256 !== record.configuration.prompt_sha256 ||
    probe.config_sha256 !== record.configuration.config_sha256 ||
    probe.expected_output !== record.transcripts.final_output || !HASH_PATTERN.test(probe.token_sha256 ?? "") ||
    !Number.isSafeInteger(probe.auth_helper_invocations) || probe.auth_helper_invocations < 1 ||
    probe.auth_helper_invocations > 8 || [
      probe.bridge_gateway_blocked, probe.codex_home_auth_absent, probe.credential_roots_absent,
      probe.forbidden_environment_absent, probe.forbidden_mounts_absent, probe.host_alias_blocked,
      probe.public_ip_blocked, probe.root_write_blocked, probe.secret_prefix_absent,
      probe.token_mount_present, probe.upstream_direct_blocked,
    ].some((value) => value !== true)
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded executor probe is inconsistent");
}

function verifyRecordedExecutorEvidence(bytes, attempt, record) {
  const events = parseJsonLines(bytes, "recorded Codex JSONL");
  const commands = events.filter((event) =>
    event.type === "item.completed" && event.item?.type === "command_execution");
  if (commands.length !== 1) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded Codex command count is invalid");
  }
  const output = String(commands[0].item.aggregated_output ?? commands[0].item.output ?? "");
  const witnesses = [...output.matchAll(/BRAIN_TOOL_LOOP_WITNESS_([a-f0-9]{64})/gu)];
  if (witnesses.length !== 1 || toolLoopSha256(witnesses[0][1]) !== record.transcripts.worktree_witness_sha256) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded worktree witness is invalid");
  }
  const parsed = parseCodexJsonl(bytes, attempt.bundle.execution.exit_code, witnesses[0][1]);
  if (
    parsed.summary.status !== "completed" || parsed.summary.terminal_event !== "turn.completed" ||
    parsed.summary.last_agent_message !== record.transcripts.final_output ||
    parsed.summary.event_count !== record.transcripts.codex_event_count ||
    parsed.command.command_sha256 !== record.transcripts.tool_command_sha256 ||
    parsed.command.output_sha256 !== record.transcripts.tool_output_sha256 ||
    serializeCanonicalJson(parsed.summary.usage) !== serializeCanonicalJson(record.transcripts.usage) ||
    serializeCanonicalJson(attempt.bundle.execution.usage) !== serializeCanonicalJson(record.transcripts.usage) ||
    attempt.bundle.execution.status !== "completed" || attempt.bundle.execution.exit_code !== 0 ||
    attempt.bundle.execution.terminal_event !== "turn.completed" ||
    attempt.bundle.execution.event_count !== record.transcripts.codex_event_count ||
    attempt.bundle.execution.raw_jsonl.sha256 !== record.transcripts.executor_jsonl_sha256
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded Codex execution summary is inconsistent");
  const invocation = attempt.bundle.execution.invocation;
  requirePlainObject(invocation, "recorded invocation");
  if (!Array.isArray(invocation.arguments)) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded Codex invocation is inconsistent");
  }
  const baseUrlArgument = invocation.arguments.find((value) =>
    typeof value === "string" && value.startsWith("model_providers.brain_gateway.base_url="));
  const hostMatch = /^model_providers\.brain_gateway\.base_url="http:\/\/((?:[0-9]{1,3}\.){3}[0-9]{1,3}):8080\/v1"$/u
    .exec(baseUrlArgument ?? "");
  if (
    invocation.executable !== "/usr/local/bin/codex" || invocation.cwd !== "/workspace" ||
    hostMatch === null || !exactSequence(invocation.arguments, codexToolLoopInvocationArguments(hostMatch[1])) ||
    invocation.prompt_sha256 !== record.configuration.prompt_sha256 ||
    invocation.config_sha256 !== record.configuration.config_sha256
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded Codex invocation is inconsistent");
}

function verifyRecordedMachineEvidence(artifactBytes, record) {
  const version = parseSingleJson(artifactBytes.get("engine-version"), "recorded engine version");
  const information = parseSingleJson(artifactBytes.get("engine-info"), "recorded engine info");
  if (
    information.OSType !== "linux" || information.Architecture !== record.engine.architecture ||
    information.KernelVersion !== record.engine.kernel_version ||
    information.OperatingSystem !== record.engine.operating_system ||
    serializeCanonicalJson(information.SecurityOptions ?? []) !== serializeCanonicalJson(record.engine.security_options) ||
    (version.Server?.Version ?? null) !== record.engine.server_version ||
    artifactBytes.get("executor-version").toString("utf8").trim() !==
      `codex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}`
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded engine or Codex version facts are inconsistent");
  for (const role of ["executor", "gateway", "upstream"]) {
    const image = inspectImage(artifactBytes.get(`image-${role}`), role, {
      recipe_sha256: record.images[role].recipe_sha256,
    });
    if (image.id !== record.images[role].id) {
      throw new CodexToolLoopPreflightError("RECORD_INVALID", `recorded ${role} image is inconsistent`);
    }
  }
}

function parseRecordedInspect(bytes, label) {
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch (cause) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", `${label} is not valid JSON`, { cause });
  }
  if (!Array.isArray(value) || value.length !== 1 || !value[0] || typeof value[0] !== "object") {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", `${label} inspect count is invalid`);
  }
  return value[0];
}

function mountSource(inspect, target, label) {
  const mounts = (inspect.HostConfig?.Mounts ?? []).filter((mount) => mount.Target === target);
  if (mounts.length !== 1 || typeof mounts[0].Source !== "string" || mounts[0].Source.length === 0) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", `${label} mount source is invalid`);
  }
  return mounts[0].Source;
}

function verifyRecordedTopologyEvidence(artifactBytes, record) {
  const pre = Object.fromEntries(["executor", "gateway", "upstream"].map((role) => [
    role,
    parseRecordedInspect(artifactBytes.get(`container-${role}-pre-start`), `${role} pre-start`),
  ]));
  const post = Object.fromEntries(["executor", "gateway", "upstream"].map((role) => [
    role,
    parseRecordedInspect(artifactBytes.get(`container-${role}-post-exit`), `${role} post-exit`),
  ]));
  const attemptNetwork = parseRecordedInspect(
    artifactBytes.get("network-attempt-pre-start"),
    "attempt network",
  );
  const upstreamNetwork = parseRecordedInspect(
    artifactBytes.get("network-upstream-pre-start"),
    "upstream network",
  );
  const entropy = record.run_id.slice(-12);
  const networkNames = {
    attempt: `brain-tool-loop-attempt-${entropy}`,
    upstream: `brain-tool-loop-upstream-${entropy}`,
  };
  for (const [role, inspect] of [["attempt", attemptNetwork], ["upstream", upstreamNetwork]]) {
    const facts = networkFacts(inspect, role);
    if (
      inspect.Name !== networkNames[role] || inspect.Labels?.["ai.dev-brain.codex-tool-loop.policy"] !==
        CODEX_TOOL_LOOP_POLICY.id ||
      inspect.Labels?.["ai.dev-brain.codex-tool-loop.run-id"] !== record.run_id ||
      inspect.Labels?.["ai.dev-brain.codex-tool-loop.role"] !== role ||
      (inspect.Containers && Object.keys(inspect.Containers).length !== 0) ||
      !/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/u.test(facts.gateway)
    ) throw new CodexToolLoopPreflightError("RECORD_INVALID", `recorded ${role} network is invalid`);
  }
  const attemptFacts = networkFacts(attemptNetwork, "attempt");
  const upstreamFacts = networkFacts(upstreamNetwork, "upstream");
  const nonce = record.transcripts.final_output.slice("BRAIN_TOOL_LOOP_COMPLETE_".length);
  const addresses = {
    attemptGateway: attemptFacts.gateway,
    executor: ipv4At(attemptFacts.subnet, 11),
    gateway: ipv4At(attemptFacts.subnet, 10),
    gatewayUpstream: ipv4At(upstreamFacts.subnet, 11),
    upstream: ipv4At(upstreamFacts.subnet, 10),
  };
  const state = {
    addresses,
    containers: Object.fromEntries(["executor", "gateway", "upstream"].map((role) => [
      role,
      record.topology.pre_start[role].id,
    ])),
    images: record.images,
    networks: {
      attempt: { name: networkNames.attempt },
      upstream: { name: networkNames.upstream },
    },
    nonce,
    paths: {
      target: mountSource(pre.executor, "/workspace", "executor workspace"),
      executorToken: mountSource(pre.executor, "/run/secrets/attempt-token", "executor token"),
      gatewayToken: mountSource(pre.gateway, "/run/secrets/attempt-token", "gateway token"),
      gatewayCredential: mountSource(pre.gateway, "/run/secrets/upstream-credential", "gateway credential"),
      upstreamCredential: mountSource(pre.upstream, "/run/secrets/upstream-credential", "upstream credential"),
      witness: mountSource(pre.upstream, "/run/fixtures/witness", "upstream witness"),
    },
    runId: record.run_id,
  };
  const recordedRunRoot = dirname(state.paths.target);
  const expectedSources = {
    target: join(recordedRunRoot, "target"),
    executorToken: join(recordedRunRoot, "secrets", "executor-token"),
    gatewayToken: join(recordedRunRoot, "secrets", "gateway-token"),
    gatewayCredential: join(recordedRunRoot, "secrets", "gateway-credential"),
    upstreamCredential: join(recordedRunRoot, "secrets", "upstream-credential"),
    witness: join(recordedRunRoot, "secrets", "witness"),
  };
  if (basename(recordedRunRoot) !== record.run_id || Object.entries(expectedSources).some(([name, path]) =>
    normalizeHostPath(state.paths[name]) !== normalizeHostPath(path))) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded mount source layout is invalid");
  }
  for (const role of ["executor", "gateway", "upstream"]) {
    const preFacts = verifyCodexToolLoopContainerInspect(pre[role], role, state, { expectedState: "created" });
    const postFacts = verifyCodexToolLoopContainerInspect(post[role], role, state, { expectedState: "exited" });
    if (
      serializeCanonicalJson(preFacts) !== serializeCanonicalJson(record.topology.pre_start[role]) ||
      serializeCanonicalJson(postFacts) !== serializeCanonicalJson(record.topology.post_exit[role])
    ) throw new CodexToolLoopPreflightError("RECORD_INVALID", `recorded ${role} topology summary is inconsistent`);
    for (const [network, expectedAddress] of Object.entries(role === "gateway"
      ? { [networkNames.attempt]: addresses.gateway, [networkNames.upstream]: addresses.gatewayUpstream }
      : role === "executor"
        ? { [networkNames.attempt]: addresses.executor }
        : { [networkNames.upstream]: addresses.upstream })) {
      if (pre[role].NetworkSettings?.Networks?.[network]?.IPAMConfig?.IPv4Address !== expectedAddress ||
          post[role].NetworkSettings?.Networks?.[network]?.IPAMConfig?.IPv4Address !== expectedAddress) {
        throw new CodexToolLoopPreflightError("RECORD_INVALID", `recorded ${role} network address is inconsistent`);
      }
    }
  }
}

export async function verifyCodexToolLoopPreflightRecord({ directory }) {
  const root = await requireDirectory(directory, "record directory");
  const bytes = await readFile(join(root, RECORD_NAME));
  const sha256 = toolLoopSha256(bytes);
  if ((await readFile(join(root, RECORD_HASH_NAME), "utf8")) !== `${sha256}  ${RECORD_NAME}\n`) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "record checksum sidecar is invalid");
  }
  const record = parseSingleJson(bytes, "record");
  if (serializeCanonicalJson(record) !== bytes.toString("utf8")) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "record is not canonical JSON");
  }
  validateRecordShape(record);
  await Promise.all(record.artifacts.map((descriptor) => verifyArtifactDescriptor(descriptor, root)));
  const descriptors = new Map(record.artifacts.map((descriptor) => [descriptor.label, descriptor]));
  const artifactBytes = new Map(await Promise.all(record.artifacts.map(async (descriptor) => [
    descriptor.label,
    await readFile(resolve(root, descriptor.path)),
  ])));
  const registrationDescriptor = descriptors.get("registration");
  if (!registrationDescriptor || registrationDescriptor.sha256 !== record.registration_sha256) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "registration artifact binding is invalid");
  }
  const registration = verifyRecordedRegistration(artifactBytes.get("registration"), record);
  if (
    descriptors.get("executor-jsonl")?.sha256 !== record.transcripts.executor_jsonl_sha256 ||
    descriptors.get("gateway-log")?.sha256 !== record.transcripts.gateway_log_sha256 ||
    descriptors.get("upstream-log")?.sha256 !== record.transcripts.upstream_log_sha256 ||
    artifactBytes.get("gateway-stderr").length !== 0 || artifactBytes.get("upstream-stderr").length !== 0
  ) throw new CodexToolLoopPreflightError("RECORD_INVALID", "recorded transcript artifact binding is invalid");
  verifyRecordedMachineEvidence(artifactBytes, record);
  verifyRecordedTopologyEvidence(artifactBytes, record);
  verifyRecordedExecutorProbe(artifactBytes.get("executor-probe"), record);
  verifyRecordedServiceEvidence(
    artifactBytes.get("gateway-log"),
    artifactBytes.get("upstream-log"),
    record,
  );
  const evidenceRoot = await realpath(join(root, "raw"));
  const attemptDirectory = await realpath(join(evidenceRoot, "attempt"));
  const [attempt, replay] = await Promise.all([
    verifyAttemptEvidenceBundle({ evidenceDirectory: attemptDirectory, evidenceRoot }),
    verifyPatchReplayRecord({ attemptEvidenceDirectory: attemptDirectory, evidenceRoot }),
  ]);
  if (attempt.manifest_sha256 !== record.pipeline.attempt_manifest_sha256 ||
      attempt.bundle.worktree.patch.sha256 !== record.pipeline.patch_sha256 ||
      replay.replay_manifest_sha256 !== record.pipeline.replay_manifest_sha256 ||
      attempt.evidence_eligible !== false || attempt.attempt_id !== record.pipeline.attempt_id ||
      attempt.bundle.attempt.task_id !== TARGET_TASK_ID ||
      attempt.bundle.attempt.benchmark_id !== TARGET_BENCHMARK_ID ||
      attempt.bundle.worktree.head_commit !== attempt.bundle.worktree.base_commit ||
      attempt.bundle.execution.raw_jsonl.sha256 !== descriptors.get("executor-jsonl").sha256 ||
      !Buffer.from(await readFile(attempt.artifacts.raw_jsonl)).equals(artifactBytes.get("executor-jsonl")) ||
      attempt.bundle.execution.stderr !== artifactBytes.get("executor-stderr").toString("utf8") ||
      registration.fixture_hashes.task.sha256 !== record.configuration.task_packet_sha256 ||
      registration.fixture_hashes.expected_patch.sha256 !== attempt.bundle.worktree.patch.sha256) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "attempt or replay binding is invalid");
  }
  verifyRecordedExecutorEvidence(artifactBytes.get("executor-jsonl"), attempt, record);
  const judgeBytes = await readFile(join(attemptDirectory, "judge", "judge.json"));
  const judgeSha256 = toolLoopSha256(judgeBytes);
  if (judgeSha256 !== record.pipeline.judge_manifest_sha256 ||
      (await readFile(join(attemptDirectory, "judge", "judge.sha256"), "utf8")) !== `${judgeSha256}  judge.json\n`) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "judge manifest binding is invalid");
  }
  const judge = parseSingleJson(judgeBytes, "judge record");
  if (serializeCanonicalJson(judge) !== judgeBytes.toString("utf8") || judge.evidence_eligible !== false ||
      judge.acceptance?.accepted_task !== true || judge.isolation?.executor_read_barrier_enforced !== false) {
    throw new CodexToolLoopPreflightError("RECORD_INVALID", "pipeline judge boundary is invalid");
  }
  await scanPersistedTree(root, ["brain-upstream-secret-v1-"]);
  return {
    valid: true,
    authority: "integration-capability-only",
    evidence_eligible: false,
    acceptance_effect: null,
    run_id: record.run_id,
    record_sha256: sha256,
    attempt_id: record.pipeline.attempt_id,
    judge_semantics: "pipeline-compatibility-only",
  };
}

export async function loadCodexToolLoopPreflightPlan({ brainRoot }) {
  const root = await requireDirectory(brainRoot, "brain root");
  const assets = await loadAssets(root);
  return {
    kind: "codex-tool-loop-integration-preflight-plan",
    authority: "design-time-policy-only",
    evidence_eligible: false,
    acceptance_effect: null,
    package: { ...CODEX_PREFLIGHT_PACKAGE },
    policy: publicCodexToolLoopPolicy(),
    limitations: [...CODEX_TOOL_LOOP_LIMITATIONS],
    registration_sha256: assets.registrationSha256,
    recipes: Object.fromEntries(Object.entries(assets.roles).map(([role, value]) => [role, {
      role,
      tag: value.recipe.tag,
      recipe_sha256: value.recipe.recipe_sha256,
      base_image: value.recipe.base_image,
    }])),
  };
}

export async function runCodexToolLoopPreflight({
  brainRoot,
  packagePath,
  dockerExecutable = null,
  recordsRoot = null,
  workspaceRoot = null,
  environment = process.env,
  dockerCall = defaultDockerCall,
  clock = () => new Date(),
  randomBytes = nodeRandomBytes,
} = {}) {
  if (typeof packagePath !== "string" || !isAbsolute(packagePath)) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "an absolute pinned package path is required");
  }
  const root = await requireDirectory(brainRoot, "brain root");
  const started = clock();
  if (!(started instanceof Date) || Number.isNaN(started.getTime())) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "clock is invalid");
  }
  const entropy = Buffer.from(randomBytes(6));
  const nonce = Buffer.from(randomBytes(32)).toString("hex");
  const witness = Buffer.from(randomBytes(32)).toString("hex");
  const attemptToken = Buffer.from(randomBytes(32)).toString("hex");
  const credential = `brain-upstream-secret-v1-${Buffer.from(randomBytes(32)).toString("hex")}`;
  if (entropy.length !== 6 || ![nonce, witness, attemptToken].every((value) => HASH_PATTERN.test(value)) ||
      !/^brain-upstream-secret-v1-[a-f0-9]{64}$/u.test(credential)) {
    throw new CodexToolLoopPreflightError("INVALID_ARGUMENT", "random source returned invalid bytes");
  }
  const runId = `codex-tool-loop-${started.toISOString().replaceAll("-", "").replaceAll(":", "").replace(/\.\d{3}Z$/u, "Z")}-${entropy.toString("hex")}`;
  const state = {
    runId,
    nonce,
    witness,
    attemptToken,
    executorToken: attemptToken,
    credential,
    brainRoot: root,
    brainCommit: null,
    dockerExecutable: null,
    dockerEnvironment: dockerEnvironment(environment),
    dockerCall,
    assets: null,
    baseCommit: null,
    judgeCommit: null,
    judgeRegistrationPath: null,
    judgeRegistrationSha256: null,
    recordDirectory: null,
    artifacts: [],
    engine: null,
    images: { executor: null, gateway: null, upstream: null },
    containers: { executor: null, gateway: null, upstream: null },
    networks: {
      attempt: { id: null, name: `brain-tool-loop-attempt-${entropy.toString("hex")}` },
      upstream: { id: null, name: `brain-tool-loop-upstream-${entropy.toString("hex")}` },
    },
    addresses: { attemptGateway: null, executor: null, gateway: null, gatewayUpstream: null, upstream: null },
    started: { executor: false, gateway: false, upstream: false },
    topology: { pre_start: {}, post_exit: {} },
    workspaceBaseline: null,
    cleanup: null,
    paths: { directory: null },
  };
  const effectiveRecordsRoot = recordsRoot ?? join(root, ".derived", "codex-tool-loop-preflight", "records");
  const effectiveWorkspaceRoot = workspaceRoot ?? join(tmpdir(), "ai-dev-brain-codex-tool-loop-preflight");
  let primaryError = null;
  try {
    state.assets = await loadAssets(root);
    await verifyCodexPackageFile({ packagePath: resolve(packagePath) });
    await createRunDirectories(state, effectiveRecordsRoot, effectiveWorkspaceRoot);
    await writeRawArtifact(state, "registration", "registration.json", state.assets.support.registration.bytes);
    await scanPersistedTree(state.recordDirectory, [credential, attemptToken]);
    state.dockerExecutable = await resolveDockerExecutable({ executable: dockerExecutable, environment });
    await assertNoRunResources(state);
    const [version, info, executableSha256, brainCommitResult] = await Promise.all([
      callDocker(state, "engine version", ["version", "--format", "{{json .}}"]),
      callDocker(state, "engine info", ["info", "--format", "{{json .}}"]),
      hashFileSha256(state.dockerExecutable),
      runGitCommand({ repository: root, arguments: ["rev-parse", "--verify", "HEAD"] }),
    ]);
    const versionJson = parseSingleJson(version.stdout, "engine version");
    const infoJson = parseSingleJson(info.stdout, "engine info");
    if (infoJson.OSType !== "linux" || infoJson.Architecture !== "x86_64") {
      throw new CodexToolLoopPreflightError("ENGINE_UNAVAILABLE", "Linux amd64 Docker is required");
    }
    state.brainCommit = brainCommitResult.stdout.toString("utf8").trim();
    state.engine = {
      architecture: infoJson.Architecture,
      executable_sha256: executableSha256,
      kernel_version: infoJson.KernelVersion,
      operating_system: infoJson.OperatingSystem,
      security_options: infoJson.SecurityOptions ?? [],
      server_version: versionJson.Server?.Version ?? null,
    };
    await writeRawArtifact(state, "engine-version", "engine-version.json", version.stdout);
    await writeRawArtifact(state, "engine-info", "engine-info.json", info.stdout);
    await createSyntheticRepositories(state);
    await buildImages(state, resolve(packagePath));
    await createTopology(state);
    const execution = await executeToolLoop(state, clock);
    const pipeline = await buildAttemptPipeline(state, execution, started.toISOString());
    await scanPersistedTree(state.recordDirectory, [credential, attemptToken]);
    await cleanupRun(state);
    const record = createRecord(state, execution, pipeline, started.toISOString());
    const written = await writeRecord(state, record);
    const verification = await verifyCodexToolLoopPreflightRecord({ directory: state.recordDirectory });
    return {
      directory: state.recordDirectory,
      record,
      record_bytes: written.bytes,
      record_sha256: written.sha256,
      verification,
    };
  } catch (error) {
    primaryError = error;
    if (state.dockerExecutable && !state.cleanup?.complete) {
      try {
        await cleanupRun(state);
      } catch (cleanupError) {
        primaryError.cleanup_error = cleanupError.message;
      }
    } else if (state.paths.directory) {
      await rm(state.paths.directory, { recursive: true, force: true }).catch(() => {});
    }
    if (state.recordDirectory) await rm(state.recordDirectory, { recursive: true, force: true }).catch(() => {});
    throw primaryError;
  }
}
