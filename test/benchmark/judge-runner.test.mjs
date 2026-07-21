import { createHash } from "node:crypto";
import { deepEqual, equal, rejects, throws } from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ProcessExecutionError, runBoundedProcess } from "../../src/benchmark/bounded-process.mjs";
import { hashFileSha256 } from "../../src/benchmark/codex-adapter.mjs";
import {
  prepareAttemptEvidenceDirectory,
  serializeCanonicalJson,
  writeAttemptEvidenceBundle,
} from "../../src/benchmark/evidence-bundle.mjs";
import {
  captureWorktreeChanges,
  createGitEnvironment,
  disposeDisposableWorktree,
  provisionDisposableWorktree,
  runGitCommand,
} from "../../src/benchmark/git-attempt.mjs";
import {
  requirePortableJudgePath,
  validateJudgeRegistration,
} from "../../src/benchmark/judge-registration.mjs";
import { runPrecommittedJudge, verifyJudgeResult } from "../../src/benchmark/judge-runner.mjs";
import { replayAttemptPatch } from "../../src/benchmark/patch-replay.mjs";

const gitExecutable = "git";
const taskId = "JUDGE-TASK";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function initializeRepository(repositoryRoot, name) {
  const repository = join(repositoryRoot, name);
  await mkdir(repository);
  await runBoundedProcess({
    executable: gitExecutable,
    arguments: ["init", "--quiet", repository],
    cwd: repositoryRoot,
    environment: createGitEnvironment(),
  });
  const git = (arguments_) =>
    runGitCommand({ gitExecutable, repository, arguments: arguments_ });
  await git(["config", "user.name", "AI Brain Judge Fixture"]);
  await git(["config", "user.email", "judge-fixture@local.invalid"]);
  return { repositoryRoot, repository, git };
}

async function commitAll(fixture, message) {
  await fixture.git(["add", "--", "."]);
  await fixture.git(["commit", "--quiet", "-m", message]);
  return (await fixture.git(["rev-parse", "--verify", "HEAD"]))
    .stdout.toString("utf8")
    .trim();
}

async function createAttempt(fixture, attemptId) {
  const worktree = join(fixture.executorWorktreeRoot, attemptId);
  const evidenceDirectory = join(fixture.evidenceRoot, attemptId);
  let registered = false;
  try {
    await provisionDisposableWorktree({
      gitExecutable,
      repository: fixture.target.repository,
      repositoryRoot: fixture.target.repositoryRoot,
      baseCommit: fixture.baseCommit,
      worktree,
      worktreeRoot: fixture.executorWorktreeRoot,
    });
    registered = true;
    await prepareAttemptEvidenceDirectory({
      evidenceDirectory,
      evidenceRoot: fixture.evidenceRoot,
    });
    await writeFile(join(worktree, "tracked.txt"), "baseline\nfixed by executor\n");

    const rawBytes = Buffer.from(
      '{"type":"thread.started","thread_id":"judge-fixture"}\n{"type":"turn.completed"}\n',
    );
    const rawPath = join(evidenceDirectory, "events.jsonl");
    await writeFile(rawPath, rawBytes, { flag: "wx" });
    const changes = await captureWorktreeChanges({
      gitExecutable,
      worktree,
      worktreeRoot: fixture.executorWorktreeRoot,
      baseCommit: fixture.baseCommit,
      evidenceDirectory,
      evidenceRoot: fixture.evidenceRoot,
    });
    const executionResult = {
      status: "completed",
      exit_code: 0,
      signal: null,
      thread_id: "judge-fixture",
      terminal_event: "turn.completed",
      event_count: 2,
      event_counts: { "thread.started": 1, "turn.completed": 1 },
      unknown_event_types: [],
      error_events: [],
      usage: {
        input_tokens: 10,
        cached_input_tokens: 2,
        output_tokens: 3,
        reasoning_output_tokens: 1,
      },
      usage_unknown_fields: [],
      usage_anomalies: [],
      duration_ms: 100,
      stderr: "",
      stderr_truncated: false,
      termination_forced: false,
      executor_result: {
        valid: true,
        value: { status: "completed", summary: "fixture", changes: [], checks: [], risks: [] },
        errors: [],
      },
      invocation: {
        executable: "C:/fixture/codex.exe",
        arguments: ["exec", "--json", "-"],
        cwd: worktree,
        prompt_sha256: "a".repeat(64),
        raw_jsonl_path: rawPath,
      },
      raw_jsonl: { path: rawPath, bytes: rawBytes.length, sha256: sha256(rawBytes) },
    };
    await writeAttemptEvidenceBundle({
      evidenceDirectory,
      evidenceRoot: fixture.evidenceRoot,
      metadata: {
        attempt_id: attemptId,
        benchmark_id: "judge-fixture-v1",
        task_id: taskId,
        condition: "A",
        repetition: 1,
        base_commit: fixture.baseCommit,
        evidence_eligible: false,
        recorded_at: "2026-07-19T00:00:00.000Z",
      },
      executionResult,
      worktreeChanges: changes,
    });
  } finally {
    if (registered) {
      await disposeDisposableWorktree({
        gitExecutable,
        repository: fixture.target.repository,
        repositoryRoot: fixture.target.repositoryRoot,
        worktree,
        worktreeRoot: fixture.executorWorktreeRoot,
      });
    }
  }

  await replayAttemptPatch({
    gitExecutable,
    attemptEvidenceDirectory: evidenceDirectory,
    evidenceRoot: fixture.evidenceRoot,
    repository: fixture.target.repository,
    repositoryRoot: fixture.target.repositoryRoot,
    replayWorktree: join(fixture.executorWorktreeRoot, `${attemptId}-replay`),
    replayWorktreeRoot: fixture.executorWorktreeRoot,
    recordedAt: "2026-07-19T00:01:00.000Z",
  });
  return evidenceDirectory;
}

