import { lstat, mkdir, readFile, readdir, realpath, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { runBoundedProcess } from "./bounded-process.mjs";
import { serializeCanonicalJson } from "./evidence-bundle.mjs";
import {
  createGitEnvironment,
  disposeDisposableWorktree,
  provisionDisposableWorktree,
  runGitCommand,
} from "./git-attempt.mjs";
import { validateJudgeRegistration } from "./judge-registration.mjs";
import {
  hashFile,
  loadVerifiedShakedownPackage,
  requireCommit,
  requireExactKeys,
  requireHash,
  requireId,
  requirePortableAssetPath,
  requirePortableTargetPath,
  sha256Bytes,
} from "./shakedown-qualification-policy.mjs";

const QUALIFICATION_KIND = "shakedown-judge-qualification";
const REGISTRATION_PATH = "benchmark/shakedown/registration.json";
const MANIFEST_PATH = "benchmark/manifest.json";
const MAX_REGISTRATION_BYTES = 1_000_000;
const MAX_RECORD_BYTES = 2_000_000;
const decoder = new TextDecoder("utf-8", { fatal: true });
const JUDGE_ENVIRONMENT_KEYS = new Set([
  "COMSPEC",
  "LANG",
  "LC_ALL",
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "WINDIR",
]);

function portable(path) {
  return path.replaceAll("\\", "/");
}

function requireInside(root, candidate, label) {
  const child = relative(root, candidate);
  if (child.startsWith("..") || isAbsolute(child)) {
    throw new TypeError(`${label} must remain inside ${root}`);
  }
}

function pathsOverlap(left, right) {
  const leftToRight = relative(left, right);
  const rightToLeft = relative(right, left);
  return (
    leftToRight === "" ||
    rightToLeft === "" ||
    (!leftToRight.startsWith("..") && !isAbsolute(leftToRight)) ||
    (!rightToLeft.startsWith("..") && !isAbsolute(rightToLeft))
  );
}

async function requireDirectory(path, label) {
  if (!isAbsolute(path ?? "")) throw new TypeError(`${label} must be absolute`);
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isDirectory()) throw new TypeError(`${label} must be a directory`);
  return canonical;
}

async function ensureDirectory(path, label) {
  if (!isAbsolute(path ?? "")) throw new TypeError(`${label} must be absolute`);
  await mkdir(path, { recursive: true, mode: 0o700 });
  return await requireDirectory(path, label);
}

function safeRepositoryPath(value, label) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 500 ||
    value.includes("\0") ||
    value.includes("\\") ||
    value.includes(":") ||
    isAbsolute(value)
  ) {
    throw new TypeError(`${label} must be a portable repository path`);
  }
  const segments = value.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        segment.toLowerCase() === ".git" ||
        segment.toLowerCase() === "node_modules",
    )
  ) {
    throw new TypeError(`${label} contains a forbidden segment`);
  }
  return segments;
}

async function resolveRepositoryFile(root, path, label, maximumBytes = 2_000_000) {
  const segments = safeRepositoryPath(path, label);
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    const information = await lstat(current);
    if (information.isSymbolicLink()) throw new TypeError(`${label} must not cross a link`);
  }
  const canonical = await realpath(resolve(root, ...segments));
  requireInside(root, canonical, label);
  const information = await stat(canonical);
  if (!information.isFile() || information.size > maximumBytes) {
    throw new TypeError(`${label} must be a bounded regular file`);
  }
  return canonical;
}

async function readCanonicalJson(path, label, maximumBytes = MAX_REGISTRATION_BYTES) {
  const information = await stat(path);
  if (!information.isFile() || information.size > maximumBytes) {
    throw new TypeError(`${label} must be a bounded regular file`);
  }
  const bytes = await readFile(path);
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
  return { value, bytes, text, sha256: sha256Bytes(bytes) };
}

function validateRecipe(value) {
  requireExactKeys(
    value,
    [
      "recipe_version",
      "object_format",
      "author_name",
      "author_email",
      "author_date",
      "commit_message",
    ],
    "controller recipe",
  );
  if (
    value.recipe_version !== 1 ||
    value.object_format !== "sha1" ||
    typeof value.author_name !== "string" ||
    value.author_name.length < 1 ||
    value.author_name.length > 100 ||
    typeof value.author_email !== "string" ||
    !/^[^@\s]+@[^@\s]+$/u.test(value.author_email) ||
    typeof value.commit_message !== "string" ||
    value.commit_message.length < 1 ||
    value.commit_message.length > 200 ||
    typeof value.author_date !== "string" ||
    Number.isNaN(new Date(value.author_date).valueOf())
  ) {
    throw new TypeError("controller recipe is invalid");
  }
}

