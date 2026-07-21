import { deepEqual, equal, ok, rejects, throws } from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildCodexExecArguments,
  createCodexEnvironment,
  hashFileSha256,
  parseCodexVersion,
  runCodexExec,
} from "../../src/benchmark/codex-adapter.mjs";

test("Codex argv places approval before exec and reads the prompt from stdin", () => {
  const worktree = resolve("D:/fixture/worktree");
  const schema = resolve("D:/fixture/schema.json");
  const arguments_ = buildCodexExecArguments({
    worktree,
    model: "model-fixture",
    reasoningEffort: "high",
    outputSchema: schema,
  });

  const execIndex = arguments_.indexOf("exec");
  ok(arguments_.indexOf("--ask-for-approval") < execIndex);
  ok(arguments_.indexOf("--sandbox") < execIndex);
  ok(arguments_.indexOf("--cd") < execIndex);
  ok(arguments_.indexOf("--output-schema") > execIndex);
  ok(arguments_.indexOf("--ignore-user-config") > execIndex);
  ok(arguments_.indexOf("--ignore-rules") > execIndex);
  equal(arguments_.at(-1), "-");
  equal(arguments_.includes("danger-full-access"), false);
  throws(
    () =>
      buildCodexExecArguments({
        worktree,
        model: "model-fixture",
        reasoningEffort: "invented",
      }),
    /reasoningEffort/,
  );
});

test("Codex environment removes ambient credential variables but retains local auth roots", () => {
  const environment = createCodexEnvironment({
    Path: "fixture-path",
    USERPROFILE: "fixture-home",
    OPENAI_API_KEY: "must-not-pass",
    CODEX_API_KEY: "must-not-pass",
    CODEX_ACCESS_TOKEN: "must-not-pass",
    AWS_SECRET_ACCESS_KEY: "must-not-pass",
  });
  deepEqual(environment, {
    Path: "fixture-path",
    USERPROFILE: "fixture-home",
    NO_COLOR: "1",
    CODEX_CI: "1",
  });
});

test("Codex version parser accepts only the pinned CLI format", () => {
  equal(parseCodexVersion("codex-cli 0.144.6\n"), "0.144.6");
  throws(() => parseCodexVersion("Codex latest"), /Unexpected Codex version output/);
});

test("Codex adapter resolves paths, hashes but does not expose the prompt, and delegates", async (context) => {
  const worktree = await mkdtemp(join(tmpdir(), "ai-brain-codex-adapter-"));
  const schema = join(worktree, "result.schema.json");
  const rawJsonlPath = join(worktree, "events.jsonl");
  const executableSha256 = "a".repeat(64);
  const schemaSha256 = "b".repeat(64);
  await writeFile(schema, "{}\n");
  equal(
    await hashFileSha256(schema),
    createHash("sha256").update("{}\n").digest("hex"),
  );
  context.after(async () => {
    ok(resolve(worktree).startsWith(resolve(tmpdir())));
    await rm(worktree, { recursive: true, force: true });
  });

  let received;
  const result = await runCodexExec({
    prompt: "secret task prompt",
    worktree,
    worktreeRoot: worktree,
    model: "model-fixture",
    reasoningEffort: "medium",
    outputSchema: schema,
    outputSchemaRoot: worktree,
    rawJsonlPath,
    evidenceRoot: worktree,
    expectedCliVersion: "0.144.6",
    expectedCliBinarySha256: executableSha256,
    expectedOutputSchemaSha256: schemaSha256,
    timeoutMs: 1_000,
    executable: process.execPath,
    environmentSource: { Path: "fixture-path", USERPROFILE: "fixture-home" },
    versionRunner: async () => ({ version: "0.144.6", stdout: "codex-cli 0.144.6" }),
    fileHasher: async (path) => (path.endsWith("result.schema.json") ? schemaSha256 : executableSha256),
    runner: async (options) => {
      received = options;
      return {
        status: "completed",
        usage: { input_tokens: 1 },
        last_agent_message: JSON.stringify({
          status: "completed",
          summary: "Fixture complete.",
          changes: [],
          checks: [],
          risks: [],
        }),
      };
    },
  });

  equal(received.stdinText, "secret task prompt");
  equal(received.arguments.includes("secret task prompt"), false);
  equal(result.invocation.arguments.includes("secret task prompt"), false);
  equal(result.invocation.prompt_sha256.length, 64);
  equal(result.invocation.output_schema_sha256, schemaSha256);
  equal(result.invocation.codex_cli_version_observed, "0.144.6");
  equal(result.invocation.codex_cli_binary_sha256_observed, executableSha256);
  equal(result.executor_result.valid, true);
  equal(received.rawJsonlPath, rawJsonlPath);
  deepEqual(result.invocation.environment_keys, ["CODEX_CI", "NO_COLOR", "Path", "USERPROFILE"]);
});

test("Codex adapter rejects version drift and paths outside declared roots", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-codex-root-"));
  const outside = await mkdtemp(join(tmpdir(), "ai-brain-codex-outside-"));
  const schema = join(root, "result.schema.json");
  await writeFile(schema, "{}\n");
  context.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  const base = {
    prompt: "fixture",
    worktree: root,
    worktreeRoot: root,
    model: "model-fixture",
    reasoningEffort: "medium",
    outputSchema: schema,
    outputSchemaRoot: root,
    rawJsonlPath: join(root, "events.jsonl"),
    evidenceRoot: root,
    expectedCliVersion: "0.144.6",
    expectedCliBinarySha256: "a".repeat(64),
    expectedOutputSchemaSha256: "a".repeat(64),
    timeoutMs: 1_000,
    executable: process.execPath,
    fileHasher: async () => "a".repeat(64),
    runner: async () => ({ status: "completed", last_agent_message: null }),
  };

  await rejects(
    runCodexExec({
      ...base,
      versionRunner: async () => ({ version: "0.145.0", stdout: "codex-cli 0.145.0" }),
    }),
    /version mismatch/,
  );
  await rejects(
    runCodexExec({
      ...base,
      worktree: outside,
      versionRunner: async () => ({ version: "0.144.6", stdout: "codex-cli 0.144.6" }),
    }),
    /must remain inside/,
  );
  await rejects(
    runCodexExec({
      ...base,
      versionRunner: async () => ({ version: "0.144.6", stdout: "codex-cli 0.144.6" }),
      fileHasher: async (path) =>
        path.endsWith("result.schema.json") ? "b".repeat(64) : "a".repeat(64),
    }),
    /output schema hash mismatch/,
  );
});