async function createJudgeRegistration(fixture, checks) {
  const scriptsDirectory = join(fixture.controller.repository, "judges");
  const registrationsDirectory = join(fixture.controller.repository, "registrations");
  await mkdir(scriptsDirectory);
  await mkdir(registrationsDirectory);
  const registeredChecks = [];
  for (const check of checks) {
    const script = `judges/${check.id}.mjs`;
    const scriptBytes = Buffer.from(check.source, "utf8");
    await writeFile(join(fixture.controller.repository, script), scriptBytes);
    registeredChecks.push({
      id: check.id,
      script,
      script_sha256: sha256(scriptBytes),
      arguments: check.arguments ?? [],
      timeout_ms: check.timeoutMs ?? 2_000,
      max_stdout_bytes: check.maxStdoutBytes ?? 4_096,
      max_stderr_bytes: check.maxStderrBytes ?? 4_096,
      required: true,
    });
  }
  const registration = {
    schema_version: 1,
    kind: "precommitted-node-judge",
    judge_id: `judge-${checks.map((check) => check.id).join("-")}`,
    task_id: taskId,
    target_base_commit: fixture.baseCommit,
    runtime: {
      name: "node",
      version: process.versions.node,
      executable_sha256: await hashFileSha256(process.execPath),
    },
    checks: registeredChecks,
  };
  const registrationPath = `registrations/${taskId}.json`;
  const registrationBytes = Buffer.from(serializeCanonicalJson(registration), "utf8");
  await writeFile(join(fixture.controller.repository, registrationPath), registrationBytes);
  const judgeCommit = await commitAll(fixture.controller, "precommit deterministic judge");
  return {
    judgeCommit,
    registrationPath,
    registrationSha256: sha256(registrationBytes),
  };
}

