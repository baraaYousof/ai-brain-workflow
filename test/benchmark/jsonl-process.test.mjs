import { createHash } from "node:crypto";
import { equal, match, rejects } from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runJsonlProcess } from "../../src/benchmark/jsonl-process.mjs";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(testDirectory, "fixtures", "fake-codex-jsonl.mjs");

test("JSONL process runner captures protocol, usage, stderr, raw bytes, and events", async (context) => {
  const seen = [];
  const evidenceDirectory = await mkdtemp(join(tmpdir(), "ai-brain-jsonl-"));
  const rawJsonlPath = join(evidenceDirectory, "events.jsonl");
  context.after(() => rm(evidenceDirectory, { recursive: true, force: true }));
  const result = await runJsonlProcess({
    executable: process.execPath,
    arguments: [fixture, "success"],
    cwd: testDirectory,
    stdinText: "hello",
    environment: process.env,
    timeoutMs: 5_000,
    rawJsonlPath,
    onEvent: (event) => seen.push(event.type),
  });

  equal(result.status, "completed");
  equal(result.usage.input_tokens, 100);
  equal(result.last_agent_message, "received:5");
  match(result.stderr, /fixture diagnostic/);
  equal(result.stderr_truncated, false);
  equal(seen.at(-1), "turn.completed");
  const raw = await readFile(rawJsonlPath);
  equal(result.raw_jsonl.bytes, raw.length);
  equal(result.raw_jsonl.sha256, createHash("sha256").update(raw).digest("hex"));
  equal(result.raw_jsonl.path, rawJsonlPath);
});

test("JSONL process runner preserves a valid failing error event", async () => {
  const result = await runJsonlProcess({
    executable: process.execPath,
    arguments: [fixture, "failed"],
    cwd: testDirectory,
    stdinText: "failure",
    environment: process.env,
    timeoutMs: 5_000,
  });
  equal(result.status, "failed");
  equal(result.exit_code, 2);
  equal(result.error_events.length, 1);
});

test("JSONL process runner aborts malformed streams and missing usage", async () => {
  for (const mode of ["malformed", "missing-usage"]) {
    await rejects(
      runJsonlProcess({
        executable: process.execPath,
        arguments: [fixture, mode],
        cwd: testDirectory,
        stdinText: mode,
        environment: process.env,
        timeoutMs: 5_000,
      }),
      (error) => ["MALFORMED_JSONL", "INVALID_USAGE"].includes(error.code),
    );
  }
});

test("JSONL process runner classifies empty and truncated streams as timed out", async () => {
  for (const mode of ["hang", "partial-hang"]) {
    const result = await runJsonlProcess({
      executable: process.execPath,
      arguments: [fixture, mode],
      cwd: testDirectory,
      stdinText: mode,
      environment: process.env,
      timeoutMs: 250,
    });
    equal(result.status, "timed_out");
  }
});

test("JSONL process runner has a bounded fallback when the primary terminator fails", async () => {
  const result = await runJsonlProcess({
    executable: process.execPath,
    arguments: [fixture, "hang"],
    cwd: testDirectory,
    stdinText: "forced",
    environment: process.env,
    timeoutMs: 50,
    terminationGraceMs: 100,
    terminate: () => {},
  });
  equal(result.status, "timed_out");
  equal(result.termination_forced, true);
});

test("JSONL process runner rejects a missing executable without hanging", async () => {
  await rejects(
    runJsonlProcess({
      executable: resolve(testDirectory, "fixtures", "missing-codex-executable"),
      cwd: testDirectory,
      stdinText: "missing",
      environment: process.env,
      timeoutMs: 1_000,
    }),
    (error) => error.code === "ENOENT",
  );
});
