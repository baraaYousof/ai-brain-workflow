import { equal, rejects } from "node:assert/strict";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ProcessExecutionError, runBoundedProcess } from "../../src/benchmark/bounded-process.mjs";

const testDirectory = dirname(fileURLToPath(import.meta.url));

test("bounded process preserves stdout, stderr, and nonzero exit evidence", async () => {
  const result = await runBoundedProcess({
    executable: process.execPath,
    arguments: ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exitCode=7"],
    cwd: testDirectory,
    allowNonZero: true,
  });
  equal(result.exit_code, 7);
  equal(result.stdout.toString("utf8"), "out");
  equal(result.stderr.toString("utf8"), "err");

  await rejects(
    runBoundedProcess({
      executable: process.execPath,
      arguments: ["-e", "process.stderr.write('failure'); process.exitCode=9"],
      cwd: testDirectory,
    }),
    (error) =>
      error instanceof ProcessExecutionError &&
      error.code === "NONZERO_EXIT" &&
      error.exitCode === 9 &&
      error.stderr.toString("utf8") === "failure",
  );
});

test("bounded process settles after timeout even when the primary terminator does nothing", async () => {
  await rejects(
    runBoundedProcess({
      executable: process.execPath,
      arguments: ["-e", "setInterval(() => {}, 1000)"],
      cwd: testDirectory,
      timeoutMs: 50,
      terminationGraceMs: 100,
      terminate: () => {},
    }),
    (error) => error instanceof ProcessExecutionError && error.code === "PROCESS_TIMEOUT",
  );
});

test("bounded process enforces independent stdout and stderr byte limits", async () => {
  for (const stream of ["stdout", "stderr"]) {
    await rejects(
      runBoundedProcess({
        executable: process.execPath,
        arguments: ["-e", `process.${stream}.write('0123456789')`],
        cwd: testDirectory,
        maxStdoutBytes: stream === "stdout" ? 5 : 100,
        maxStderrBytes: stream === "stderr" ? 5 : 100,
      }),
      (error) =>
        error instanceof ProcessExecutionError && error.code === `${stream.toUpperCase()}_LIMIT`,
    );
  }
});