async function createFixture(context, { attemptId, checks }) {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-judge-runner-"));
  context.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const targetRepositoryRoot = join(root, "target-repositories");
  const controllerRepositoryRoot = join(root, "controller-repositories");
  const controllerPrivateRoot = join(root, "controller-private");
  const assetsWorktreeRoot = join(controllerPrivateRoot, "judge-assets");
  const judgeWorktreeRoot = join(controllerPrivateRoot, "judge-targets");
  const lockRoot = join(controllerPrivateRoot, "locks");
  const executorWorktreeRoot = join(root, "executor-worktrees");
  const evidenceRoot = join(root, "evidence");
  for (const directory of [
    targetRepositoryRoot,
    controllerRepositoryRoot,
    controllerPrivateRoot,
    assetsWorktreeRoot,
    judgeWorktreeRoot,
    lockRoot,
    executorWorktreeRoot,
    evidenceRoot,
  ]) {
    await mkdir(directory);
  }
  const target = await initializeRepository(targetRepositoryRoot, "target");
  await writeFile(join(target.repository, "tracked.txt"), "baseline\n");
  const baseCommit = await commitAll(target, "target baseline");
  const controller = await initializeRepository(controllerRepositoryRoot, "controller");
  const fixture = {
    root,
    target,
    controller,
    baseCommit,
    controllerPrivateRoot,
    assetsWorktreeRoot,
    judgeWorktreeRoot,
    lockPath: join(lockRoot, "judge.lock"),
    executorWorktreeRoot,
    evidenceRoot,
  };
  fixture.attemptEvidenceDirectory = await createAttempt(fixture, attemptId);
  Object.assign(fixture, await createJudgeRegistration(fixture, checks));
  return fixture;
}

function judgeOptions(fixture, overrides = {}) {
  return {
    gitExecutable,
    attemptEvidenceDirectory: fixture.attemptEvidenceDirectory,
    evidenceRoot: fixture.evidenceRoot,
    targetRepository: fixture.target.repository,
    targetRepositoryRoot: fixture.target.repositoryRoot,
    controllerRepository: fixture.controller.repository,
    controllerRepositoryRoot: fixture.controller.repositoryRoot,
    controllerPrivateRoot: fixture.controllerPrivateRoot,
    assetsWorktreeRoot: fixture.assetsWorktreeRoot,
    judgeWorktreeRoot: fixture.judgeWorktreeRoot,
    lockPath: fixture.lockPath,
    judgeCommit: fixture.judgeCommit,
    registrationPath: fixture.registrationPath,
    registrationSha256: fixture.registrationSha256,
    recordedAt: "2026-07-19T00:02:00.000Z",
    ...overrides,
  };
}

function verifyOptions(fixture) {
  return {
    gitExecutable,
    attemptEvidenceDirectory: fixture.attemptEvidenceDirectory,
    evidenceRoot: fixture.evidenceRoot,
    targetRepository: fixture.target.repository,
    targetRepositoryRoot: fixture.target.repositoryRoot,
    controllerRepository: fixture.controller.repository,
    controllerRepositoryRoot: fixture.controller.repositoryRoot,
  };
}

async function assertMissing(path) {
  await rejects(stat(path), (error) => error.code === "ENOENT");
}

test("judge registration is closed, task-bound, and traversal-safe", () => {
  deepEqual(requirePortableJudgePath("judges/check.mjs", "script"), ["judges", "check.mjs"]);
  for (const path of [
    "../check.mjs",
    ".hidden/check.mjs",
    "judges\\check.mjs",
    "C:/check.mjs",
    "a//b",
  ]) {
    throws(() => requirePortableJudgePath(path, "script"), /portable|hidden|traversal/);
  }
  const baseCommit = "b".repeat(40);
  const registration = {
    schema_version: 1,
    kind: "precommitted-node-judge",
    judge_id: "judge-registration-test",
    task_id: taskId,
    target_base_commit: baseCommit,
    runtime: {
      name: "node",
      version: process.versions.node,
      executable_sha256: "c".repeat(64),
    },
    checks: [
      {
        id: "check",
        script: "judges/check.mjs",
        script_sha256: "d".repeat(64),
        arguments: [],
        timeout_ms: 1_000,
        max_stdout_bytes: 1_000,
        max_stderr_bytes: 1_000,
        required: true,
      },
    ],
  };
  validateJudgeRegistration(registration, taskId, baseCommit);
  const duplicate = structuredClone(registration);
  duplicate.checks.push(structuredClone(duplicate.checks[0]));
  throws(() => validateJudgeRegistration(duplicate, taskId, baseCommit), /duplicate judge check id/);
  const expanded = structuredClone(registration);
  expanded.uncommitted_override = true;
  throws(() => validateJudgeRegistration(expanded, taskId, baseCommit), /unexpected or missing fields/);
  throws(() => validateJudgeRegistration(registration, "OTHER-TASK", baseCommit), /task_id mismatch/);
});

