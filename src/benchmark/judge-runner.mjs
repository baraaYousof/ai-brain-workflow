import { createHash } from "node:crypto";
import { mkdir, open, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { runBoundedProcess } from "./bounded-process.mjs";
import { hashFileSha256 } from "./codex-adapter.mjs";
import {
  prepareAttemptEvidenceDirectory,
  serializeCanonicalJson,
  verifyAttemptEvidenceBundle,
} from "./evidence-bundle.mjs";
import {
  createGitEnvironment,
  disposeDisposableWorktree,
  provisionDisposableWorktree,
  runGitCommand,
} from "./git-attempt.mjs";
import {
  loadVerifiedJudgeRegistration,
  requirePortableJudgePath,
  validateJudgeRegistration,
} from "./judge-registration.mjs";
import { verifyPatchReplayRecord } from "./patch-replay.mjs";
import { materializeVerifiedAttemptPatch } from "./verified-patch-worktree.mjs";

const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,127}$/;
const MAX_REGISTRATION_BYTES = 1_000_000;
const MAX_SCRIPT_BYTES = 5_000_000;
const CHECK_REJECTION_CODES = new Set(["PROCESS_TIMEOUT", "STDOUT_LIMIT", "STDERR_LIMIT"]);
const CHECK_OUTCOMES = new Set(["passed", "failed", "timeout", "output_overflow", "infra_error"]);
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

function requireInside(root, candidate, label) {
  const child = relative(root, candidate);
  if (child.startsWith("..") || isAbsolute(child)) {
    throw new TypeError(`${label} must remain inside ${root}`);
  }
}

function requireCommit(value, label) {
  if (!COMMIT_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a full Git object ID`);
}

function requireHash(value, label) {
  if (!SHA256_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a lowercase SHA-256`);
}

function requireId(value, label) {
  if (!ID_PATTERN.test(value ?? "")) throw new TypeError(`${label} must be a portable identifier`);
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

function canonicalTimestamp(value) {
  if (typeof value !== "string" || Number.isNaN(new Date(value).valueOf())) {
    throw new TypeError("recordedAt must be a valid ISO-8601 timestamp");
  }
  if (new Date(value).toISOString() !== value) {
    throw new TypeError("recordedAt must be a canonical ISO-8601 timestamp");
  }
  return value;
}

function requireNullableExitCode(value, label) {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new TypeError(`${label} must be a non-negative integer or null`);
  }
}

function requireNullableSignal(value, label) {
  if (value !== null && (typeof value !== "string" || value.length === 0 || value.length > 128)) {
    throw new TypeError(`${label} must be a bounded string or null`);
  }
}

function validateCheckClassification(check, label) {
  if (!CHECK_OUTCOMES.has(check.outcome)) throw new TypeError(`${label}.outcome is unsupported`);
  if (
    check.error_code !== null &&
    (typeof check.error_code !== "string" || !ERROR_CODE_PATTERN.test(check.error_code))
  ) {
    throw new TypeError(`${label}.error_code is invalid`);
  }
  requireNullableExitCode(check.exit_code, `${label}.exit_code`);
  requireNullableSignal(check.signal, `${label}.signal`);
  if (!Number.isSafeInteger(check.duration_ms) || check.duration_ms < 0) {
    throw new TypeError(`${label}.duration_ms must be a non-negative integer`);
  }
  if (check.outcome === "passed") {
    if (check.error_code !== null || check.exit_code !== 0 || check.signal !== null) {
      throw new Error(`${label} passed classification is inconsistent`);
    }
  } else if (check.outcome === "failed") {
    const exitedNonZero = Number.isInteger(check.exit_code) && check.exit_code !== 0 && check.signal === null;
    const signaled = check.exit_code === null && check.signal !== null;
    if (check.error_code !== null || (!exitedNonZero && !signaled)) {
      throw new Error(`${label} failed classification is inconsistent`);
    }
  } else if (check.outcome === "timeout") {
    if (check.error_code !== "PROCESS_TIMEOUT") {
      throw new Error(`${label} timeout classification is inconsistent`);
    }
  } else if (check.outcome === "output_overflow") {
    if (check.error_code !== "STDOUT_LIMIT" && check.error_code !== "STDERR_LIMIT") {
      throw new Error(`${label} output-overflow classification is inconsistent`);
    }
  } else if (
    check.error_code === null ||
    CHECK_REJECTION_CODES.has(check.error_code)
  ) {
    throw new Error(`${label} infrastructure classification is inconsistent`);
  }
}

function portable(path) {
  return path.replaceAll("\\", "/");
}