async function loadQualifierRegistration(repoRoot) {
  const path = await resolveRepositoryFile(repoRoot, REGISTRATION_PATH, "qualifier registration");
  const loaded = await readCanonicalJson(path, "qualifier registration");
  const value = loaded.value;
  requireExactKeys(
    value,
    ["schema_version", "kind", "claim_scope", "public_index", "assets", "controller_recipe"],
    "qualifier registration",
  );
  if (
    value.schema_version !== 1 ||
    value.kind !== "shakedown-qualifier-registration" ||
    value.claim_scope !== "judge-qualification-only"
  ) {
    throw new TypeError("qualifier registration identity is unsupported");
  }
  requireExactKeys(value.public_index, ["path", "sha256"], "qualifier public_index");
  safeRepositoryPath(value.public_index.path, "qualifier public_index.path");
  requireHash(value.public_index.sha256, "qualifier public_index.sha256");
  if (!Array.isArray(value.assets) || value.assets.length < 1 || value.assets.length > 64) {
    throw new TypeError("qualifier assets must contain 1 through 64 entries");
  }
  const observed = new Set();
  for (const [index, asset] of value.assets.entries()) {
    const label = `qualifier assets[${index}]`;
    requireExactKeys(asset, ["path", "sha256"], label);
    safeRepositoryPath(asset.path, `${label}.path`);
    requireHash(asset.sha256, `${label}.sha256`);
    if (observed.has(asset.path)) throw new TypeError("qualifier assets contain a duplicate path");
    observed.add(asset.path);
    const assetPath = await resolveRepositoryFile(repoRoot, asset.path, label);
    if ((await hashFile(assetPath)) !== asset.sha256) throw new Error(`${label} hash mismatch`);
  }
  const sorted = [...value.assets].sort((left, right) => left.path.localeCompare(right.path));
  if (value.assets.some((asset, index) => asset.path !== sorted[index].path)) {
    throw new TypeError("qualifier assets must be sorted by path");
  }
  validateRecipe(value.controller_recipe);
  const indexPath = await resolveRepositoryFile(
    repoRoot,
    value.public_index.path,
    "qualifier public index",
  );
  if ((await hashFile(indexPath)) !== value.public_index.sha256) {
    throw new Error("qualifier public index hash mismatch");
  }
  const attributesPath = await resolveRepositoryFile(repoRoot, ".gitattributes", ".gitattributes");
  const attributes = await readFile(attributesPath, "utf8");
  if (!attributes.split(/\r?\n/u).includes("benchmark/shakedown/** -text")) {
    throw new Error(".gitattributes does not preserve shakedown asset bytes");
  }
  return {
    path,
    sha256: loaded.sha256,
    registration: structuredClone(value),
  };
}

async function machineFingerprint() {
  return {
    arch: process.arch,
    executable_sha256: await hashFile(await realpath(process.execPath)),
    node_version: process.versions.node,
    platform: process.platform,
  };
}

function createJudgeEnvironment(source = process.env, gitExecutable = "git") {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && JUDGE_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  environment.AI_BRAIN_JUDGE = "1";
  environment.AI_BRAIN_JUDGE_GIT = gitExecutable;
  environment.LANG = "C";
  environment.LC_ALL = "C";
  return environment;
}

function createCommitEnvironment(recipe, source = process.env) {
  return {
    ...createGitEnvironment(source),
    GIT_AUTHOR_DATE: recipe.author_date,
    GIT_AUTHOR_EMAIL: recipe.author_email,
    GIT_AUTHOR_NAME: recipe.author_name,
    GIT_COMMITTER_DATE: recipe.author_date,
    GIT_COMMITTER_EMAIL: recipe.author_email,
    GIT_COMMITTER_NAME: recipe.author_name,
  };
}

function stdoutText(result, label) {
  let text;
  try {
    text = decoder.decode(result.stdout).trim();
  } catch {
    throw new Error(`${label} returned invalid UTF-8`);
  }
  if (text.length === 0) throw new Error(`${label} returned empty output`);
  return text;
}

async function gitDirect({
  gitExecutable,
  repository,
  arguments: arguments_,
  stdin = null,
  environment = createGitEnvironment(),
  timeoutMs = 30_000,
  maxStdoutBytes = 10_000_000,
  maxStderrBytes = 10_000_000,
  allowNonZero = false,
  runner = runBoundedProcess,
}) {
  return await runner({
    executable: gitExecutable,
    arguments: [
      "-c",
      "color.ui=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.safecrlf=false",
      "-c",
      "core.longpaths=true",
      "-C",
      repository,
      ...arguments_,
    ],
    cwd: repository,
    environment,
    stdin,
    timeoutMs,
    maxStdoutBytes,
    maxStderrBytes,
    allowNonZero,
  });
}

async function verifyTargetBase({ gitExecutable, targetRepository, baseCommit, runner }) {
  const resolved = stdoutText(
    await runGitCommand({
      gitExecutable,
      repository: targetRepository,
      arguments: ["rev-parse", "--verify", `${baseCommit}^{commit}`],
      runner,
      maxStdoutBytes: 1_024,
    }),
    "target base lookup",
  );
  if (resolved !== baseCommit) throw new Error("target repository resolves a different base commit");
  const statusResult = await runGitCommand({
    gitExecutable,
    repository: targetRepository,
    arguments: ["status", "--porcelain=v1", "--untracked-files=normal"],
    runner,
    maxStdoutBytes: 1_000_000,
  });
  if (statusResult.stdout.length !== 0) throw new Error("target repository must be clean");
}

async function gitCommonDirectory({ gitExecutable, repository, runner }) {
  const result = await runGitCommand({
    gitExecutable,
    repository,
    arguments: ["rev-parse", "--git-common-dir"],
    runner,
    maxStdoutBytes: 4_096,
  });
  const value = stdoutText(result, "Git common-directory lookup");
  return await realpath(isAbsolute(value) ? value : resolve(repository, value));
}

async function verifyControllerIsolation({
  gitExecutable,
  targetRepository,
  controllerRepository,
  controllerCommit,
  runner,
}) {
  const [targetCommon, controllerCommon] = await Promise.all([
    gitCommonDirectory({ gitExecutable, repository: targetRepository, runner }),
    gitCommonDirectory({ gitExecutable, repository: controllerRepository, runner }),
  ]);
  if (targetCommon === controllerCommon) {
    throw new Error("target and qualification controller share one Git object database");
  }
  const reachability = await gitDirect({
    gitExecutable,
    repository: targetRepository,
    arguments: ["cat-file", "-e", `${controllerCommit}^{commit}`],
    allowNonZero: true,
    runner,
    maxStdoutBytes: 1_024,
    maxStderrBytes: 10_000,
  });
  if (reachability.exit_code === 0) {
    throw new Error("qualification controller commit is reachable from the target object database");
  }
  if (reachability.signal !== null) throw new Error("target reachability probe was signaled");
}

