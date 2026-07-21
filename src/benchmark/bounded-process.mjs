import { spawn } from "node:child_process";
import { terminateProcessTree } from "./jsonl-process.mjs";

function requirePositiveInteger(value, label) {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive integer`);
  }
}

function requireArgument(value, label) {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new TypeError(`${label} must be a NUL-free string`);
  }
}

export class ProcessExecutionError extends Error {
  constructor(code, message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "ProcessExecutionError";
    this.code = code;
    this.exitCode = details.exitCode ?? null;
    this.signal = details.signal ?? null;
    this.stdout = details.stdout ?? Buffer.alloc(0);
    this.stderr = details.stderr ?? Buffer.alloc(0);
  }
}

export async function runBoundedProcess({
  executable,
  arguments: arguments_ = [],
  cwd,
  environment = process.env,
  stdin = null,
  timeoutMs = 30_000,
  terminationGraceMs = 2_000,
  maxStdoutBytes = 100_000_000,
  maxStderrBytes = 10_000_000,
  allowNonZero = false,
  spawnProcess = spawn,
  terminate = terminateProcessTree,
}) {
  requireArgument(executable, "executable");
  requireArgument(cwd, "cwd");
  if (!Array.isArray(arguments_)) throw new TypeError("arguments must be an array");
  arguments_.forEach((argument, index) => requireArgument(argument, `arguments[${index}]`));
  if (stdin !== null && typeof stdin !== "string" && !Buffer.isBuffer(stdin)) {
    throw new TypeError("stdin must be a string, Buffer, or null");
  }
  requirePositiveInteger(timeoutMs, "timeoutMs");
  requirePositiveInteger(terminationGraceMs, "terminationGraceMs");
  requirePositiveInteger(maxStdoutBytes, "maxStdoutBytes");
  requirePositiveInteger(maxStderrBytes, "maxStderrBytes");

  const child = spawnProcess(executable, arguments_, {
    cwd,
    env: environment,
    stdio: [stdin === null ? "ignore" : "pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
  });

  return await new Promise((resolveResult, rejectResult) => {
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let abortError = null;
    let settled = false;
    let terminationTimer = null;

    const outputs = () => ({
      stdout: Buffer.concat(stdout, stdoutBytes),
      stderr: Buffer.concat(stderr, stderrBytes),
    });
    const settle = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(terminationTimer);
      callback();
    };
    const abort = (error) => {
      if (settled || abortError) return;
      abortError = error;
      try {
        terminate(child, spawnProcess);
      } catch {
        // The forced fallback remains authoritative.
      }
      terminationTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // The process may already have exited.
        }
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref?.();
        const captured = outputs();
        abortError.stdout = captured.stdout;
        abortError.stderr = captured.stderr;
        settle(() => rejectResult(abortError));
      }, terminationGraceMs);
    };
    const capture = (target, label, limit, getBytes, setBytes) => (chunk) => {
      if (abortError) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const total = getBytes() + buffer.length;
      if (total > limit) {
        abort(
          new ProcessExecutionError(
            `${label.toUpperCase()}_LIMIT`,
            `${label} exceeded ${limit} bytes`,
          ),
        );
        return;
      }
      target.push(buffer);
      setBytes(total);
    };

    const timeout = setTimeout(
      () => abort(new ProcessExecutionError("PROCESS_TIMEOUT", `process exceeded ${timeoutMs} ms`)),
      timeoutMs,
    );

    child.stdout.on(
      "data",
      capture(
        stdout,
        "stdout",
        maxStdoutBytes,
        () => stdoutBytes,
        (bytes) => {
          stdoutBytes = bytes;
        },
      ),
    );
    child.stderr.on(
      "data",
      capture(
        stderr,
        "stderr",
        maxStderrBytes,
        () => stderrBytes,
        (bytes) => {
          stderrBytes = bytes;
        },
      ),
    );
    child.stdout.once("error", (error) =>
      abort(new ProcessExecutionError("STDOUT_STREAM", error.message, { cause: error })),
    );
    child.stderr.once("error", (error) =>
      abort(new ProcessExecutionError("STDERR_STREAM", error.message, { cause: error })),
    );
    if (stdin !== null) {
      child.stdin.once("error", (error) => {
        if (error.code !== "EPIPE") {
          abort(new ProcessExecutionError("STDIN_STREAM", error.message, { cause: error }));
        }
      });
      child.stdin.end(stdin);
    }
    child.once("error", (error) => {
      const captured = outputs();
      const failure =
        abortError ??
        new ProcessExecutionError("SPAWN_FAILED", error.message, {
          cause: error,
          stdout: captured.stdout,
          stderr: captured.stderr,
        });
      settle(() => rejectResult(failure));
    });
    child.once("close", (exitCode, signal) => {
      if (settled) return;
      const captured = outputs();
      if (abortError) {
        abortError.exitCode = exitCode;
        abortError.signal = signal;
        abortError.stdout = captured.stdout;
        abortError.stderr = captured.stderr;
        settle(() => rejectResult(abortError));
        return;
      }
      if (!allowNonZero && exitCode !== 0) {
        settle(() =>
          rejectResult(
            new ProcessExecutionError(
              "NONZERO_EXIT",
              `process exited with ${String(exitCode)} signal ${String(signal)}`,
              { exitCode, signal, stdout: captured.stdout, stderr: captured.stderr },
            ),
          ),
        );
        return;
      }
      settle(() =>
        resolveResult({
          exit_code: exitCode,
          signal,
          stdout: captured.stdout,
          stderr: captured.stderr,
        }),
      );
    });
  });
}
