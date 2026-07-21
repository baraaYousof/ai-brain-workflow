import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { CodexEventCollector, CodexProtocolError, JsonlDecoder } from "./codex-events.mjs";

function validateArgument(value, label) {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new TypeError(`${label} must be a NUL-free string`);
  }
}

export function terminateProcessTree(child, spawnProcess = spawn) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    try {
      const killer = spawnProcess("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        shell: false,
      });
      const fallback = () => {
        try {
          child.kill("SIGKILL");
        } catch {
          // The process may already have exited.
        }
      };
      killer.once("error", fallback);
      killer.once("close", (exitCode) => {
        if (exitCode !== 0) fallback();
      });
      killer.unref?.();
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process may already have exited.
      }
    }
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

export async function runJsonlProcess({
  executable,
  arguments: arguments_ = [],
  cwd,
  stdinText,
  environment,
  timeoutMs,
  maxStderrBytes = 1_000_000,
  maxStdoutBytes = 100_000_000,
  maxLineBytes = 2_000_000,
  maxEvents = 100_000,
  terminationGraceMs = 5_000,
  rawJsonlPath = null,
  onEvent = () => {},
  spawnProcess = spawn,
  terminate = terminateProcessTree,
  now = Date.now,
}) {
  validateArgument(executable, "executable");
  if (!Array.isArray(arguments_)) throw new TypeError("arguments must be an array");
  for (const [index, argument] of arguments_.entries()) {
    validateArgument(argument, `arguments[${index}]`);
  }
  validateArgument(cwd, "cwd");
  if (typeof stdinText !== "string") throw new TypeError("stdinText must be a string");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError("timeoutMs must be a positive integer");
  }
  if (!Number.isInteger(maxStderrBytes) || maxStderrBytes < 1) {
    throw new TypeError("maxStderrBytes must be a positive integer");
  }
  if (!Number.isInteger(maxStdoutBytes) || maxStdoutBytes < 1) {
    throw new TypeError("maxStdoutBytes must be a positive integer");
  }
  if (!Number.isInteger(terminationGraceMs) || terminationGraceMs < 1) {
    throw new TypeError("terminationGraceMs must be a positive integer");
  }
  if (rawJsonlPath !== null) validateArgument(rawJsonlPath, "rawJsonlPath");

  const collector = new CodexEventCollector({ maxEvents });
  let protocolError = null;
  let terminationReason = null;
  let terminationForced = false;
  let stderr = "";
  let stderrBytes = 0;
  let stderrTruncated = false;
  const stderrDecoder = new StringDecoder("utf8");
  let stderrFinalized = false;
  const stdoutHash = createHash("sha256");
  let stdoutBytes = 0;
  let rawFileDescriptor = null;
  let rawDigest = null;
  const startedAt = now();

  if (rawJsonlPath !== null) rawFileDescriptor = openSync(rawJsonlPath, "wx", 0o600);

  let child;
  try {
    child = spawnProcess(executable, arguments_, {
      cwd,
      env: environment,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
    });
  } catch (error) {
    if (rawFileDescriptor !== null) closeSync(rawFileDescriptor);
    throw error;
  }

  const finishRawCapture = () => {
    if (rawFileDescriptor !== null) {
      const descriptor = rawFileDescriptor;
      rawFileDescriptor = null;
      closeSync(descriptor);
    }
    if (rawDigest === null) rawDigest = stdoutHash.digest("hex");
    return {
      path: rawJsonlPath,
      bytes: stdoutBytes,
      sha256: rawDigest,
    };
  };
  const finishStderrCapture = () => {
    if (!stderrFinalized) {
      stderr += stderrDecoder.end();
      stderrFinalized = true;
    }
    return stderr;
  };

  let requestTermination = () => {};
  const failProtocol = (error) => {
    if (terminationReason === "timeout" || protocolError) return;
    protocolError =
      error instanceof CodexProtocolError
        ? error
        : new CodexProtocolError("EVENT_CALLBACK_FAILED", error.message, { cause: error });
    requestTermination("protocol");
  };

  const decoder = new JsonlDecoder({
    maxLineBytes,
    onLine(line, lineNumber) {
      try {
        const event = collector.acceptLine(line, lineNumber);
        if (event) onEvent(event, lineNumber);
      } catch (error) {
        failProtocol(error);
      }
    },
  });

  child.stdout.on("data", (chunk) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    try {
      stdoutHash.update(buffer);
      stdoutBytes += buffer.length;
      if (rawFileDescriptor !== null) writeSync(rawFileDescriptor, buffer);
      if (stdoutBytes > maxStdoutBytes) {
        throw new CodexProtocolError(
          "STDOUT_LIMIT",
          `Codex stdout exceeds ${maxStdoutBytes} bytes`,
        );
      }
      if (!protocolError && terminationReason !== "timeout") decoder.push(buffer);
    } catch (error) {
      failProtocol(error);
    }
  });
  child.stderr.on("data", (chunk) => {
    const remaining = maxStderrBytes - stderrBytes;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (remaining <= 0) {
      stderrTruncated = true;
      return;
    }
    const accepted = buffer.subarray(0, remaining);
    stderr += stderrDecoder.write(accepted);
    stderrBytes += accepted.length;
    if (accepted.length < buffer.length) stderrTruncated = true;
  });

  const result = await new Promise((resolveResult, rejectResult) => {
    let spawned = false;
    let settled = false;
    let terminationTimer = null;
    const settle = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(terminationTimer);
      callback();
    };
    const attachCapture = (summary) => ({
      ...summary,
      duration_ms: Math.max(0, now() - startedAt),
      stderr: finishStderrCapture(),
      stderr_truncated: stderrTruncated,
      raw_jsonl: finishRawCapture(),
      termination_forced: terminationForced,
    });
    const settleWithoutClose = () => {
      terminationForced = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Best effort after the process-tree terminator failed.
      }
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref?.();
      try {
        if (terminationReason === "timeout") {
          const result = attachCapture(
            collector.finalize({ exitCode: null, signal: null, timedOut: true }),
          );
          settle(() => resolveResult(result));
        } else {
          protocolError.terminationForced = true;
          protocolError.stderr = finishStderrCapture();
          protocolError.rawJsonl = finishRawCapture();
          settle(() => rejectResult(protocolError));
        }
      } catch (error) {
        settle(() => rejectResult(error));
      }
    };
    requestTermination = (reason) => {
      if (terminationReason === null) terminationReason = reason;
      try {
        terminate(child, spawnProcess);
      } catch (error) {
        if (!protocolError && reason !== "timeout") {
          protocolError = new CodexProtocolError("TERMINATION_FAILED", error.message, {
            cause: error,
          });
        }
      }
      if (terminationTimer === null) {
        terminationTimer = setTimeout(settleWithoutClose, terminationGraceMs);
      }
    };
    const timeout = setTimeout(() => {
      if (terminationReason === null) requestTermination("timeout");
    }, timeoutMs);

    child.once("spawn", () => {
      spawned = true;
      child.stdin.on("error", (error) => {
        if (error.code !== "EPIPE") failProtocol(error);
      });
      child.stdin.end(stdinText, "utf8");
    });
    child.once("error", (error) => {
      if (!spawned) {
        settle(() => {
          try {
            finishRawCapture();
          } catch {
            // Preserve the executable error as the primary failure.
          }
          rejectResult(error);
        });
      }
      else failProtocol(error);
    });
    child.once("close", (exitCode, signal) => {
      if (settled) return;
      try {
        if (!decoder.ended && !protocolError && terminationReason !== "timeout") decoder.end();
        if (protocolError) {
          protocolError.stderr = finishStderrCapture();
          protocolError.exitCode = exitCode;
          protocolError.rawJsonl = finishRawCapture();
          settle(() => rejectResult(protocolError));
          return;
        }
        const completedResult = attachCapture(
          collector.finalize({
            exitCode,
            signal,
            timedOut: terminationReason === "timeout",
          }),
        );
        settle(() => resolveResult(completedResult));
      } catch (error) {
        if (!settled) {
          try {
            error.stderr = finishStderrCapture();
            error.rawJsonl = finishRawCapture();
          } catch (captureError) {
            error.rawCaptureError = captureError.message;
          }
          settle(() => rejectResult(error));
        }
      }
    });
  });

  return result;
}