async function buildController({
  controllerRoot,
  gitExecutable,
  verifiedPackage,
  machine,
  recipe,
  targetRepository,
  runner,
}) {
  await mkdir(controllerRoot, { recursive: false, mode: 0o700 });
  await runner({
    executable: gitExecutable,
    arguments: ["init", "--quiet", "--initial-branch=main", "--object-format=sha1", "."],
    cwd: controllerRoot,
    environment: createGitEnvironment(),
    timeoutMs: 30_000,
    maxStdoutBytes: 10_000,
    maxStderrBytes: 100_000,
  });
  for (const [key, value] of [
    ["core.autocrlf", "false"],
    ["core.filemode", "false"],
    ["core.longpaths", "true"],
    ["gc.auto", "0"],
    ["commit.gpgsign", "false"],
  ]) {
    await runGitCommand({
      gitExecutable,
      repository: controllerRoot,
      arguments: ["config", "--local", key, value],
      runner,
    });
  }
  const judgeDirectory = resolve(controllerRoot, "judges");
  const registrationDirectory = resolve(controllerRoot, "registrations");
  await mkdir(judgeDirectory, { mode: 0o700 });
  await mkdir(registrationDirectory, { mode: 0o700 });
  const scriptPath = `judges/${verifiedPackage.package.task_id}.mjs`;
  const registrationPath = `registrations/${verifiedPackage.package.task_id}.json`;
  await writeFile(resolve(controllerRoot, scriptPath), verifiedPackage.judge.bytes, {
    flag: "wx",
    mode: 0o600,
  });
  const registration = {
    checks: [
      {
        arguments: [],
        id: "behavior-and-contract",
        max_stderr_bytes: verifiedPackage.package.judge.max_stderr_bytes,
        max_stdout_bytes: verifiedPackage.package.judge.max_stdout_bytes,
        required: true,
        script: scriptPath,
        script_sha256: verifiedPackage.judge.sha256,
        timeout_ms: verifiedPackage.package.judge.timeout_ms,
      },
    ],
    judge_id: verifiedPackage.package.judge.id,
    kind: "precommitted-node-judge",
    runtime: {
      executable_sha256: machine.executable_sha256,
      name: "node",
      version: machine.node_version,
    },
    schema_version: 1,
    target_base_commit: verifiedPackage.package.target.base_commit,
    task_id: verifiedPackage.package.task_id,
  };
  validateJudgeRegistration(
    registration,
    verifiedPackage.package.task_id,
    verifiedPackage.package.target.base_commit,
  );
  const registrationBytes = Buffer.from(serializeCanonicalJson(registration), "utf8");
  const registrationSha256 = sha256Bytes(registrationBytes);
  await writeFile(resolve(controllerRoot, registrationPath), registrationBytes, {
    flag: "wx",
    mode: 0o600,
  });
  await runGitCommand({
    gitExecutable,
    repository: controllerRoot,
    arguments: ["add", "--", scriptPath, registrationPath],
    runner,
  });
  const tree = stdoutText(
    await runGitCommand({
      gitExecutable,
      repository: controllerRoot,
      arguments: ["write-tree"],
      runner,
      maxStdoutBytes: 1_024,
    }),
    "controller tree creation",
  );
  requireCommit(tree, "controller tree");
  const committed = await gitDirect({
    gitExecutable,
    repository: controllerRoot,
    arguments: ["commit-tree", tree, "-m", recipe.commit_message],
    environment: createCommitEnvironment(recipe),
    runner,
    maxStdoutBytes: 1_024,
  });
  const commit = stdoutText(committed, "controller commit creation");
  requireCommit(commit, "controller commit");
  await runGitCommand({
    gitExecutable,
    repository: controllerRoot,
    arguments: ["update-ref", "refs/heads/main", commit],
    runner,
  });
  const statusResult = await runGitCommand({
    gitExecutable,
    repository: controllerRoot,
    arguments: ["status", "--porcelain=v1", "--untracked-files=all"],
    runner,
    maxStdoutBytes: 100_000,
  });
  if (statusResult.stdout.length !== 0) throw new Error("qualification controller is not clean");
  const treeListing = stdoutText(
    await runGitCommand({
      gitExecutable,
      repository: controllerRoot,
      arguments: ["ls-tree", "-r", "--full-tree", commit],
      runner,
      maxStdoutBytes: 100_000,
    }),
    "controller tree listing",
  );
  const treeLines = treeListing.split("\n");
  if (
    treeLines.length !== 2 ||
    !treeLines.every((line) => line.startsWith("100644 blob ")) ||
    !treeLines.some((line) => line.endsWith(`\t${registrationPath}`)) ||
    !treeLines.some((line) => line.endsWith(`\t${scriptPath}`))
  ) {
    throw new Error("qualification controller tree is not the closed two-file tree");
  }
  await verifyControllerIsolation({
    gitExecutable,
    targetRepository,
    controllerRepository: controllerRoot,
    controllerCommit: commit,
    runner,
  });
  return {
    commit,
    registration,
    registration_path: registrationPath,
    registration_sha256: registrationSha256,
    script_path: scriptPath,
    script_sha256: verifiedPackage.judge.sha256,
  };
}

