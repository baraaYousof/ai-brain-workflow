import { createHash } from "node:crypto";
import { equal, match, rejects } from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runBoundedProcess } from "../../src/benchmark/bounded-process.mjs";
import {
  prepareAttemptEvidenceDirectory,
  serializeCanonicalJson,
  verifyAttemptEvidenceBundle,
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
  replayAttemptPatch,
  verifyPatchReplayRecord,
} from "../../src/benchmark/patch-replay.mjs";

const gitExecutable = "git";

async function initializeFixtureRepository(root) {
  const repositoryRoot = join(root, "repositories");
  const repository = join(repositoryRoot, "fixture-source");
  await mkdir(repositoryRoot);
  await mkdir(repository);
  await runBoundedProcess({
    executable: gitExecutable,
    arguments: ["init", "--quiet", repository],
    cwd: root,
    environment: createGitEnvironment(),
  });
  const git = (arguments_) =>
    runGitCommand({ gitExecutable, repository, arguments: arguments_ });
  await git(["config", "user.name", "AI Brain Fixture"]);
  await git(["config", "user.email", "fixture@local.invalid"]);
  await writeFile(join(repository, "tracked.txt"), "baseline\n");
  await git(["add", "--", "."]);
  await git(["commit", "--quiet", "-m", "fixture baseline"]);
  const baseCommit = (await git(["rev-parse", "--verify", "HEAD"])).stdout
    .toString("utf8")
    .trim();
  return { repositoryRoot, repository, baseCommit };
}

test("canonical JSON serialization is independent of object insertion order", () => {
  equal(
    serializeCanonicalJson({ z: 1, nested: { b: true, a: null }, a: 2 }),
    serializeCanonicalJson({ a: 2, nested: { a: null, b: true }, z: 1 }),
  );
  const hostileKey = JSON.parse('{"__proto__":{"polluted":true},"safe":1}');
  match(serializeCanonicalJson(hostileKey), /"__proto__"/);
  equal(Object.prototype.polluted, undefined);
});