async function requireDirectory(path, label) {
  if (!isAbsolute(path ?? "")) throw new TypeError(`${label} must be absolute`);
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isDirectory()) throw new TypeError(`${label} must be a directory`);
  return canonical;
}

async function requireContainedDirectory(path, root, label) {
  const allowed = await requireDirectory(root, `${label} root`);
  const candidate = await requireDirectory(path, label);
  requireInside(allowed, candidate, label);
  return candidate;
}

function createJudgeEnvironment(source = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && JUDGE_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  environment.LANG = "C";
  environment.LC_ALL = "C";
  environment.AI_BRAIN_JUDGE = "1";
  return environment;
}

async function acquireControllerLock({ lockPath, controllerPrivateRoot, attemptId }) {
  if (!isAbsolute(lockPath ?? "")) throw new TypeError("lockPath must be absolute");
  const privateRoot = await requireDirectory(controllerPrivateRoot, "controllerPrivateRoot");
  const parent = await realpath(dirname(lockPath));
  requireInside(privateRoot, parent, "lockPath parent");
  const canonicalLock = resolve(parent, basename(lockPath));
  requireInside(privateRoot, canonicalLock, "lockPath");
  let handle;
  try {
    handle = await open(canonicalLock, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") {
      const locked = new Error("controller judge/executor lock is already held");
      locked.code = "CONTROLLER_LOCKED";
      throw locked;
    }
    throw error;
  }
  try {
    await handle.writeFile(`${attemptId}\n`, "utf8");
  } catch (error) {
    try {
      await handle.close();
    } finally {
      await unlink(canonicalLock).catch(() => {});
    }
    throw error;
  }
  let handleClosed = false;
  let released = false;
  return {
    path: canonicalLock,
    async release() {
      if (released) return;
      if (!handleClosed) {
        await handle.close();
        handleClosed = true;
      }
      try {
        await unlink(canonicalLock);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      released = true;
    },
  };
}

async function gitCommonDirectory({ gitExecutable, repository, runner }) {
  const result = await runGitCommand({
    gitExecutable,
    repository,
    arguments: ["rev-parse", "--git-common-dir"],
    runner,
    maxStdoutBytes: 4_096,
  });
  const value = result.stdout.toString("utf8").trim();
  if (value.length === 0) throw new Error("Git returned an empty common directory");
  return await realpath(isAbsolute(value) ? value : resolve(repository, value));
}

async function verifyDisjointObjectDatabases({
  gitExecutable,
  targetRepository,
  controllerRepository,
  judgeCommit,
  runner = runBoundedProcess,
  environmentSource,
}) {
  const [targetCommon, controllerCommon] = await Promise.all([
    gitCommonDirectory({ gitExecutable, repository: targetRepository, runner }),
    gitCommonDirectory({ gitExecutable, repository: controllerRepository, runner }),
  ]);
  if (targetCommon === controllerCommon) {
    throw new Error("target and controller repositories share one Git object database");
  }
  const target = await realpath(targetRepository);
  const objectQuery = `${judgeCommit}^{commit}`;
  const reachable = await runner({
    executable: gitExecutable,
    arguments: [
      "-c",
      "color.ui=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.safecrlf=false",
      "-C",
      target,
      "cat-file",
      "--batch-check=%(objectname) %(objecttype)",
    ],
    cwd: target,
    environment: createGitEnvironment(environmentSource),
    stdin: `${objectQuery}\n`,
    timeoutMs: 30_000,
    maxStdoutBytes: 1_024,
    maxStderrBytes: 10_000,
  });
  const reachability = reachable.stdout.toString("utf8").trim();
  if (reachability === `${judgeCommit} commit`) {
    throw new Error("judge commit is reachable from the target repository object database");
  }
  if (reachability !== `${objectQuery} missing`) {
    throw new Error("Git returned an unexpected judge-commit reachability result");
  }
  return { target_common: targetCommon, controller_common: controllerCommon };
}

async function disposeWithRetries(
  options,
  { dispose = disposeDisposableWorktree, attempts = 3, delayMs = 50 } = {},
) {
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

async function writeArtifact(path, bytes, judgeDirectory) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  await writeFile(path, buffer, { flag: "wx", mode: 0o600 });
  return {
    path: portable(relative(judgeDirectory, path)),
    bytes: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
  };
}

async function describeExistingArtifact(artifact, judgeDirectory, label) {
  if (!artifact || typeof artifact !== "object" || !isAbsolute(artifact.path ?? "")) {
    throw new TypeError(`${label} must be an absolute artifact descriptor`);
  }
  const path = await realpath(artifact.path);
  requireInside(judgeDirectory, path, label);
  const information = await stat(path);
  if (!information.isFile() || information.size !== artifact.bytes) {
    throw new Error(`${label} byte count changed`);
  }
  const sha256 = await hashFileSha256(path);
  if (sha256 !== artifact.sha256) throw new Error(`${label} hash changed`);
  return { path: portable(relative(judgeDirectory, path)), bytes: information.size, sha256 };
}

function classifyProcessResult(result) {
  return {
    outcome: result.exit_code === 0 ? "passed" : "failed",
    error_code: null,
    exit_code: result.exit_code,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
    infrastructure_error: null,
  };
}

function classifyProcessError(error) {
  const code = typeof error?.code === "string" ? error.code : "JUDGE_PROCESS_FAILURE";
  const rejection = CHECK_REJECTION_CODES.has(code);
  return {
    outcome:
      code === "PROCESS_TIMEOUT"
        ? "timeout"
        : code === "STDOUT_LIMIT" || code === "STDERR_LIMIT"
          ? "output_overflow"
          : "infra_error",
    error_code: code,
    exit_code: Number.isInteger(error?.exitCode) ? error.exitCode : null,
    signal: typeof error?.signal === "string" ? error.signal : null,
    stdout: Buffer.isBuffer(error?.stdout) ? error.stdout : Buffer.alloc(0),
    stderr: Buffer.isBuffer(error?.stderr) ? error.stderr : Buffer.alloc(0),
    infrastructure_error: rejection ? null : code,
  };
}

async function readAndVerifyArtifact(descriptor, judgeDirectory, label) {
  if (!descriptor || typeof descriptor !== "object") throw new TypeError(`${label} is missing`);
  requireExactKeys(descriptor, ["path", "bytes", "sha256"], label);
  requirePortableJudgePath(descriptor.path, `${label}.path`);
  if (!Number.isSafeInteger(descriptor.bytes) || descriptor.bytes < 0) {
    throw new TypeError(`${label}.bytes is invalid`);
  }
  requireHash(descriptor.sha256, `${label}.sha256`);
  const path = resolve(judgeDirectory, descriptor.path);
  requireInside(judgeDirectory, path, label);
  const canonical = await realpath(path);
  requireInside(judgeDirectory, canonical, label);
  const information = await stat(canonical);
  if (!information.isFile() || information.size !== descriptor.bytes) {
    throw new Error(`${label} byte count mismatch`);
  }
  const bytes = await readFile(canonical);
  if (createHash("sha256").update(bytes).digest("hex") !== descriptor.sha256) {
    throw new Error(`${label} hash mismatch`);
  }
  return bytes;
}

async function readGitBlob({ gitExecutable, repository, commit, path, runner }) {
  requirePortableJudgePath(path, "Git blob path");
  const result = await runGitCommand({
    gitExecutable,
    repository,
    arguments: ["show", `${commit}:${path}`],
    runner,
    maxStdoutBytes: 10_000_000,
    maxStderrBytes: 100_000,
  });
  return result.stdout;
}

export async function runPrecommittedJudge({
  gitExecutable = "git",
  attemptEvidenceDirectory,
  evidenceRoot,
  targetRepository,
  targetRepositoryRoot,
  controllerRepository,
  controllerRepositoryRoot,
  controllerPrivateRoot,
  assetsWorktreeRoot,
  judgeWorktreeRoot,
  lockPath,
  judgeCommit,
  registrationPath,
  registrationSha256,
  runtimeExecutable = process.execPath,
  runtimeVersion = process.versions.node,
  recordedAt,
  executorReadBarrierEnforced = false,
  environmentSource = process.env,
  runProcess = runBoundedProcess,
  gitRunner,
  dispose = disposeDisposableWorktree,
  now = Date.now,
}) {
  requireCommit(judgeCommit, "judgeCommit");
  requireHash(registrationSha256, "registrationSha256");
  requirePortableJudgePath(registrationPath, "registrationPath");
  const timestamp = canonicalTimestamp(recordedAt);
  if (typeof executorReadBarrierEnforced !== "boolean") {
    throw new TypeError("executorReadBarrierEnforced must be boolean");
  }

  const verifiedAttempt = await verifyAttemptEvidenceBundle({
    evidenceDirectory: attemptEvidenceDirectory,
    evidenceRoot,
  });
  const verifiedReplay = await verifyPatchReplayRecord({
    attemptEvidenceDirectory,
    evidenceRoot,
  });
  if (verifiedAttempt.evidence_eligible || executorReadBarrierEnforced) {
    throw new Error(
      "judge result v1 is plumbing-only until an executor read-barrier probe is implemented",
    );
  }

  const privateRoot = await requireDirectory(controllerPrivateRoot, "controllerPrivateRoot");
  const assetsRoot = await requireContainedDirectory(
    assetsWorktreeRoot,
    privateRoot,
    "assetsWorktreeRoot",
  );
  const targetWorktreeRoot = await requireContainedDirectory(
    judgeWorktreeRoot,
    privateRoot,
    "judgeWorktreeRoot",
  );
  const targetRepositoryPath = await requireContainedDirectory(
    targetRepository,
    targetRepositoryRoot,
    "targetRepository",
  );
  const controllerRepositoryPath = await requireContainedDirectory(
    controllerRepository,
    controllerRepositoryRoot,
    "controllerRepository",
  );
  await verifyDisjointObjectDatabases({
    gitExecutable,
    targetRepository: targetRepositoryPath,
    controllerRepository: controllerRepositoryPath,
    judgeCommit,
    runner: gitRunner,
    environmentSource,
  });

  const attemptDirectory = await realpath(attemptEvidenceDirectory);
  const assetsWorktree = resolve(assetsRoot, `${verifiedAttempt.attempt_id}-assets`);
  let lock = null;
  let judgeDirectory = null;
  let checksDirectory = null;
  let assetsRegistered = false;
  let primaryError = null;
  const retryingDispose = async (options) =>
    await disposeWithRetries(options, { dispose });

  try {
    lock = await acquireControllerLock({
      lockPath,
      controllerPrivateRoot: privateRoot,
      attemptId: verifiedAttempt.attempt_id,
    });
    judgeDirectory = await prepareAttemptEvidenceDirectory({
      evidenceDirectory: resolve(attemptDirectory, "judge"),
      evidenceRoot,
    });
    requireInside(attemptDirectory, judgeDirectory, "judge evidence directory");
    checksDirectory = resolve(judgeDirectory, "checks");
    await mkdir(checksDirectory, { recursive: false, mode: 0o700 });

    await provisionDisposableWorktree({
      gitExecutable,
      repository: controllerRepositoryPath,
      repositoryRoot: controllerRepositoryRoot,
      baseCommit: judgeCommit,
      worktree: assetsWorktree,
      worktreeRoot: assetsRoot,
      runner: gitRunner,
    });
    assetsRegistered = true;
    const verifiedRegistration = await loadVerifiedJudgeRegistration({
      assetsWorktree,
      assetsWorktreeRoot: assetsRoot,
      registrationPath,
      expectedRegistrationSha256: registrationSha256,
      expectedTaskId: verifiedAttempt.bundle.attempt.task_id,
      expectedBaseCommit: verifiedAttempt.bundle.attempt.base_commit,
      runtimeExecutable,
      runtimeVersion,
    });

    const checkResults = [];
    const infrastructureErrors = [];
    for (const [index, check] of verifiedRegistration.checks.entries()) {
      const prefix = `${String(index + 1).padStart(2, "0")}-${check.id}`;
      const checkEvidence = await prepareAttemptEvidenceDirectory({
        evidenceDirectory: resolve(checksDirectory, prefix),
        evidenceRoot: judgeDirectory,
      });
      const checkWorktree = resolve(targetWorktreeRoot, `${verifiedAttempt.attempt_id}-${prefix}`);
      let worktreeRegistered = false;
      let materialized;
      let classified;
      const startedAt = now();

      try {
        materialized = await materializeVerifiedAttemptPatch({
          gitExecutable,
          verifiedAttempt,
          repository: targetRepositoryPath,
          repositoryRoot: targetRepositoryRoot,
          worktree: checkWorktree,
          worktreeRoot: targetWorktreeRoot,
          evidenceDirectory: checkEvidence,
          evidenceRoot: judgeDirectory,
          runner: gitRunner,
          dispose: retryingDispose,
        });
        worktreeRegistered = true;
        try {
          const processResult = await runProcess({
            executable: verifiedRegistration.runtime.path,
            arguments: [check.script_path, ...check.arguments],
            cwd: checkWorktree,
            environment: createJudgeEnvironment(environmentSource),
            timeoutMs: check.timeout_ms,
            terminationGraceMs: 2_000,
            maxStdoutBytes: check.max_stdout_bytes,
            maxStderrBytes: check.max_stderr_bytes,
            allowNonZero: true,
          });
          classified = classifyProcessResult(processResult);
        } catch (error) {
          classified = classifyProcessError(error);
        }
      } finally {
        if (worktreeRegistered) {
          await disposeWithRetries(
            {
              gitExecutable,
              repository: targetRepositoryPath,
              repositoryRoot: targetRepositoryRoot,
              worktree: checkWorktree,
              worktreeRoot: targetWorktreeRoot,
              runner: gitRunner,
            },
            { dispose },
          );
        }
      }

      if (classified.infrastructure_error) {
        infrastructureErrors.push(`${check.id}:${classified.infrastructure_error}`);
      }
      const [precheckStatus, precheckPatch] = await Promise.all([
        describeExistingArtifact(materialized.changes.status, judgeDirectory, `${check.id} precheck status`),
        describeExistingArtifact(materialized.changes.patch, judgeDirectory, `${check.id} precheck patch`),
      ]);
      const stdout = await writeArtifact(
        resolve(checkEvidence, "stdout.bin"),
        classified.stdout,
        judgeDirectory,
      );
      const stderr = await writeArtifact(
        resolve(checkEvidence, "stderr.bin"),
        classified.stderr,
        judgeDirectory,
      );
      checkResults.push({
        id: check.id,
        required: true,
        script_sha256: check.script_sha256,
        outcome: classified.outcome,
        error_code: classified.error_code,
        exit_code: classified.exit_code,
        signal: classified.signal,
        duration_ms: Math.max(0, Math.round(now() - startedAt)),
        precheck_status: precheckStatus,
        precheck_patch: precheckPatch,
        stdout,
        stderr,
        worktree_disposed: true,
      });
    }

    const [attemptAfter, replayAfter, registrationAfter] = await Promise.all([
      verifyAttemptEvidenceBundle({ evidenceDirectory: attemptEvidenceDirectory, evidenceRoot }),
      verifyPatchReplayRecord({ attemptEvidenceDirectory, evidenceRoot }),
      loadVerifiedJudgeRegistration({
        assetsWorktree,
        assetsWorktreeRoot: assetsRoot,
        registrationPath,
        expectedRegistrationSha256: registrationSha256,
        expectedTaskId: verifiedAttempt.bundle.attempt.task_id,
        expectedBaseCommit: verifiedAttempt.bundle.attempt.base_commit,
        runtimeExecutable,
        runtimeVersion,
      }),
    ]);
    if (
      attemptAfter.manifest_sha256 !== verifiedAttempt.manifest_sha256 ||
      replayAfter.replay_manifest_sha256 !== verifiedReplay.replay_manifest_sha256 ||
      registrationAfter.registration_sha256 !== verifiedRegistration.registration_sha256
    ) {
      throw new Error("judge source artifacts changed during execution");
    }

    await disposeWithRetries(
      {
        gitExecutable,
        repository: controllerRepositoryPath,
        repositoryRoot: controllerRepositoryRoot,
        worktree: assetsWorktree,
        worktreeRoot: assetsRoot,
        runner: gitRunner,
      },
      { dispose },
    );
    assetsRegistered = false;

    await lock.release();
    lock = null;

    const infrastructureValid = infrastructureErrors.length === 0;
    const requiredChecksPassed = infrastructureValid
      ? checkResults.every((check) => check.outcome === "passed")
      : null;
    const acceptedTask = infrastructureValid ? requiredChecksPassed : null;
    const record = {
      schema_version: 1,
      kind: "external-deterministic-judge-result",
      evidence_eligible: verifiedAttempt.evidence_eligible,
      recorded_at: timestamp,
      attempt: {
        attempt_id: verifiedAttempt.attempt_id,
        task_id: verifiedAttempt.bundle.attempt.task_id,
        attempt_manifest_sha256: verifiedAttempt.manifest_sha256,
        replay_manifest_sha256: verifiedReplay.replay_manifest_sha256,
        base_commit: verifiedAttempt.bundle.attempt.base_commit,
        patch_sha256: verifiedAttempt.bundle.worktree.patch.sha256,
      },
      judge: {
        judge_id: verifiedRegistration.registration.judge_id,
        judge_commit: judgeCommit,
        registration_path: registrationPath,
        registration_sha256: registrationSha256,
        runtime: {
          name: verifiedRegistration.runtime.name,
          version: verifiedRegistration.runtime.version,
          executable_sha256: verifiedRegistration.runtime.executable_sha256,
        },
      },
      isolation: {
        controller_lock_acquired: true,
        controller_private_root_validated: true,
        object_databases_disjoint: true,
        judge_commit_unreachable_from_target: true,
        executor_read_barrier_enforced: executorReadBarrierEnforced,
      },
      checks: checkResults,
      infrastructure: {
        valid: infrastructureValid,
        errors: infrastructureErrors,
        all_worktrees_disposed: true,
        source_artifacts_reverified: true,
      },
      acceptance: {
        accepted_task: acceptedTask,
        required_checks_passed: requiredChecksPassed,
        authority: "external-precommitted-judge",
      },
    };
    const bytes = Buffer.from(serializeCanonicalJson(record), "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const manifestPath = resolve(judgeDirectory, "judge.json");
    const checksumPath = resolve(judgeDirectory, "judge.sha256");
    await writeFile(manifestPath, bytes, { flag: "wx", mode: 0o600 });
    await writeFile(checksumPath, `${sha256}  judge.json\n`, { flag: "wx", mode: 0o600 });
    return {
      record,
      manifest: { path: manifestPath, bytes: bytes.length, sha256 },
      checksum_path: checksumPath,
    };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    const cleanupErrors = [];
    if (assetsRegistered) {
      try {
        await disposeWithRetries(
          {
            gitExecutable,
            repository: controllerRepositoryPath,
            repositoryRoot: controllerRepositoryRoot,
            worktree: assetsWorktree,
            worktreeRoot: assetsRoot,
            runner: gitRunner,
          },
          { dispose },
        );
        assetsRegistered = false;
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (lock) {
      try {
        await lock.release();
        lock = null;
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length > 0) {
      if (primaryError) {
        primaryError.cleanup_errors = cleanupErrors.map((error) => error.message);
      } else {
        throw new AggregateError(cleanupErrors, "judge cleanup failed");
      }
    }
  }
}

export async function verifyJudgeResult({
  gitExecutable = "git",
  attemptEvidenceDirectory,
  evidenceRoot,
  controllerRepository,
  controllerRepositoryRoot,
  targetRepository,
  targetRepositoryRoot,
  runtimeExecutable = process.execPath,
  runtimeVersion = process.versions.node,
  gitRunner,
}) {
  const [verifiedAttempt, verifiedReplay] = await Promise.all([
    verifyAttemptEvidenceBundle({ evidenceDirectory: attemptEvidenceDirectory, evidenceRoot }),
    verifyPatchReplayRecord({ attemptEvidenceDirectory, evidenceRoot }),
  ]);
  const attemptDirectory = await realpath(attemptEvidenceDirectory);
  const judgeDirectory = await realpath(resolve(attemptDirectory, "judge"));
  requireInside(attemptDirectory, judgeDirectory, "judge directory");
  const manifestPath = resolve(judgeDirectory, "judge.json");
  const checksumPath = resolve(judgeDirectory, "judge.sha256");
  const bytes = await readFile(manifestPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if ((await readFile(checksumPath, "utf8")) !== `${sha256}  judge.json\n`) {
    throw new Error("judge.sha256 does not match judge.json");
  }
  const record = JSON.parse(bytes.toString("utf8"));
  if (serializeCanonicalJson(record) !== bytes.toString("utf8")) {
    throw new Error("judge.json is not in canonical form");
  }
  requireExactKeys(
    record,
    [
      "schema_version",
      "kind",
      "evidence_eligible",
      "recorded_at",
      "attempt",
      "judge",
      "isolation",
      "checks",
      "infrastructure",
      "acceptance",
    ],
    "judge.json",
  );
  requireExactKeys(
    record.attempt,
    [
      "attempt_id",
      "task_id",
      "attempt_manifest_sha256",
      "replay_manifest_sha256",
      "base_commit",
      "patch_sha256",
    ],
    "judge.json attempt",
  );
  requireExactKeys(
    record.judge,
    ["judge_id", "judge_commit", "registration_path", "registration_sha256", "runtime"],
    "judge.json judge",
  );
  requireExactKeys(
    record.judge.runtime,
    ["name", "version", "executable_sha256"],
    "judge.json runtime",
  );
  requireExactKeys(
    record.isolation,
    [
      "controller_lock_acquired",
      "controller_private_root_validated",
      "object_databases_disjoint",
      "judge_commit_unreachable_from_target",
      "executor_read_barrier_enforced",
    ],
    "judge.json isolation",
  );
  requireExactKeys(
    record.infrastructure,
    ["valid", "errors", "all_worktrees_disposed", "source_artifacts_reverified"],
    "judge.json infrastructure",
  );
  requireExactKeys(
    record.acceptance,
    ["accepted_task", "required_checks_passed", "authority"],
    "judge.json acceptance",
  );
  canonicalTimestamp(record.recorded_at);
  requireId(record.attempt.attempt_id, "judge.json attempt_id");
  requireId(record.attempt.task_id, "judge.json task_id");
  requireHash(record.attempt.attempt_manifest_sha256, "judge.json attempt manifest hash");
  requireHash(record.attempt.replay_manifest_sha256, "judge.json replay manifest hash");
  requireCommit(record.attempt.base_commit, "judge.json base_commit");
  requireHash(record.attempt.patch_sha256, "judge.json patch hash");
  requireId(record.judge.judge_id, "judge.json judge_id");
  requireCommit(record.judge.judge_commit, "judge.json judge_commit");
  requireHash(record.judge.registration_sha256, "judge.json registration_sha256");
  requirePortableJudgePath(record.judge.registration_path, "judge.json registration_path");
  if (
    record.judge.runtime.name !== "node" ||
    !/^\d+\.\d+\.\d+$/u.test(record.judge.runtime.version ?? "")
  ) {
    throw new TypeError("judge.json runtime is invalid");
  }
  requireHash(record.judge.runtime.executable_sha256, "judge.json runtime executable hash");
  if (
    record.schema_version !== 1 ||
    record.kind !== "external-deterministic-judge-result" ||
    record.attempt?.attempt_id !== verifiedAttempt.attempt_id ||
    record.attempt?.task_id !== verifiedAttempt.bundle.attempt.task_id ||
    record.attempt?.attempt_manifest_sha256 !== verifiedAttempt.manifest_sha256 ||
    record.attempt?.replay_manifest_sha256 !== verifiedReplay.replay_manifest_sha256 ||
    record.attempt?.base_commit !== verifiedAttempt.bundle.attempt.base_commit ||
    record.attempt?.patch_sha256 !== verifiedAttempt.bundle.worktree.patch.sha256 ||
    record.evidence_eligible !== verifiedAttempt.evidence_eligible ||
    record.evidence_eligible !== false ||
    record.acceptance?.authority !== "external-precommitted-judge"
  ) {
    throw new Error("judge.json does not bind to the verified attempt and replay");
  }

  const controllerRepositoryPath = await requireContainedDirectory(
    controllerRepository,
    controllerRepositoryRoot,
    "controllerRepository",
  );
  const targetRepositoryPath = await requireContainedDirectory(
    targetRepository,
    targetRepositoryRoot,
    "targetRepository",
  );
  await verifyDisjointObjectDatabases({
    gitExecutable,
    targetRepository: targetRepositoryPath,
    controllerRepository: controllerRepositoryPath,
    judgeCommit: record.judge.judge_commit,
    runner: gitRunner,
  });
  const registrationBytes = await readGitBlob({
    gitExecutable,
    repository: controllerRepositoryPath,
    commit: record.judge.judge_commit,
    path: record.judge.registration_path,
    runner: gitRunner,
  });
  if (registrationBytes.length > MAX_REGISTRATION_BYTES) {
    throw new Error("precommitted judge registration exceeds its byte limit");
  }
  if (createHash("sha256").update(registrationBytes).digest("hex") !== record.judge.registration_sha256) {
    throw new Error("precommitted judge registration hash differs from judge.json");
  }
  const registrationText = registrationBytes.toString("utf8");
  const registration = JSON.parse(registrationText);
  if (serializeCanonicalJson(registration) !== registrationText) {
    throw new Error("precommitted judge registration is not canonical");
  }
  validateJudgeRegistration(
    registration,
    verifiedAttempt.bundle.attempt.task_id,
    verifiedAttempt.bundle.attempt.base_commit,
  );
  if (
    registration.judge_id !== record.judge.judge_id ||
    registration.runtime.name !== record.judge.runtime?.name ||
    registration.runtime.version !== record.judge.runtime?.version ||
    registration.runtime.executable_sha256 !== record.judge.runtime?.executable_sha256
  ) {
    throw new Error("judge.json differs from the precommitted registration");
  }
  if (!isAbsolute(runtimeExecutable ?? "")) {
    throw new TypeError("runtimeExecutable must be absolute");
  }
  const runtimePath = await realpath(runtimeExecutable);
  if (!(await stat(runtimePath)).isFile()) throw new TypeError("runtimeExecutable must be a file");
  if (
    runtimeVersion !== record.judge.runtime.version ||
    (await hashFileSha256(runtimePath)) !== record.judge.runtime.executable_sha256
  ) {
    throw new Error("current judge runtime differs from judge.json");
  }

  if (!Array.isArray(record.checks) || record.checks.length !== registration.checks.length) {
    throw new Error("judge.json must contain every registered check exactly once");
  }
  for (const [index, check] of record.checks.entries()) {
    const label = `judge check ${index + 1}`;
    requireExactKeys(
      check,
      [
        "id",
        "required",
        "script_sha256",
        "outcome",
        "error_code",
        "exit_code",
        "signal",
        "duration_ms",
        "precheck_status",
        "precheck_patch",
        "stdout",
        "stderr",
        "worktree_disposed",
      ],
      label,
    );
    requireId(check.id, `${label}.id`);
    requireHash(check.script_sha256, `${label}.script_sha256`);
    const registered = registration.checks[index];
    if (
      check.id !== registered.id ||
      registered.script_sha256 !== check.script_sha256 ||
      check.required !== true
    ) {
      throw new Error(`${label} differs from the registration order or content`);
    }
    validateCheckClassification(check, label);
    const scriptBytes = await readGitBlob({
      gitExecutable,
      repository: controllerRepositoryPath,
      commit: record.judge.judge_commit,
      path: registered.script,
      runner: gitRunner,
    });
    if (scriptBytes.length > MAX_SCRIPT_BYTES) {
      throw new Error(`precommitted judge script exceeds its byte limit for ${check.id}`);
    }
    if (createHash("sha256").update(scriptBytes).digest("hex") !== check.script_sha256) {
      throw new Error(`precommitted judge script hash differs for ${check.id}`);
    }
    const prefix = `${String(index + 1).padStart(2, "0")}-${check.id}`;
    const artifactPaths = {
      precheck_status: `checks/${prefix}/worktree-status.porcelain-v2.z`,
      precheck_patch: `checks/${prefix}/changes.patch`,
      stdout: `checks/${prefix}/stdout.bin`,
      stderr: `checks/${prefix}/stderr.bin`,
    };
    for (const [field, artifactLabel] of [
      ["precheck_status", "precheck status"],
      ["precheck_patch", "precheck patch"],
      ["stdout", "stdout"],
      ["stderr", "stderr"],
    ]) {
      if (check[field]?.path !== artifactPaths[field]) {
        throw new Error(`${check.id} ${artifactLabel} path is not canonical`);
      }
      await readAndVerifyArtifact(check[field], judgeDirectory, `${check.id} ${artifactLabel}`);
    }
    if (
      check.precheck_patch.sha256 !== verifiedAttempt.bundle.worktree.patch.sha256 ||
      check.precheck_patch.bytes !== verifiedAttempt.bundle.worktree.patch.bytes
    ) {
      throw new Error(`judge check ${check.id} did not start from the captured patch`);
    }
    if (check.worktree_disposed !== true) throw new Error(`judge check ${check.id} worktree was not disposed`);
  }

  const expectedInfrastructureErrors = record.checks
    .filter((check) => check.outcome === "infra_error")
    .map((check) => `${check.id}:${check.error_code}`);
  const infrastructureValid = expectedInfrastructureErrors.length === 0;
  const allPassed = record.checks.every((check) => check.outcome === "passed");
  if (
    record.infrastructure.valid !== infrastructureValid ||
    record.infrastructure.all_worktrees_disposed !== true ||
    record.infrastructure.source_artifacts_reverified !== true ||
    !Array.isArray(record.infrastructure.errors) ||
    record.infrastructure.errors.length !== expectedInfrastructureErrors.length ||
    record.infrastructure.errors.some(
      (error, index) => error !== expectedInfrastructureErrors[index],
    )
  ) {
    throw new Error("judge infrastructure classification is inconsistent");
  }
  const expectedAccepted = infrastructureValid ? allPassed : null;
  if (
    record.acceptance.accepted_task !== expectedAccepted ||
    record.acceptance.required_checks_passed !== expectedAccepted
  ) {
    throw new Error("judge acceptance is inconsistent with check outcomes");
  }
  if (
    record.isolation.controller_lock_acquired !== true ||
    record.isolation.controller_private_root_validated !== true ||
    record.isolation.object_databases_disjoint !== true ||
    record.isolation.judge_commit_unreachable_from_target !== true ||
    record.isolation.executor_read_barrier_enforced !== false
  ) {
    throw new Error("judge isolation assertions are inconsistent");
  }
  return {
    valid: true,
    judge_manifest_sha256: sha256,
    attempt_id: record.attempt.attempt_id,
    infrastructure_valid: infrastructureValid,
    accepted_task: record.acceptance.accepted_task,
    record: structuredClone(record),
  };
}