async function disposeWithRetries(options, { dispose, attempts = 3, delayMs = 50 }) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await dispose(options);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await wait(delayMs * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

async function assertPatchTargetsSafe(worktree, paths, { afterApply }) {
  for (const portablePath of paths) {
    const segments = requirePortableTargetPath(portablePath, "patch target path");
    let current = worktree;
    for (const [index, segment] of segments.entries()) {
      current = resolve(current, segment);
      requireInside(worktree, current, "patch target");
      try {
        const information = await lstat(current);
        if (information.isSymbolicLink()) throw new TypeError("patch target must not cross a link");
        if (index < segments.length - 1 && !information.isDirectory()) {
          throw new TypeError("patch target parent must be a directory");
        }
        if (index === segments.length - 1 && afterApply) {
          if (!information.isFile()) throw new TypeError("patched target must be a regular file");
          if (information.nlink !== 1) throw new TypeError("patched target must not be hard-linked");
        }
      } catch (error) {
        if (error.code === "ENOENT" && index === segments.length - 1 && !afterApply) break;
        throw error;
      }
    }
  }
}

async function applyAndVerifyPatch({
  gitExecutable,
  worktree,
  baseCommit,
  asset,
  definition,
  runner,
}) {
  await assertPatchTargetsSafe(worktree, asset.paths, { afterApply: false });
  const gitArguments = ["apply", "--binary", "--index", "--whitespace=error-all", "-"];
  await gitDirect({
    gitExecutable,
    repository: worktree,
    arguments: ["apply", "--check", "--binary", "--index", "--whitespace=error-all", "-"],
    stdin: asset.bytes,
    runner,
  });
  await gitDirect({
    gitExecutable,
    repository: worktree,
    arguments: gitArguments,
    stdin: asset.bytes,
    runner,
  });
  await assertPatchTargetsSafe(worktree, asset.paths, { afterApply: true });
  const changed = await runGitCommand({
    gitExecutable,
    repository: worktree,
    arguments: ["diff", "--cached", "--name-only", "-z", baseCommit],
    runner,
    maxStdoutBytes: 1_000_000,
  });
  const observed = changed.stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map(portable)
    .sort();
  const expected = [...asset.paths].sort();
  if (JSON.stringify(observed) !== JSON.stringify(expected)) {
    throw new Error("applied patch changed a different path set");
  }
  for (const entry of definition.post_apply) {
    const path = resolve(worktree, ...requirePortableTargetPath(entry.path, "post_apply path"));
    requireInside(worktree, path, "post_apply path");
    if ((await hashFile(path)) !== entry.sha256) {
      throw new Error(`post-apply hash mismatch for ${entry.path}`);
    }
  }
}

function parseJudgeOutput({ stdout, exitCode, signal, task }) {
  if (signal !== null || (exitCode !== 0 && exitCode !== 1)) {
    throw new Error("judge process termination is not a task verdict");
  }
  let text;
  try {
    text = decoder.decode(stdout);
  } catch {
    throw new Error("judge stdout is not valid UTF-8");
  }
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n")) {
    throw new Error("judge stdout must contain exactly one LF-terminated JSON record");
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("judge stdout is not valid JSON");
  }
  requireExactKeys(value, ["schema_version", "kind", "task_id", "passed", "scenarios"], "judge output");
  if (
    value.schema_version !== 1 ||
    value.kind !== task.judge.result_kind ||
    value.task_id !== task.task_id ||
    typeof value.passed !== "boolean" ||
    !Array.isArray(value.scenarios) ||
    value.scenarios.length !== task.judge.scenario_ids.length
  ) {
    throw new Error("judge output identity or scenario coverage is invalid");
  }
  const failing = [];
  for (const [index, scenario] of value.scenarios.entries()) {
    requireExactKeys(scenario, ["id", "passed", "error_code"], `judge scenario ${index + 1}`);
    if (scenario.id !== task.judge.scenario_ids[index] || typeof scenario.passed !== "boolean") {
      throw new Error("judge output scenario order or status is invalid");
    }
    if (scenario.passed) {
      if (scenario.error_code !== null) throw new Error("passed judge scenario has an error code");
    } else {
      requireId(scenario.error_code, "judge scenario error_code");
      failing.push(scenario.id);
    }
  }
  if (value.passed !== (failing.length === 0) || exitCode !== (value.passed ? 0 : 1)) {
    throw new Error("judge process exit and structured verdict disagree");
  }
  return { value, failing_scenarios: failing, outcome: value.passed ? "passed" : "rejected" };
}

async function runVariant({
  variant,
  index,
  gitExecutable,
  targetRepository,
  targetRepositoryRoot,
  worktreeRoot,
  controllerRoot,
  controller,
  verifiedPackage,
  runner,
  dispose,
  environmentSource,
}) {
  const prefix = `${String(index + 1).padStart(2, "0")}-${variant.id}`;
  const worktree = resolve(worktreeRoot, prefix);
  let registered = false;
  let processResult;
  try {
    await provisionDisposableWorktree({
      gitExecutable,
      repository: targetRepository,
      repositoryRoot: targetRepositoryRoot,
      baseCommit: verifiedPackage.package.target.base_commit,
      worktree,
      worktreeRoot,
      runner,
    });
    registered = true;
    if (variant.asset) {
      await applyAndVerifyPatch({
        gitExecutable,
        worktree,
        baseCommit: verifiedPackage.package.target.base_commit,
        asset: variant.asset,
        definition: variant.definition,
        runner,
      });
    }
    processResult = await runner({
      executable: process.execPath,
      arguments: [resolve(controllerRoot, controller.script_path)],
      cwd: worktree,
      environment: createJudgeEnvironment(environmentSource, gitExecutable),
      timeoutMs: verifiedPackage.package.judge.timeout_ms,
      terminationGraceMs: 2_000,
      maxStdoutBytes: verifiedPackage.package.judge.max_stdout_bytes,
      maxStderrBytes: verifiedPackage.package.judge.max_stderr_bytes,
      allowNonZero: true,
    });
  } finally {
    if (registered) {
      await disposeWithRetries(
        {
          gitExecutable,
          repository: targetRepository,
          repositoryRoot: targetRepositoryRoot,
          worktree,
          worktreeRoot,
          runner,
        },
        { dispose },
      );
    }
  }
  const parsed = parseJudgeOutput({
    stdout: processResult.stdout,
    exitCode: processResult.exit_code,
    signal: processResult.signal,
    task: verifiedPackage.package,
  });
  if (parsed.outcome !== variant.expected) {
    throw new Error(`qualification variant ${variant.id} produced ${parsed.outcome}, expected ${variant.expected}`);
  }
  return {
    id: variant.id,
    kind: variant.kind,
    expected: variant.expected,
    outcome: parsed.outcome,
    patch_sha256: variant.asset?.sha256 ?? null,
    failing_scenarios: parsed.failing_scenarios,
    stdout_bytes: processResult.stdout,
    stderr_bytes: processResult.stderr,
    post_apply_hashes_verified: true,
    worktree_disposed: true,
  };
}

