import {
  captureWorktreeChanges,
  disposeDisposableWorktree,
  provisionDisposableWorktree,
  runGitCommand,
} from "./git-attempt.mjs";

function requireVerifiedAttempt(value) {
  if (
    !value ||
    value.valid !== true ||
    typeof value.bundle?.attempt?.base_commit !== "string" ||
    typeof value.bundle?.worktree?.patch?.sha256 !== "string" ||
    typeof value.artifacts?.patch !== "string"
  ) {
    throw new TypeError("verifiedAttempt must be produced by verifyAttemptEvidenceBundle");
  }
}

export async function materializeVerifiedAttemptPatch({
  gitExecutable = "git",
  verifiedAttempt,
  repository,
  repositoryRoot,
  worktree,
  worktreeRoot,
  evidenceDirectory,
  evidenceRoot,
  runner,
  dispose = disposeDisposableWorktree,
}) {
  requireVerifiedAttempt(verifiedAttempt);
  const baseCommit = verifiedAttempt.bundle.attempt.base_commit;
  let registered = false;

  try {
    await provisionDisposableWorktree({
      gitExecutable,
      repository,
      repositoryRoot,
      baseCommit,
      worktree,
      worktreeRoot,
      runner,
    });
    registered = true;
    await runGitCommand({
      gitExecutable,
      repository: worktree,
      arguments: [
        "apply",
        "--index",
        "--binary",
        "--whitespace=nowarn",
        verifiedAttempt.artifacts.patch,
      ],
      runner,
      timeoutMs: 120_000,
    });
    const changes = await captureWorktreeChanges({
      gitExecutable,
      worktree,
      worktreeRoot,
      baseCommit,
      evidenceDirectory,
      evidenceRoot,
      runner,
    });
    if (
      changes.patch.bytes !== verifiedAttempt.bundle.worktree.patch.bytes ||
      changes.patch.sha256 !== verifiedAttempt.bundle.worktree.patch.sha256
    ) {
      throw new Error("materialized worktree diff is not byte-identical to the captured attempt patch");
    }
    if (changes.head_commit !== baseCommit) {
      throw new Error("materialized worktree HEAD moved away from the registered base commit");
    }
    return { base_commit: baseCommit, changes };
  } catch (error) {
    if (registered) {
      try {
        await dispose({
          gitExecutable,
          repository,
          repositoryRoot,
          worktree,
          worktreeRoot,
          runner,
        });
      } catch (cleanupError) {
        error.cleanupError = cleanupError.message;
      }
    }
    throw error;
  }
}