test("precommitted checks accept only the captured patch and use a fresh worktree each time", async (context) => {
  const fixture = await createFixture(context, {
    attemptId: "JUDGE-PASS-R1",
    checks: [
      {
        id: "write-marker",
        source: [
          'import { readFileSync, writeFileSync } from "node:fs";',
          'if (!readFileSync("tracked.txt", "utf8").includes("fixed by executor")) process.exit(10);',
          'writeFileSync("judge-marker.txt", "first check mutation\\n");',
          'process.stdout.write("first passed\\n");',
          "",
        ].join("\n"),
      },
      {
        id: "assert-fresh",
        source: [
          'import { existsSync, readFileSync } from "node:fs";',
          'if (existsSync("judge-marker.txt")) process.exit(11);',
          'if (!readFileSync("tracked.txt", "utf8").includes("fixed by executor")) process.exit(12);',
          'process.stdout.write("second passed\\n");',
          "",
        ].join("\n"),
      },
    ],
  });

  let transientCleanupFailures = 0;
  const judged = await runPrecommittedJudge(
    judgeOptions(fixture, {
      dispose: async (options) => {
        if (options.worktree.includes("01-write-marker") && transientCleanupFailures < 2) {
          transientCleanupFailures += 1;
          throw new Error("transient fixture cleanup failure");
        }
        return await disposeDisposableWorktree(options);
      },
    }),
  );
  equal(transientCleanupFailures, 2);
  equal(judged.record.evidence_eligible, false);
  equal(judged.record.isolation.executor_read_barrier_enforced, false);
  equal(judged.record.acceptance.accepted_task, true);
  deepEqual(judged.record.checks.map((check) => check.outcome), ["passed", "passed"]);
  const verified = await verifyJudgeResult(verifyOptions(fixture));
  equal(verified.valid, true);
  equal(verified.accepted_task, true);
  deepEqual(await readdir(fixture.assetsWorktreeRoot), []);
  deepEqual(await readdir(fixture.judgeWorktreeRoot), []);
  await assertMissing(fixture.lockPath);

  await writeFile(fixture.lockPath, "held by fixture\n", { flag: "wx" });
  await rejects(runPrecommittedJudge(judgeOptions(fixture)), /lock is already held/);
  await unlink(fixture.lockPath);

  await rejects(runPrecommittedJudge(judgeOptions(fixture)), /must not already exist/);
  await assertMissing(fixture.lockPath);

  const judgeDirectory = join(fixture.attemptEvidenceDirectory, "judge");
  const stdoutPath = join(judgeDirectory, judged.record.checks[0].stdout.path);
  const stdoutBytes = await readFile(stdoutPath);
  await writeFile(stdoutPath, Buffer.concat([stdoutBytes, Buffer.from("tamper")]));
  await rejects(verifyJudgeResult(verifyOptions(fixture)), /byte count mismatch|hash mismatch/);
  await writeFile(stdoutPath, stdoutBytes);

  const incompleteRecord = structuredClone(judged.record);
  incompleteRecord.checks.pop();
  const incompleteBytes = Buffer.from(serializeCanonicalJson(incompleteRecord), "utf8");
  await writeFile(join(judgeDirectory, "judge.json"), incompleteBytes);
  await writeFile(
    join(judgeDirectory, "judge.sha256"),
    `${sha256(incompleteBytes)}  judge.json\n`,
  );
  await rejects(verifyJudgeResult(verifyOptions(fixture)), /every registered check exactly once/);

  await fixture.target.git(["fetch", "--quiet", fixture.controller.repository, fixture.judgeCommit]);
  await rejects(
    runPrecommittedJudge(judgeOptions(fixture)),
    /judge commit is reachable from the target repository object database/,
  );
});