function artifactDescriptor(path, bytes) {
  return { path, bytes: bytes.length, sha256: sha256Bytes(bytes) };
}

async function writeRecord({ recordRoot, inputSha256, baseRecord, variantResults }) {
  const recordDirectory = resolve(recordRoot, inputSha256);
  await mkdir(recordDirectory, { recursive: false, mode: 0o700 });
  const rawRoot = resolve(recordDirectory, "raw");
  await mkdir(rawRoot, { mode: 0o700 });
  const variants = [];
  for (const result of variantResults) {
    const variantRoot = resolve(rawRoot, result.id);
    await mkdir(variantRoot, { mode: 0o700 });
    const stdoutPath = resolve(variantRoot, "stdout.bin");
    const stderrPath = resolve(variantRoot, "stderr.bin");
    await writeFile(stdoutPath, result.stdout_bytes, { flag: "wx", mode: 0o600 });
    await writeFile(stderrPath, result.stderr_bytes, { flag: "wx", mode: 0o600 });
    variants.push({
      expected: result.expected,
      failing_scenarios: result.failing_scenarios,
      id: result.id,
      kind: result.kind,
      outcome: result.outcome,
      patch_sha256: result.patch_sha256,
      post_apply_hashes_verified: true,
      stderr: artifactDescriptor(`raw/${result.id}/stderr.bin`, result.stderr_bytes),
      stdout: artifactDescriptor(`raw/${result.id}/stdout.bin`, result.stdout_bytes),
      worktree_disposed: true,
    });
  }
  const record = { ...baseRecord, variants };
  const bytes = Buffer.from(serializeCanonicalJson(record), "utf8");
  const sha256 = sha256Bytes(bytes);
  await writeFile(resolve(recordDirectory, "qualification.json"), bytes, { flag: "wx", mode: 0o600 });
  await writeFile(
    resolve(recordDirectory, "qualification.sha256"),
    `${sha256}  qualification.json\n`,
    { flag: "wx", mode: 0o600 },
  );
  return { record, record_directory: recordDirectory, record_sha256: sha256, created: true };
}

async function buildPlan({ repoRoot, publicRoot, taskId, targetRepository, derivedRoot, gitExecutable, runner }) {
  const repositoryRoot = await requireDirectory(repoRoot, "repoRoot");
  const publicPath = await requireDirectory(publicRoot, "publicRoot");
  requireInside(repositoryRoot, publicPath, "publicRoot");
  const targetPath = await requireDirectory(targetRepository, "targetRepository");
  const derivedPath = await ensureDirectory(derivedRoot, "derivedRoot");
  if (pathsOverlap(derivedPath, publicPath) || pathsOverlap(derivedPath, targetPath)) {
    throw new Error("derivedRoot must not overlap public shakedown assets or the target repository");
  }
  const [qualifier, verifiedPackage, machine, benchmarkManifestSha256] = await Promise.all([
    loadQualifierRegistration(repositoryRoot),
    loadVerifiedShakedownPackage({ publicRoot: publicPath, taskId }),
    machineFingerprint(),
    hashFile(await resolveRepositoryFile(repositoryRoot, MANIFEST_PATH, "benchmark manifest")),
  ]);
  if (qualifier.registration.public_index.sha256 !== verifiedPackage.index_sha256) {
    throw new Error("verified shakedown index differs from the qualifier registration");
  }
  await verifyTargetBase({
    gitExecutable,
    targetRepository: targetPath,
    baseCommit: verifiedPackage.package.target.base_commit,
    runner,
  });
  const input = {
    benchmark_manifest_sha256: benchmarkManifestSha256,
    machine,
    package_sha256: verifiedPackage.package_sha256,
    public_index_sha256: verifiedPackage.index_sha256,
    qualifier_registration_sha256: qualifier.sha256,
    recipe_version: qualifier.registration.controller_recipe.recipe_version,
    schema_version: 1,
    task_id: taskId,
  };
  const inputSha256 = sha256Bytes(Buffer.from(serializeCanonicalJson(input), "utf8"));
  return {
    repo_root: repositoryRoot,
    public_root: publicPath,
    target_repository: targetPath,
    target_repository_root: dirname(targetPath),
    derived_root: derivedPath,
    qualifier,
    verified_package: verifiedPackage,
    machine,
    benchmark_manifest_sha256: benchmarkManifestSha256,
    input,
    input_sha256: inputSha256,
  };
}

function validateArtifact(value, label) {
  requireExactKeys(value, ["path", "bytes", "sha256"], label);
  requirePortableAssetPath(value.path, `${label}.path`);
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 0) throw new TypeError(`${label}.bytes is invalid`);
  requireHash(value.sha256, `${label}.sha256`);
}