test("disposable worktree changes become a hash-verifiable unjudged attempt bundle", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-attempt-evidence-"));
  const worktreeRoot = join(root, "worktrees");
  const evidenceRoot = join(root, "evidence");
  await mkdir(worktreeRoot);
  await mkdir(evidenceRoot);
  const fixture = await initializeFixtureRepository(root);
  const worktree = join(worktreeRoot, "attempt-001");
  const evidenceDirectory = join(evidenceRoot, "attempt-001");
  let worktreeRegistered = false;
  context.after(async () => {
    if (worktreeRegistered) {
      try {
        await disposeDisposableWorktree({
          gitExecutable,
          repository: fixture.repository,
          repositoryRoot: fixture.repositoryRoot,
          worktree,
          worktreeRoot,
        });
      } catch {
        // The temporary root cleanup remains bounded to this test directory.
      }
    }
    await rm(root, { recursive: true, force: true });
  });

  const provisioned = await provisionDisposableWorktree({
    gitExecutable,
    repository: fixture.repository,
    repositoryRoot: fixture.repositoryRoot,
    baseCommit: fixture.baseCommit,
    worktree,
    worktreeRoot,
  });
  worktreeRegistered = true;
  equal(provisioned.base_commit, fixture.baseCommit);
  await prepareAttemptEvidenceDirectory({ evidenceDirectory, evidenceRoot });

  await writeFile(join(worktree, "tracked.txt"), "baseline\ncommitted by executor\n");
  await runGitCommand({
    gitExecutable,
    repository: worktree,
    arguments: ["add", "--", "tracked.txt"],
  });
  await runGitCommand({
    gitExecutable,
    repository: worktree,
    arguments: ["commit", "--quiet", "-m", "executor-created commit"],
  });
  await writeFile(join(worktree, "untracked.txt"), "new untracked evidence\n");
  await writeFile(
    join(worktree, "binary.dat"),
    Buffer.from([0x00, 0xff, 0x10, 0x0a, 0x42, 0x00, 0x7f, 0x80]),
  );

  const rawBytes = Buffer.from(
    '{"type":"thread.started","thread_id":"fixture"}\n{"type":"turn.completed"}\n',
  );
  const rawPath = join(evidenceDirectory, "events.jsonl");
  await writeFile(rawPath, rawBytes, { flag: "wx" });
  const rawJsonl = {
    path: rawPath,
    bytes: rawBytes.length,
    sha256: createHash("sha256").update(rawBytes).digest("hex"),
  };

  const changes = await captureWorktreeChanges({
    gitExecutable,
    worktree,
    worktreeRoot,
    baseCommit: fixture.baseCommit,
    evidenceDirectory,
    evidenceRoot,
  });
  const patchText = await readFile(changes.patch.path, "utf8");
  match(patchText, /committed by executor/);
  match(patchText, /untracked\.txt/);
  match(patchText, /new untracked evidence/);
  match(patchText, /GIT binary patch/);
  equal(changes.head_commit === fixture.baseCommit, false);

  const executionResult = {
    status: "completed",
    exit_code: 0,
    signal: null,
    thread_id: "fixture",
    terminal_event: "turn.completed",
    event_count: 2,
    event_counts: { "thread.started": 1, "turn.completed": 1 },
    unknown_event_types: [],
    error_events: [],
    usage: {
      input_tokens: 100,
      cached_input_tokens: 20,
      output_tokens: 30,
      reasoning_output_tokens: 5,
    },
    usage_unknown_fields: [],
    usage_anomalies: [],
    duration_ms: 1_234,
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
    raw_jsonl: rawJsonl,
  };
  const written = await writeAttemptEvidenceBundle({
    evidenceDirectory,
    evidenceRoot,
    metadata: {
      attempt_id: "DC-01-A-R1",
      benchmark_id: "fixture-benchmark-v1",
      task_id: "DC-01",
      condition: "A",
      repetition: 1,
      base_commit: fixture.baseCommit,
      evidence_eligible: false,
      recorded_at: "2026-07-18T00:00:00.000Z",
    },
    executionResult,
    worktreeChanges: changes,
  });
  equal(written.bundle.acceptance.accepted_task, null);
  equal(written.bundle.acceptance.judge, null);

  const verified = await verifyAttemptEvidenceBundle({ evidenceDirectory, evidenceRoot });
  equal(verified.valid, true);
  equal(verified.attempt_id, "DC-01-A-R1");
  equal(verified.evidence_eligible, false);
  equal(verified.accepted_task, null);

  const replayWorktree = join(worktreeRoot, "replay-001");
  const replayed = await replayAttemptPatch({
    gitExecutable,
    attemptEvidenceDirectory: evidenceDirectory,
    evidenceRoot,
    repository: fixture.repository,
    repositoryRoot: fixture.repositoryRoot,
    replayWorktree,
    replayWorktreeRoot: worktreeRoot,
    recordedAt: "2026-07-18T00:01:00.000Z",
  });
  equal(replayed.record.patch_round_trip_identical, true);
  equal(replayed.record.replay_worktree_disposed, true);
  await rejects(stat(replayWorktree), (error) => error.code === "ENOENT");
  const replayVerification = await verifyPatchReplayRecord({
    attemptEvidenceDirectory: evidenceDirectory,
    evidenceRoot,
  });
  equal(replayVerification.valid, true);
  equal(replayVerification.patch_sha256, changes.patch.sha256);
  equal(replayVerification.accepted_task, null);

  await writeFile(changes.patch.path, "tamper\n", { flag: "a" });
  await rejects(
    verifyAttemptEvidenceBundle({ evidenceDirectory, evidenceRoot }),
    /byte count mismatch|hash mismatch/,
  );

  await disposeDisposableWorktree({
    gitExecutable,
    repository: fixture.repository,
    repositoryRoot: fixture.repositoryRoot,
    worktree,
    worktreeRoot,
  });
  worktreeRegistered = false;
  await rejects(stat(worktree), (error) => error.code === "ENOENT");
});
