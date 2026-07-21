import { createHash } from "node:crypto";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { hashFileSha256 } from "./codex-adapter.mjs";
import {
  prepareAttemptEvidenceDirectory,
  serializeCanonicalJson,
  verifyAttemptEvidenceBundle,
} from "./evidence-bundle.mjs";
import {
  disposeDisposableWorktree,
} from "./git-attempt.mjs";
import { materializeVerifiedAttemptPatch } from "./verified-patch-worktree.mjs";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;

function requireInside(root, candidate, label) {
  const relativePath = relative(root, candidate);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new TypeError(`${label} must remain inside ${root}`);
  }
}

function portable(path) {
  return path.replaceAll("\\", "/");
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

async function bundleArtifact(artifact, evidenceDirectory, label) {
  if (!artifact || typeof artifact !== "object" || !isAbsolute(artifact.path)) {
    throw new TypeError(`${label} must be an absolute artifact descriptor`);
  }
  const path = await realpath(artifact.path);
  requireInside(evidenceDirectory, path, label);
  const information = await stat(path);
  if (!information.isFile() || information.size !== artifact.bytes) {
    throw new Error(`${label} byte count differs after replay capture`);
  }
  const sha256 = await hashFileSha256(path);
  if (!SHA256_PATTERN.test(artifact.sha256) || sha256 !== artifact.sha256) {
    throw new Error(`${label} hash differs after replay capture`);
  }
  return {
    path: portable(relative(evidenceDirectory, path)),
    bytes: information.size,
    sha256,
  };
}

export async function replayAttemptPatch({
  gitExecutable = "git",
  attemptEvidenceDirectory,
  evidenceRoot,
  repository,
  repositoryRoot,
  replayWorktree,
  replayWorktreeRoot,
  recordedAt,
}) {
  const timestamp = canonicalTimestamp(recordedAt);
  const verifiedAttempt = await verifyAttemptEvidenceBundle({
    evidenceDirectory: attemptEvidenceDirectory,
    evidenceRoot,
  });
  const attemptDirectory = await realpath(attemptEvidenceDirectory);
  const replayDirectory = await prepareAttemptEvidenceDirectory({
    evidenceDirectory: resolve(attemptDirectory, "replay"),
    evidenceRoot,
  });
  requireInside(attemptDirectory, replayDirectory, "replay evidence directory");
  const baseCommit = verifiedAttempt.bundle.attempt.base_commit;
  let registered = false;
  let failure = null;
  let replayChanges;

  try {
    const materialized = await materializeVerifiedAttemptPatch({
      gitExecutable,
      verifiedAttempt,
      repository,
      repositoryRoot,
      worktree: replayWorktree,
      worktreeRoot: replayWorktreeRoot,
      evidenceDirectory: replayDirectory,
      evidenceRoot,
    });
    registered = true;
    replayChanges = materialized.changes;
    const reverifiedAttempt = await verifyAttemptEvidenceBundle({
      evidenceDirectory: attemptEvidenceDirectory,
      evidenceRoot,
    });
    if (reverifiedAttempt.manifest_sha256 !== verifiedAttempt.manifest_sha256) {
      throw new Error("attempt manifest changed during patch replay");
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (registered) {
      try {
        await disposeDisposableWorktree({
          gitExecutable,
          repository,
          repositoryRoot,
          worktree: replayWorktree,
          worktreeRoot: replayWorktreeRoot,
        });
      } catch (cleanupError) {
        if (failure) failure.cleanupError = cleanupError.message;
        else throw cleanupError;
      }
    }
  }

  const [status, patch] = await Promise.all([
    bundleArtifact(replayChanges.status, attemptDirectory, "replay status"),
    bundleArtifact(replayChanges.patch, attemptDirectory, "replay patch"),
  ]);
  const record = {
    schema_version: 1,
    kind: "attempt-patch-replay",
    attempt_id: verifiedAttempt.attempt_id,
    attempt_manifest_sha256: verifiedAttempt.manifest_sha256,
    base_commit: baseCommit,
    replay_head_commit: replayChanges.head_commit,
    patch_applied: true,
    patch_round_trip_identical: true,
    replay_worktree_disposed: true,
    recorded_at: timestamp,
    status,
    patch,
    acceptance: {
      accepted_task: null,
      judge: null,
      authority: "external-precommitted-judge-not-run",
    },
  };
  const bytes = Buffer.from(serializeCanonicalJson(record), "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const recordPath = resolve(attemptDirectory, "replay.json");
  const checksumPath = resolve(attemptDirectory, "replay.sha256");
  await writeFile(recordPath, bytes, { flag: "wx", mode: 0o600 });
  await writeFile(checksumPath, `${sha256}  replay.json\n`, { flag: "wx", mode: 0o600 });
  return {
    record,
    manifest: { path: recordPath, bytes: bytes.length, sha256 },
    checksum_path: checksumPath,
  };
}

export async function verifyPatchReplayRecord({ attemptEvidenceDirectory, evidenceRoot }) {
  const verifiedAttempt = await verifyAttemptEvidenceBundle({
    evidenceDirectory: attemptEvidenceDirectory,
    evidenceRoot,
  });
  const attemptDirectory = await realpath(attemptEvidenceDirectory);
  const recordPath = resolve(attemptDirectory, "replay.json");
  const checksumPath = resolve(attemptDirectory, "replay.sha256");
  const bytes = await readFile(recordPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if ((await readFile(checksumPath, "utf8")) !== `${sha256}  replay.json\n`) {
    throw new Error("replay.sha256 does not match replay.json");
  }
  const record = JSON.parse(bytes.toString("utf8"));
  if (serializeCanonicalJson(record) !== bytes.toString("utf8")) {
    throw new Error("replay.json is not in canonical form");
  }
  if (
    record.schema_version !== 1 ||
    record.kind !== "attempt-patch-replay" ||
    record.attempt_id !== verifiedAttempt.attempt_id ||
    record.attempt_manifest_sha256 !== verifiedAttempt.manifest_sha256 ||
    record.base_commit !== verifiedAttempt.bundle.attempt.base_commit ||
    record.replay_head_commit !== record.base_commit ||
    record.patch_applied !== true ||
    record.patch_round_trip_identical !== true ||
    record.replay_worktree_disposed !== true ||
    record.acceptance?.accepted_task !== null ||
    record.acceptance?.judge !== null
  ) {
    throw new Error("replay.json violates the unjudged patch-replay contract");
  }
  if (isAbsolute(record.status?.path ?? "") || isAbsolute(record.patch?.path ?? "")) {
    throw new Error("replay artifacts must use bundle-relative paths");
  }
  const [verifiedStatus, verifiedPatch] = await Promise.all([
    bundleArtifact(
      { ...record.status, path: resolve(attemptDirectory, record.status.path) },
      attemptDirectory,
      "replay status",
    ),
    bundleArtifact(
      { ...record.patch, path: resolve(attemptDirectory, record.patch.path) },
      attemptDirectory,
      "replay patch",
    ),
  ]);
  const replayPatchHash = verifiedPatch.sha256;
  if (
    replayPatchHash !== record.patch.sha256 ||
    record.patch.sha256 !== verifiedAttempt.bundle.worktree.patch.sha256
  ) {
    throw new Error("replay patch no longer matches the captured attempt patch");
  }
  return {
    valid: true,
    attempt_id: record.attempt_id,
    replay_manifest_sha256: sha256,
    patch_sha256: replayPatchHash,
    status_sha256: verifiedStatus.sha256,
    accepted_task: null,
  };
}