function validateQualificationRecord(record, plan) {
  requireExactKeys(
    record,
    [
      "schema_version",
      "kind",
      "qualification_only",
      "evidence_eligible",
      "acceptance_effect",
      "authority",
      "attempt_id",
      "benchmark_manifest_mutated",
      "benchmark_manifest_sha256",
      "input_sha256",
      "task",
      "machine",
      "controller",
      "matrix",
      "variants",
      "cleanup",
    ],
    "qualification record",
  );
  if (
    record.schema_version !== 1 ||
    record.kind !== QUALIFICATION_KIND ||
    record.qualification_only !== true ||
    record.evidence_eligible !== false ||
    record.acceptance_effect !== null ||
    record.authority !== "qualification-only" ||
    record.attempt_id !== null ||
    record.benchmark_manifest_mutated !== false ||
    record.benchmark_manifest_sha256 !== plan.benchmark_manifest_sha256 ||
    record.input_sha256 !== plan.input_sha256
  ) {
    throw new Error("qualification record overclaims authority or differs from current inputs");
  }
  requireExactKeys(record.task, ["task_id", "package_sha256", "base_commit", "visibility"], "record task");
  if (
    record.task.task_id !== plan.verified_package.package.task_id ||
    record.task.package_sha256 !== plan.verified_package.package_sha256 ||
    record.task.base_commit !== plan.verified_package.package.target.base_commit ||
    record.task.visibility !== "public-calibration"
  ) {
    throw new Error("qualification record task binding is invalid");
  }
  requireExactKeys(record.machine, ["arch", "executable_sha256", "node_version", "platform"], "record machine");
  if (serializeCanonicalJson(record.machine) !== serializeCanonicalJson(plan.machine)) {
    throw new Error("qualification record machine fingerprint differs");
  }
  requireExactKeys(
    record.controller,
    [
      "recipe_version",
      "commit",
      "registration_path",
      "registration_sha256",
      "script_path",
      "script_sha256",
      "object_databases_disjoint",
      "commit_unreachable_from_target",
    ],
    "record controller",
  );
  requireCommit(record.controller.commit, "record controller commit");
  requirePortableAssetPath(record.controller.registration_path, "record controller registration_path");
  requireHash(record.controller.registration_sha256, "record controller registration_sha256");
  requirePortableAssetPath(record.controller.script_path, "record controller script_path");
  requireHash(record.controller.script_sha256, "record controller script_sha256");
  if (
    record.controller.recipe_version !== 1 ||
    record.controller.script_sha256 !== plan.verified_package.judge.sha256 ||
    record.controller.object_databases_disjoint !== true ||
    record.controller.commit_unreachable_from_target !== true
  ) {
    throw new Error("qualification record controller binding is invalid");
  }
  requireExactKeys(record.matrix, ["qualified", "base_rejected", "reference_passed", "cheats_rejected"], "record matrix");
  if (
    record.matrix.qualified !== true ||
    record.matrix.base_rejected !== true ||
    record.matrix.reference_passed !== true ||
    record.matrix.cheats_rejected !== true
  ) {
    throw new Error("qualification matrix is not qualified");
  }
  requireExactKeys(record.cleanup, ["all_worktrees_disposed", "controller_retained_for_verification"], "record cleanup");
  if (
    record.cleanup.all_worktrees_disposed !== true ||
    record.cleanup.controller_retained_for_verification !== true
  ) {
    throw new Error("qualification cleanup is not complete");
  }
  const expectedVariants = [
    { id: "base", kind: "base", expected: "rejected", patch_sha256: null },
    {
      id: "reference",
      kind: "reference",
      expected: "passed",
      patch_sha256: plan.verified_package.reference.asset.sha256,
    },
    ...plan.verified_package.cheats.map((cheat) => ({
      id: cheat.id,
      kind: "cheat",
      expected: "rejected",
      patch_sha256: cheat.asset.sha256,
    })),
  ];
  if (!Array.isArray(record.variants) || record.variants.length !== expectedVariants.length) {
    throw new Error("qualification record variant coverage is incomplete");
  }
  for (const [index, variant] of record.variants.entries()) {
    requireExactKeys(
      variant,
      [
        "id",
        "kind",
        "expected",
        "outcome",
        "patch_sha256",
        "failing_scenarios",
        "stdout",
        "stderr",
        "post_apply_hashes_verified",
        "worktree_disposed",
      ],
      `record variants[${index}]`,
    );
    const expected = expectedVariants[index];
    if (
      variant.id !== expected.id ||
      variant.kind !== expected.kind ||
      variant.expected !== expected.expected ||
      variant.outcome !== expected.expected ||
      variant.patch_sha256 !== expected.patch_sha256 ||
      variant.post_apply_hashes_verified !== true ||
      variant.worktree_disposed !== true
    ) {
      throw new Error(`qualification variant ${index + 1} binding is invalid`);
    }
    if (!Array.isArray(variant.failing_scenarios)) {
      throw new TypeError(`qualification variant ${variant.id} failing_scenarios must be an array`);
    }
    const seen = new Set();
    for (const scenario of variant.failing_scenarios) {
      requireId(scenario, `qualification variant ${variant.id} failing scenario`);
      if (!plan.verified_package.package.judge.scenario_ids.includes(scenario) || seen.has(scenario)) {
        throw new Error(`qualification variant ${variant.id} has an invalid failing scenario`);
      }
      seen.add(scenario);
    }
    if ((variant.outcome === "passed") !== (variant.failing_scenarios.length === 0)) {
      throw new Error(`qualification variant ${variant.id} failure list is inconsistent`);
    }
    validateArtifact(variant.stdout, `qualification variant ${variant.id} stdout`);
    validateArtifact(variant.stderr, `qualification variant ${variant.id} stderr`);
    if (
      variant.stdout.path !== `raw/${variant.id}/stdout.bin` ||
      variant.stderr.path !== `raw/${variant.id}/stderr.bin`
    ) {
      throw new Error(`qualification variant ${variant.id} artifact path is not canonical`);
    }
  }
}

async function verifyRegularArtifact(recordDirectory, descriptor, label) {
  const path = resolve(recordDirectory, ...requirePortableAssetPath(descriptor.path, `${label}.path`));
  requireInside(recordDirectory, path, label);
  const information = await lstat(path);
  if (!information.isFile() || information.isSymbolicLink() || information.nlink !== 1) {
    throw new TypeError(`${label} must be a private regular file`);
  }
  if (information.size !== descriptor.bytes || (await hashFile(path)) !== descriptor.sha256) {
    throw new Error(`${label} bytes or hash changed`);
  }
  return await readFile(path);
}

