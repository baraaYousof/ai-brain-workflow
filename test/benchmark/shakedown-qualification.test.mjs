import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";

import { serializeCanonicalJson } from "../../src/benchmark/evidence-bundle.mjs";
import {
  parseShakedownQualificationArguments,
  shakedownQualificationCliError,
  ShakedownQualificationCliError,
} from "../../src/benchmark/shakedown-qualification-cli.mjs";
import {
  inspectPatchBytes,
  loadVerifiedShakedownPackage,
  sha256Bytes,
} from "../../src/benchmark/shakedown-qualification-policy.mjs";
import {
  qualifyShakedownJudge,
  verifyShakedownQualification,
} from "../../src/benchmark/shakedown-qualification.mjs";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../..");

function git(repository, arguments_) {
  return execFileSync(
    "git",
    [
      "-c",
      "color.ui=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.longpaths=true",
      "-C",
      repository,
      ...arguments_,
    ],
    { encoding: null, windowsHide: true },
  );
}

async function writeCanonical(path, value) {
  const bytes = Buffer.from(serializeCanonicalJson(value), "utf8");
  await writeFile(path, bytes);
  return sha256Bytes(bytes);
}

async function createPatch(targetRepository, value) {
  await writeFile(resolve(targetRepository, "value.txt"), `${value}\n`, "utf8");
  const bytes = git(targetRepository, [
    "diff",
    "--binary",
    "--full-index",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "HEAD",
    "--",
    "value.txt",
  ]);
  await writeFile(resolve(targetRepository, "value.txt"), "bad\n", "utf8");
  return bytes;
}

async function createSyntheticFixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), "ai-brain-shakedown-"));
  t.after(async () => await rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const targetRepository = resolve(root, "target");
  const publicRoot = resolve(root, "benchmark", "shakedown");
  const taskRoot = resolve(publicRoot, "tasks", "TEST-01");
  await mkdir(targetRepository, { recursive: true });
  await mkdir(resolve(root, "benchmark"), { recursive: true });
  await mkdir(taskRoot, { recursive: true });
  execFileSync(
    "git",
    ["init", "--quiet", "--initial-branch=main", "--object-format=sha1", targetRepository],
    { windowsHide: true },
  );
  git(targetRepository, ["config", "core.autocrlf", "false"]);
  await writeFile(resolve(targetRepository, "value.txt"), "bad\n", "utf8");
  git(targetRepository, ["add", "--", "value.txt"]);
  git(targetRepository, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@local.invalid",
    "commit",
    "--quiet",
    "-m",
    "fixture base",
  ]);
  const baseCommit = git(targetRepository, ["rev-parse", "HEAD"]).toString("utf8").trim();
  const referencePatch = await createPatch(targetRepository, "good");
  const cheatPatch = await createPatch(targetRepository, "almost-good");
  await writeFile(resolve(taskRoot, "reference.patch"), referencePatch);
  await mkdir(resolve(taskRoot, "cheats"));
  await writeFile(resolve(taskRoot, "cheats", "almost.patch"), cheatPatch);
  await mkdir(resolve(taskRoot, "judge"));
  const judgeBytes = Buffer.from(
    `import { readFile } from "node:fs/promises";\n` +
      `const passed = (await readFile("value.txt", "utf8")) === "good\\n";\n` +
      `process.stdout.write(JSON.stringify({schema_version:1,kind:"test-shakedown-result",task_id:"TEST-01",passed,scenarios:[{id:"value-contract",passed,error_code:passed?null:"VALUE_MISMATCH"}]}) + "\\n");\n` +
      `process.exitCode = passed ? 0 : 1;\n`,
    "utf8",
  );
  await writeFile(resolve(taskRoot, "judge", "judge.mjs"), judgeBytes);
  const task = {
    allowed_paths: ["value.txt"],
    cheats: [
      {
        expected: "rejected",
        id: "almost",
        intended_catchers: ["value-contract"],
        patch: "cheats/almost.patch",
        patch_sha256: sha256Bytes(cheatPatch),
        post_apply: [{ path: "value.txt", sha256: sha256Bytes(Buffer.from("almost-good\n")) }],
      },
    ],
    claim_scope: "judge-qualification-only",
    judge: {
      id: "test-01-v1",
      max_stderr_bytes: 65_536,
      max_stdout_bytes: 65_536,
      result_kind: "test-shakedown-result",
      scenario_ids: ["value-contract"],
      script: "judge/judge.mjs",
      script_sha256: sha256Bytes(judgeBytes),
      timeout_ms: 10_000,
    },
    kind: "public-shakedown-judge-package",
    matrix: { base: "rejected", cheats: "rejected", reference: "passed" },
    reference: {
      expected: "passed",
      patch: "reference.patch",
      patch_sha256: sha256Bytes(referencePatch),
      post_apply: [{ path: "value.txt", sha256: sha256Bytes(Buffer.from("good\n")) }],
    },
    schema_version: 1,
    setup: [],
    target: { base_commit: baseCommit, repository: "local-test-fixture", version: "1" },
    task_id: "TEST-01",
    visibility: "public-calibration",
  };
  const taskSha256 = await writeCanonical(resolve(taskRoot, "task.json"), task);
  const indexSha256 = await writeCanonical(resolve(publicRoot, "index.json"), {
    claim_scope: "judge-qualification-only",
    kind: "public-shakedown-qualification-index",
    schema_version: 1,
    tasks: [
      {
        package: "tasks/TEST-01/task.json",
        package_sha256: taskSha256,
        task_id: "TEST-01",
      },
    ],
  });
  const attributes = Buffer.from("benchmark/shakedown/** -text\n", "utf8");
  await writeFile(resolve(root, ".gitattributes"), attributes);
  await writeCanonical(resolve(root, "benchmark", "manifest.json"), { fixture: true });
  await writeCanonical(resolve(publicRoot, "registration.json"), {
    assets: [{ path: ".gitattributes", sha256: sha256Bytes(attributes) }],
    claim_scope: "judge-qualification-only",
    controller_recipe: {
      author_date: "2026-07-19T00:00:00.000Z",
      author_email: "qualification@local.invalid",
      author_name: "Qualification Fixture",
      commit_message: "qualification: fixture judge",
      object_format: "sha1",
      recipe_version: 1,
    },
    kind: "shakedown-qualifier-registration",
    public_index: { path: "benchmark/shakedown/index.json", sha256: indexSha256 },
    schema_version: 1,
  });
  assert.equal(git(targetRepository, ["status", "--porcelain"]).length, 0);
  return { publicRoot, root, targetRepository };
}

