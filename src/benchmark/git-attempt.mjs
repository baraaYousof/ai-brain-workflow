import { createHash } from "node:crypto";
import { realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { runBoundedProcess } from "./bounded-process.mjs";

const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const GIT_ENVIRONMENT_KEYS = new Set([
  "COMSPEC",
  "HOME",
  "LANG",
  "LC_ALL",
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "WINDIR",
]);

function requireString(value, label) {
  if (typeof value !== "string" || value.trim() === "" || value.includes("\0")) {
    throw new TypeError(`${label} must be a non-empty NUL-free string`);
  }
}

function requireCommit(value, label = "commit") {
  if (!COMMIT_PATTERN.test(value)) {
    throw new TypeError(`${label} must be a full lowercase SHA-1 or SHA-256 Git object ID`);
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

async function requireContainedTarget(path, root, label, { mustNotExist }) {
  requireString(path, label);
  if (!isAbsolute(path)) throw new TypeError(`${label} must be absolute`);
  const resolvedRoot = await requireDirectory(root, `${label} root`);
  let resolvedPath;
  try {
    resolvedPath = await realpath(resolve(path));
    if (mustNotExist) throw new TypeError(`${label} must not already exist`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const parent = await requireDirectory(dirname(resolve(path)), `${label} parent`);
    resolvedPath = resolve(parent, basename(path));
  }
  requireInside(resolvedRoot, resolvedPath, label);
  return { path: resolvedPath, root: resolvedRoot };
}

export function createGitEnvironment(source = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && GIT_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  environment.GIT_CONFIG_NOSYSTEM = "1";
  environment.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
  environment.GIT_TERMINAL_PROMPT = "0";
  environment.GCM_INTERACTIVE = "Never";
  environment.LANG = "C";
  environment.LC_ALL = "C";
  return environment;
}

export async function runGitCommand({
  gitExecutable = "git",
  repository,
  arguments: arguments_,
  environmentSource = process.env,
  timeoutMs = 30_000,
  maxStdoutBytes = 100_000_000,
  maxStderrBytes = 10_000_000,
  runner = runBoundedProcess,
}) {
  requireString(gitExecutable, "gitExecutable");
  const resolvedRepository = await requireDirectory(repository, "repository");
  if (!Array.isArray(arguments_)) throw new TypeError("Git arguments must be an array");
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
      resolvedRepository,
      ...arguments_,
    ],
    cwd: resolvedRepository,
    environment: createGitEnvironment(environmentSource),
    timeoutMs,
    maxStdoutBytes,
    maxStderrBytes,
  });
}

function stdoutText(result) {
  return result.stdout.toString("utf8").trim();
}

export async function provisionDisposableWorktree({
  gitExecutable = "git",
  repository,
  repositoryRoot,
  baseCommit,
  worktree,
  worktreeRoot,
  runner = runBoundedProcess,
}) {
  requireCommit(baseCommit, "baseCommit");
  const resolvedRepository = await requireContainedDirectory(
    repository,
    repositoryRoot,
    "repository",
  );
  const resolvedWorktree = await requireContainedTarget(worktree, worktreeRoot, "worktree", {
    mustNotExist: true,
  });
  const command = (arguments_, options = {}) =>
    runGitCommand({
      gitExecutable,
      repository: resolvedRepository.path,
      arguments: arguments_,
      runner,
      ...options,
    });

  await command(["cat-file", "-e", `${baseCommit}^{commit}`], { maxStdoutBytes: 1_024 });
  const canonicalCommit = stdoutText(
    await command(["rev-parse", "--verify", `${baseCommit}^{commit}`], {
      maxStdoutBytes: 1_024,
    }),
  );
  requireCommit(canonicalCommit, "resolved baseCommit");
  if (canonicalCommit !== baseCommit) {
    throw new Error(`baseCommit resolved to a different object: ${canonicalCommit}`);
  }

  try {
    await command(["worktree", "add", "--detach", resolvedWorktree.path, canonicalCommit], {
      timeoutMs: 120_000,
    });
    const head = stdoutText(
      await runGitCommand({
        gitExecutable,
        repository: resolvedWorktree.path,
        arguments: ["rev-parse", "--verify", "HEAD"],
        runner,
        maxStdoutBytes: 1_024,
      }),
    );
    if (head !== canonicalCommit) {
      throw new Error(`disposable worktree HEAD mismatch: expected ${canonicalCommit}, observed ${head}`);
    }
    const status = await runGitCommand({
      gitExecutable,
      repository: resolvedWorktree.path,
      arguments: ["status", "--porcelain=v2", "-z", "--untracked-files=all"],
      runner,
      maxStdoutBytes: 10_000_000,
    });
    if (status.stdout.length !== 0) {
      throw new Error("new disposable worktree is not clean");
    }
    return {
      repository: resolvedRepository.path,
      worktree: resolvedWorktree.path,
      base_commit: canonicalCommit,
    };
  } catch (error) {
    try {
      await command(["worktree", "remove", "--force", resolvedWorktree.path], {
        timeoutMs: 120_000,
      });
    } catch {
      // The target was validated inside worktreeRoot; caller cleanup may remove a partial directory.
    }
    throw error;
  }
}

async function writeArtifact(path, bytes) {
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  return {
    path,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export async function captureWorktreeChanges({
  gitExecutable = "git",
  worktree,
  worktreeRoot,
  baseCommit,
  evidenceDirectory,
  evidenceRoot,
  runner = runBoundedProcess,
  maxPatchBytes = 100_000_000,
  maxStatusBytes = 10_000_000,
}) {
  requireCommit(baseCommit, "baseCommit");
  const resolvedWorktree = await requireContainedDirectory(worktree, worktreeRoot, "worktree");
  const resolvedEvidence = await requireContainedDirectory(
    evidenceDirectory,
    evidenceRoot,
    "evidenceDirectory",
  );
  const command = (arguments_, options = {}) =>
    runGitCommand({
      gitExecutable,
      repository: resolvedWorktree.path,
      arguments: arguments_,
      runner,
      ...options,
    });

  await command(["cat-file", "-e", `${baseCommit}^{commit}`], { maxStdoutBytes: 1_024 });
  const headCommit = stdoutText(
    await command(["rev-parse", "--verify", "HEAD"], { maxStdoutBytes: 1_024 }),
  );
  requireCommit(headCommit, "worktree HEAD");

  const status = await command(
    ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=none"],
    { maxStdoutBytes: maxStatusBytes },
  );
  const statusArtifact = await writeArtifact(
    resolve(resolvedEvidence.path, "worktree-status.porcelain-v2.z"),
    status.stdout,
  );

  await command(["add", "--intent-to-add", "--", "."], { maxStdoutBytes: 1_024 });
  const patch = await command(
    [
      "diff",
      "--binary",
      "--full-index",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--no-renames",
      baseCommit,
      "--",
      ".",
    ],
    { maxStdoutBytes: maxPatchBytes },
  );
  const patchArtifact = await writeArtifact(
    resolve(resolvedEvidence.path, "changes.patch"),
    patch.stdout,
  );

  return {
    base_commit: baseCommit,
    head_commit: headCommit,
    status: statusArtifact,
    patch: patchArtifact,
    capture_mutated_index_with_intent_to_add: true,
  };
}

export async function disposeDisposableWorktree({
  gitExecutable = "git",
  repository,
  repositoryRoot,
  worktree,
  worktreeRoot,
  runner = runBoundedProcess,
}) {
  const resolvedRepository = await requireContainedDirectory(
    repository,
    repositoryRoot,
    "repository",
  );
  const resolvedWorktree = await requireContainedTarget(worktree, worktreeRoot, "worktree", {
    mustNotExist: false,
  });
  await runGitCommand({
    gitExecutable,
    repository: resolvedRepository.path,
    arguments: ["worktree", "remove", "--force", resolvedWorktree.path],
    runner,
    timeoutMs: 120_000,
  });
  await runGitCommand({
    gitExecutable,
    repository: resolvedRepository.path,
    arguments: ["worktree", "prune", "--expire", "now"],
    runner,
    timeoutMs: 30_000,
  });
}