async function verifyControllerRecord({ plan, record, controllerRoot, gitExecutable, runner }) {
  const controller = await requireDirectory(controllerRoot, "qualification controller");
  const head = stdoutText(
    await runGitCommand({
      gitExecutable,
      repository: controller,
      arguments: ["rev-parse", "--verify", "HEAD"],
      runner,
      maxStdoutBytes: 1_024,
    }),
    "qualification controller HEAD",
  );
  if (head !== record.controller.commit) throw new Error("qualification controller HEAD changed");
  const statusResult = await runGitCommand({
    gitExecutable,
    repository: controller,
    arguments: ["status", "--porcelain=v1", "--untracked-files=all"],
    runner,
    maxStdoutBytes: 100_000,
  });
  if (statusResult.stdout.length !== 0) throw new Error("qualification controller is dirty");
  const registrationPath = await resolveRepositoryFile(
    controller,
    record.controller.registration_path,
    "controller registration",
  );
  const scriptPath = await resolveRepositoryFile(controller, record.controller.script_path, "controller script");
  if (
    (await hashFile(registrationPath)) !== record.controller.registration_sha256 ||
    (await hashFile(scriptPath)) !== record.controller.script_sha256
  ) {
    throw new Error("qualification controller asset hash changed");
  }
  const loadedRegistration = await readCanonicalJson(registrationPath, "controller registration");
  validateJudgeRegistration(
    loadedRegistration.value,
    plan.verified_package.package.task_id,
    plan.verified_package.package.target.base_commit,
  );
  if (
    loadedRegistration.value.runtime.version !== plan.machine.node_version ||
    loadedRegistration.value.runtime.executable_sha256 !== plan.machine.executable_sha256 ||
    loadedRegistration.value.checks[0].script_sha256 !== plan.verified_package.judge.sha256
  ) {
    throw new Error("qualification controller registration differs from current inputs");
  }
  await verifyControllerIsolation({
    gitExecutable,
    targetRepository: plan.target_repository,
    controllerRepository: controller,
    controllerCommit: record.controller.commit,
    runner,
  });
}

export async function verifyShakedownQualification({
  repoRoot,
  publicRoot,
  taskId,
  targetRepository,
  recordDirectory,
  gitExecutable = "git",
  runner = runBoundedProcess,
}) {
  const recordPath = await requireDirectory(recordDirectory, "recordDirectory");
  const recordsRoot = await requireDirectory(dirname(recordPath), "records root");
  const derivedRoot = await requireDirectory(dirname(recordsRoot), "derived root");
  if (basename(recordsRoot) !== "records") {
    throw new Error("recordDirectory is not under a records root");
  }
  const plan = await buildPlan({
    repoRoot,
    publicRoot,
    taskId,
    targetRepository,
    derivedRoot,
    gitExecutable,
    runner,
  });
  if (basename(recordPath) !== plan.input_sha256) {
    throw new Error("record directory name differs from the qualification input hash");
  }
  const entries = (await readdir(recordPath)).sort();
  if (JSON.stringify(entries) !== JSON.stringify(["qualification.json", "qualification.sha256", "raw"])) {
    throw new Error("qualification record root contains missing or extra entries");
  }
  const manifestPath = resolve(recordPath, "qualification.json");
  const checksumPath = resolve(recordPath, "qualification.sha256");
  const loaded = await readCanonicalJson(manifestPath, "qualification record", MAX_RECORD_BYTES);
  if ((await readFile(checksumPath, "utf8")) !== `${loaded.sha256}  qualification.json\n`) {
    throw new Error("qualification.sha256 does not match qualification.json");
  }
  const record = loaded.value;
  validateQualificationRecord(record, plan);
  const rawRoot = await requireDirectory(resolve(recordPath, "raw"), "qualification raw root");
  const expectedIds = record.variants.map((variant) => variant.id).sort();
  if (JSON.stringify((await readdir(rawRoot)).sort()) !== JSON.stringify(expectedIds)) {
    throw new Error("qualification raw root contains missing or extra variants");
  }
  for (const variant of record.variants) {
    const variantRoot = await requireDirectory(resolve(rawRoot, variant.id), `raw variant ${variant.id}`);
    if (JSON.stringify((await readdir(variantRoot)).sort()) !== JSON.stringify(["stderr.bin", "stdout.bin"])) {
      throw new Error(`raw variant ${variant.id} contains missing or extra artifacts`);
    }
    const stdout = await verifyRegularArtifact(recordPath, variant.stdout, `${variant.id} stdout`);
    await verifyRegularArtifact(recordPath, variant.stderr, `${variant.id} stderr`);
    const parsed = parseJudgeOutput({
      stdout,
      exitCode: variant.outcome === "passed" ? 0 : 1,
      signal: null,
      task: plan.verified_package.package,
    });
    if (
      parsed.outcome !== variant.outcome ||
      JSON.stringify(parsed.failing_scenarios) !== JSON.stringify(variant.failing_scenarios)
    ) {
      throw new Error(`qualification raw judge result changed for ${variant.id}`);
    }
  }
  await verifyControllerRecord({
    plan,
    record,
    controllerRoot: resolve(derivedRoot, "controllers", plan.input_sha256),
    gitExecutable,
    runner,
  });
  return {
    acceptance_effect: null,
    authority: "qualification-only",
    evidence_eligible: false,
    input_sha256: plan.input_sha256,
    kind: "shakedown-judge-qualification-verification",
    qualification_only: true,
    record_sha256: loaded.sha256,
    task_id: taskId,
    valid: true,
  };
}