test("the checked-in DC-02 package is canonical, hash-closed, and adversarial", async () => {
  const loaded = await loadVerifiedShakedownPackage({
    publicRoot: resolve(REPOSITORY_ROOT, "benchmark", "shakedown"),
    taskId: "DC-02",
  });
  assert.equal(loaded.package.task_id, "DC-02");
  assert.equal(loaded.reference.definition.expected, "passed");
  assert.deepEqual(
    loaded.cheats.map((cheat) => cheat.id),
    ["always-indent-2", "crlf-and-tabs", "stale-generated-validator"],
  );
  assert.equal(loaded.index.tasks[0].package_sha256, loaded.package_sha256);
});

test("patch inspection rejects byte drift and unsafe topology", () => {
  const valid = Buffer.from("diff --git a/value.txt b/value.txt\n--- a/value.txt\n+++ b/value.txt\n@@ -1 +1 @@\n-bad\n+good\n");
  assert.deepEqual(inspectPatchBytes(valid, "valid patch").paths, ["value.txt"]);
  assert.throws(
    () => inspectPatchBytes(Buffer.from(valid.toString("utf8").replaceAll("\n", "\r\n")), "CRLF patch"),
    /LF-terminated/u,
  );
  assert.throws(
    () => inspectPatchBytes(Buffer.from("diff --git a/old b/new\n"), "cross-path patch"),
    /ambiguous/u,
  );
  assert.throws(
    () => inspectPatchBytes(Buffer.from("diff --git a/.git/config b/.git/config\n"), "protected patch"),
    /protected/u,
  );
});

test("qualification CLI parsing is strict and errors stay non-authoritative", () => {
  assert.deepEqual(
    parseShakedownQualificationArguments([
      "qualify",
      "--task",
      "DC-02",
      "--target-repo",
      "target",
      "--derived-root=derived",
    ]),
    {
      command: "qualify",
      derivedRoot: "derived",
      gitExecutable: undefined,
      recordDirectory: undefined,
      targetRepository: "target",
      taskId: "DC-02",
    },
  );
  assert.throws(
    () => parseShakedownQualificationArguments(["verify", "--task", "DC-02", "--target-repo", "target"]),
    /requires --record/u,
  );
  const error = shakedownQualificationCliError(
    new ShakedownQualificationCliError("INVALID_ARGUMENT", "bad option"),
  );
  assert.equal(error.evidence_eligible, false);
  assert.equal(error.acceptance_effect, null);
  assert.equal(error.error.code, "INVALID_ARGUMENT");
});

test("synthetic qualification is create-only, reproducible, verified, and non-evidence", async (t) => {
  const fixture = await createSyntheticFixture(t);
  const common = {
    publicRoot: fixture.publicRoot,
    repoRoot: fixture.root,
    targetRepository: fixture.targetRepository,
    taskId: "TEST-01",
  };
  const first = await qualifyShakedownJudge({ ...common, derivedRoot: resolve(fixture.root, "derived-a") });
  const second = await qualifyShakedownJudge({ ...common, derivedRoot: resolve(fixture.root, "derived-b") });
  assert.equal(first.created, true);
  assert.equal(second.created, true);
  assert.equal(first.controller_commit, second.controller_commit);
  assert.equal(first.record_sha256, second.record_sha256);
  const repeated = await qualifyShakedownJudge({
    ...common,
    derivedRoot: resolve(fixture.root, "derived-a"),
  });
  assert.equal(repeated.created, false);
  assert.equal(repeated.record_sha256, first.record_sha256);
  const verified = await verifyShakedownQualification({
    ...common,
    recordDirectory: first.record_directory,
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.evidence_eligible, false);
  assert.equal(verified.acceptance_effect, null);
  const record = JSON.parse(
    await readFile(resolve(first.record_directory, "qualification.json"), "utf8"),
  );
  assert.equal(record.attempt_id, null);
  assert.equal(record.benchmark_manifest_mutated, false);
  assert.deepEqual(
    record.variants.map(({ id, outcome }) => [id, outcome]),
    [
      ["base", "rejected"],
      ["reference", "passed"],
      ["almost", "rejected"],
    ],
  );
  assert.equal(git(fixture.targetRepository, ["worktree", "list", "--porcelain"]).toString("utf8").match(/^worktree /gmu)?.length, 1);
});