test("failure, timeout, and output overflow are valid task rejections without fail-fast", async (context) => {
  const fixture = await createFixture(context, {
    attemptId: "JUDGE-REJECT-R1",
    checks: [
      {
        id: "failure",
        source: 'process.stderr.write("expected failure\\n");\nprocess.exit(7);\n',
      },
      {
        id: "timeout",
        source: "setInterval(() => {}, 1_000);\n",
        timeoutMs: 100,
      },
      {
        id: "overflow",
        source: 'process.stdout.write("x".repeat(2_048));\n',
        maxStdoutBytes: 64,
      },
    ],
  });

  const judged = await runPrecommittedJudge(judgeOptions(fixture));
  deepEqual(judged.record.checks.map((check) => check.outcome), [
    "failed",
    "timeout",
    "output_overflow",
  ]);
  equal(judged.record.infrastructure.valid, true);
  deepEqual(judged.record.infrastructure.errors, []);
  equal(judged.record.acceptance.required_checks_passed, false);
  equal(judged.record.acceptance.accepted_task, false);
  const verified = await verifyJudgeResult(verifyOptions(fixture));
  equal(verified.infrastructure_valid, true);
  equal(verified.accepted_task, false);
  deepEqual(await readdir(fixture.assetsWorktreeRoot), []);
  deepEqual(await readdir(fixture.judgeWorktreeRoot), []);
  await assertMissing(fixture.lockPath);
});

test("judge process infrastructure faults invalidate acceptance while preserving evidence", async (context) => {
  const fixture = await createFixture(context, {
    attemptId: "JUDGE-INFRA-R1",
    checks: [
      {
        id: "spawn",
        source: 'process.stdout.write("would pass\\n");\n',
      },
    ],
  });
  const judged = await runPrecommittedJudge(
    judgeOptions(fixture, {
      runProcess: async () => {
        throw new ProcessExecutionError("SPAWN_FAILED", "fixture spawn failure");
      },
    }),
  );
  equal(judged.record.checks[0].outcome, "infra_error");
  equal(judged.record.checks[0].error_code, "SPAWN_FAILED");
  equal(judged.record.infrastructure.valid, false);
  deepEqual(judged.record.infrastructure.errors, ["spawn:SPAWN_FAILED"]);
  equal(judged.record.acceptance.required_checks_passed, null);
  equal(judged.record.acceptance.accepted_task, null);
  const verified = await verifyJudgeResult(verifyOptions(fixture));
  equal(verified.infrastructure_valid, false);
  equal(verified.accepted_task, null);
  deepEqual(await readdir(fixture.assetsWorktreeRoot), []);
  deepEqual(await readdir(fixture.judgeWorktreeRoot), []);
  await assertMissing(fixture.lockPath);
});

test("judge v1 fails closed on isolation overclaims, probe faults, and persistent cleanup errors", async (context) => {
  const fixture = await createFixture(context, {
    attemptId: "JUDGE-BARRIER-R1",
    checks: [
      {
        id: "pass",
        source: 'process.stdout.write("pass\\n");\n',
      },
    ],
  });
  await rejects(
    runPrecommittedJudge(judgeOptions(fixture, { executorReadBarrierEnforced: true })),
    /plumbing-only until an executor read-barrier probe is implemented/,
  );
  await assertMissing(join(fixture.attemptEvidenceDirectory, "judge"));
  await assertMissing(fixture.lockPath);

  await rejects(
    runPrecommittedJudge(
      judgeOptions(fixture, {
        gitRunner: async (options) => {
          if (options.arguments.includes("--batch-check=%(objectname) %(objecttype)")) {
            throw new ProcessExecutionError("NONZERO_EXIT", "fixture reachability probe failure");
          }
          return await runBoundedProcess(options);
        },
      }),
    ),
    /fixture reachability probe failure/,
  );
  await assertMissing(join(fixture.attemptEvidenceDirectory, "judge"));

  await rejects(
    runPrecommittedJudge(
      judgeOptions(fixture, {
        dispose: async (options) => {
          if (options.worktree.includes("judge-targets")) {
            throw new Error("persistent fixture cleanup failure");
          }
          return await disposeDisposableWorktree(options);
        },
      }),
    ),
    /persistent fixture cleanup failure/,
  );
  await assertMissing(join(fixture.attemptEvidenceDirectory, "judge", "judge.json"));
  await assertMissing(fixture.lockPath);
  deepEqual(await readdir(fixture.assetsWorktreeRoot), []);
  equal((await readdir(fixture.judgeWorktreeRoot)).length, 1);
});