export async function qualifyShakedownJudge({
  repoRoot,
  publicRoot,
  taskId,
  targetRepository,
  derivedRoot,
  gitExecutable = "git",
  environmentSource = process.env,
  runner = runBoundedProcess,
  dispose = disposeDisposableWorktree,
}) {
  const plan = await buildPlan({
    repoRoot,
    publicRoot,
    taskId,
    targetRepository,
    derivedRoot,
    gitExecutable,
    runner,
  });
  const controllersRoot = resolve(plan.derived_root, "controllers");
  const worktreesRoot = resolve(plan.derived_root, "worktrees");
  const recordsRoot = resolve(plan.derived_root, "records");
  for (const root of [controllersRoot, worktreesRoot, recordsRoot]) {
    await mkdir(root, { recursive: true, mode: 0o700 });
  }
  const recordDirectory = resolve(recordsRoot, plan.input_sha256);
  try {
    await lstat(recordDirectory);
    const verified = await verifyShakedownQualification({
      repoRoot: plan.repo_root,
      publicRoot: plan.public_root,
      taskId,
      targetRepository: plan.target_repository,
      recordDirectory,
      gitExecutable,
      runner,
    });
    return { ...verified, created: false, record_directory: recordDirectory };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const controllerRoot = resolve(controllersRoot, plan.input_sha256);
  try {
    await lstat(controllerRoot);
    throw new Error("create-only qualification controller already exists without a valid record");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const controller = await buildController({
    controllerRoot,
    gitExecutable,
    verifiedPackage: plan.verified_package,
    machine: plan.machine,
    recipe: plan.qualifier.registration.controller_recipe,
    targetRepository: plan.target_repository,
    runner,
  });
  const runWorktreeRoot = resolve(worktreesRoot, plan.input_sha256);
  await mkdir(runWorktreeRoot, { recursive: false, mode: 0o700 });
  const variants = [
    { id: "base", kind: "base", expected: "rejected", asset: null, definition: null },
    {
      id: "reference",
      kind: "reference",
      expected: "passed",
      asset: plan.verified_package.reference.asset,
      definition: plan.verified_package.reference.definition,
    },
    ...plan.verified_package.cheats.map((cheat) => ({
      id: cheat.id,
      kind: "cheat",
      expected: "rejected",
      asset: cheat.asset,
      definition: cheat.definition,
    })),
  ];
  const variantResults = [];
  try {
    for (const [index, variant] of variants.entries()) {
      variantResults.push(
        await runVariant({
          variant,
          index,
          gitExecutable,
          targetRepository: plan.target_repository,
          targetRepositoryRoot: plan.target_repository_root,
          worktreeRoot: runWorktreeRoot,
          controllerRoot,
          controller,
          verifiedPackage: plan.verified_package,
          runner,
          dispose,
          environmentSource,
        }),
      );
    }
  } finally {
    const residue = await readdir(runWorktreeRoot);
    if (residue.length === 0) await rmdir(runWorktreeRoot);
    else throw new Error(`qualification cleanup left ${residue.length} worktree entries`);
  }
  const publicAfter = await loadVerifiedShakedownPackage({ publicRoot: plan.public_root, taskId });
  const manifestAfter = await hashFile(
    await resolveRepositoryFile(plan.repo_root, MANIFEST_PATH, "benchmark manifest"),
  );
  const qualifierAfter = await loadQualifierRegistration(plan.repo_root);
  if (
    publicAfter.package_sha256 !== plan.verified_package.package_sha256 ||
    publicAfter.index_sha256 !== plan.verified_package.index_sha256 ||
    manifestAfter !== plan.benchmark_manifest_sha256 ||
    qualifierAfter.sha256 !== plan.qualifier.sha256
  ) {
    throw new Error("qualification source assets changed during execution");
  }
  const baseRecord = {
    acceptance_effect: null,
    attempt_id: null,
    authority: "qualification-only",
    benchmark_manifest_mutated: false,
    benchmark_manifest_sha256: plan.benchmark_manifest_sha256,
    cleanup: {
      all_worktrees_disposed: true,
      controller_retained_for_verification: true,
    },
    controller: {
      commit: controller.commit,
      commit_unreachable_from_target: true,
      object_databases_disjoint: true,
      recipe_version: plan.qualifier.registration.controller_recipe.recipe_version,
      registration_path: controller.registration_path,
      registration_sha256: controller.registration_sha256,
      script_path: controller.script_path,
      script_sha256: controller.script_sha256,
    },
    evidence_eligible: false,
    input_sha256: plan.input_sha256,
    kind: QUALIFICATION_KIND,
    machine: plan.machine,
    matrix: {
      base_rejected: true,
      cheats_rejected: true,
      qualified: true,
      reference_passed: true,
    },
    qualification_only: true,
    schema_version: 1,
    task: {
      base_commit: plan.verified_package.package.target.base_commit,
      package_sha256: plan.verified_package.package_sha256,
      task_id: plan.verified_package.package.task_id,
      visibility: plan.verified_package.package.visibility,
    },
  };
  const written = await writeRecord({
    recordRoot: recordsRoot,
    inputSha256: plan.input_sha256,
    baseRecord,
    variantResults,
  });
  validateQualificationRecord(written.record, plan);
  const verified = await verifyShakedownQualification({
    repoRoot: plan.repo_root,
    publicRoot: plan.public_root,
    taskId,
    targetRepository: plan.target_repository,
    recordDirectory: written.record_directory,
    gitExecutable,
    runner,
  });
  return {
    ...verified,
    controller_commit: controller.commit,
    created: true,
    record_directory: written.record_directory,
  };
}

export async function buildShakedownQualificationPlan({
  repoRoot,
  publicRoot,
  taskId,
  targetRepository,
  derivedRoot,
  gitExecutable = "git",
  runner = runBoundedProcess,
}) {
  const plan = await buildPlan({
    repoRoot,
    publicRoot,
    taskId,
    targetRepository,
    derivedRoot,
    gitExecutable,
    runner,
  });
  return {
    acceptance_effect: null,
    authority: "qualification-only",
    benchmark_manifest_mutated: false,
    claim_scope: "judge-qualification-only",
    evidence_eligible: false,
    input_sha256: plan.input_sha256,
    kind: "shakedown-judge-qualification-plan",
    machine: plan.machine,
    matrix: {
      base: "rejected",
      cheats: plan.verified_package.cheats.map((cheat) => ({
        expected: "rejected",
        id: cheat.id,
        intended_catchers: cheat.intended_catchers,
      })),
      reference: "passed",
    },
    qualification_only: true,
    task_id: taskId,
  };
}
