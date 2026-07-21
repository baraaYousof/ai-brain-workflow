import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { validateExecutorResultText } from "./executor-result.mjs";
import { runJsonlProcess, terminateProcessTree } from "./jsonl-process.mjs";

const ENVIRONMENT_ALLOWLIST = new Set([
  "APPDATA",
  "CODEX_HOME",
  "COMSPEC",
  "HOME",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "NUMBER_OF_PROCESSORS",
  "PATH",
  "PATHEXT",
  "PROCESSOR_ARCHITECTURE",
  "PROGRAMDATA",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "WINDIR",
]);

const REASONING_EFFORTS = new Set(["minimal", "low", "medium", "high", "xhigh"]);
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

export function createCodexEnvironment(source = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (ENVIRONMENT_ALLOWLIST.has(key.toUpperCase())) environment[key] = value;
  }
  environment.NO_COLOR = "1";
  environment.CODEX_CI = "1";
  return environment;
}

function requireNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim() === "" || value.includes("\0")) {
    throw new TypeError(`${label} must be a non-empty NUL-free string`);
  }
}

function requireAbsolutePath(value, label) {
  requireNonEmptyString(value, label);
  if (!isAbsolute(value)) throw new TypeError(`${label} must be absolute`);
}

export function buildCodexExecArguments({
  worktree,
  model,
  reasoningEffort,
  outputSchema = null,
  sandbox = "workspace-write",
}) {
  requireAbsolutePath(worktree, "worktree");
  requireNonEmptyString(model, "model");
  if (!REASONING_EFFORTS.has(reasoningEffort)) {
    throw new TypeError(`reasoningEffort must be one of ${Array.from(REASONING_EFFORTS).join(", ")}`);
  }
  if (!new Set(["read-only", "workspace-write"]).has(sandbox)) {
    throw new TypeError("benchmark sandbox must be read-only or workspace-write");
  }
  if (outputSchema !== null) requireAbsolutePath(outputSchema, "outputSchema");

  const arguments_ = [
    "--ask-for-approval",
    "never",
    "--model",
    model,
    "--sandbox",
    sandbox,
    "--cd",
    worktree,
    "--strict-config",
    "--config",
    `model_reasoning_effort=${JSON.stringify(reasoningEffort)}`,
    "exec",
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
  ];
  if (outputSchema) arguments_.push("--output-schema", outputSchema);
  arguments_.push("-");
  return arguments_;
}

async function requireDirectory(path, label) {
  requireAbsolutePath(path, label);
  const resolved = await realpath(resolve(path));
  if (!(await stat(resolved)).isDirectory()) throw new TypeError(`${label} must be a directory`);
  return resolved;
}

async function requireFile(path, label) {
  requireAbsolutePath(path, label);
  const resolved = await realpath(resolve(path));
  if (!(await stat(resolved)).isFile()) throw new TypeError(`${label} must be a file`);
  return resolved;
}

function requireInside(root, candidate, label) {
  const relativePath = relative(root, candidate);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new TypeError(`${label} must remain inside ${root}`);
  }
}

async function requireContainedDirectory(path, root, label) {
  const resolvedRoot = await requireDirectory(root, `${label} root`);
  const resolvedPath = await requireDirectory(path, label);
  requireInside(resolvedRoot, resolvedPath, label);
  return { path: resolvedPath, root: resolvedRoot };
}

async function requireContainedFile(path, root, label) {
  const resolvedRoot = await requireDirectory(root, `${label} root`);
  const resolvedPath = await requireFile(path, label);
  requireInside(resolvedRoot, resolvedPath, label);
  return { path: resolvedPath, root: resolvedRoot };
}

async function requireNewContainedFile(path, root, label) {
  requireAbsolutePath(path, label);
  const resolvedRoot = await requireDirectory(root, `${label} root`);
  const resolvedParent = await requireDirectory(dirname(resolve(path)), `${label} parent`);
  const resolvedPath = resolve(resolvedParent, basename(path));
  requireInside(resolvedRoot, resolvedPath, label);
  try {
    await stat(resolvedPath);
  } catch (error) {
    if (error.code === "ENOENT") return { path: resolvedPath, root: resolvedRoot };
    throw error;
  }
  throw new TypeError(`${label} must not already exist`);
}

export function parseCodexVersion(stdout) {
  const match = stdout.trim().match(/^codex-cli\s+(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/);
  if (!match) throw new Error(`Unexpected Codex version output: ${JSON.stringify(stdout.trim())}`);
  return match[1];
}

export async function readCodexCliVersion({
  executable,
  cwd,
  environment,
  timeoutMs = 10_000,
  terminationGraceMs = 2_000,
  maxOutputBytes = 65_536,
  spawnProcess = spawn,
  terminate = terminateProcessTree,
}) {
  requireAbsolutePath(executable, "executable");
  requireAbsolutePath(cwd, "cwd");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError("version timeoutMs must be a positive integer");
  }
  if (!Number.isInteger(terminationGraceMs) || terminationGraceMs < 1) {
    throw new TypeError("version terminationGraceMs must be a positive integer");
  }
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1) {
    throw new TypeError("version maxOutputBytes must be a positive integer");
  }

  const child = spawnProcess(executable, ["--version"], {
    cwd,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
  });

  return await new Promise((resolveVersion, rejectVersion) => {
    const stdout = [];
    const stderr = [];
    let outputBytes = 0;
    let settled = false;
    let terminationTimer = null;
    let abortError = null;
    const settle = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(terminationTimer);
      callback();
    };
    const abort = (error) => {
      if (abortError || settled) return;
      abortError = error;
      try {
        terminate(child, spawnProcess);
      } catch {
        // The forced fallback below remains authoritative.
      }
      terminationTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Best effort after process-tree termination failed.
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref?.();
        settle(() => rejectVersion(abortError));
      }, terminationGraceMs);
    };
    const capture = (target) => (chunk) => {
      if (abortError) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      outputBytes += buffer.length;
      if (outputBytes > maxOutputBytes) {
        abort(new Error("Codex version output exceeded its byte limit"));
        return;
      }
      target.push(buffer);
    };
    const timeout = setTimeout(() => {
      abort(new Error("Codex version check exceeded its timeout"));
    }, timeoutMs);

    child.stdout.on("data", capture(stdout));
    child.stderr.on("data", capture(stderr));
    child.once("error", (error) => settle(() => rejectVersion(abortError ?? error)));
    child.once("close", (exitCode, signal) => {
      if (settled) return;
      if (abortError) {
        settle(() => rejectVersion(abortError));
        return;
      }
      const stdoutText = Buffer.concat(stdout).toString("utf8");
      const stderrText = Buffer.concat(stderr).toString("utf8");
      if (exitCode !== 0) {
        settle(() =>
          rejectVersion(
            new Error(
              `Codex version check failed with exit ${String(exitCode)} signal ${String(signal)}: ${stderrText.trim()}`,
            ),
          ),
        );
        return;
      }
      try {
        const version = parseCodexVersion(stdoutText);
        settle(() => resolveVersion({ version, stdout: stdoutText.trim(), stderr: stderrText }));
      } catch (error) {
        settle(() => rejectVersion(error));
      }
    });
  });
}

export async function hashFileSha256(path) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}

export async function runCodexExec({
  prompt,
  worktree,
  worktreeRoot,
  model,
  reasoningEffort,
  outputSchema,
  outputSchemaRoot,
  rawJsonlPath,
  evidenceRoot,
  expectedCliVersion,
  expectedCliBinarySha256,
  expectedOutputSchemaSha256,
  timeoutMs,
  executable,
  sandbox = "workspace-write",
  environmentSource = process.env,
  onEvent,
  runner = runJsonlProcess,
  versionRunner = readCodexCliVersion,
  fileHasher = hashFileSha256,
}) {
  requireNonEmptyString(prompt, "prompt");
  if (Buffer.byteLength(prompt, "utf8") > 2_000_000) {
    throw new TypeError("prompt exceeds the 2,000,000 byte harness limit");
  }
  requireAbsolutePath(executable, "executable");
  requireNonEmptyString(expectedCliVersion, "expectedCliVersion");
  if (!SHA256_PATTERN.test(expectedCliBinarySha256)) {
    throw new TypeError("expectedCliBinarySha256 must be a lowercase SHA-256 hash");
  }
  if (!SHA256_PATTERN.test(expectedOutputSchemaSha256)) {
    throw new TypeError("expectedOutputSchemaSha256 must be a lowercase SHA-256 hash");
  }
  const resolvedExecutable = await requireFile(executable, "executable");
  const resolvedWorktree = await requireContainedDirectory(worktree, worktreeRoot, "worktree");
  const resolvedSchema = await requireContainedFile(outputSchema, outputSchemaRoot, "outputSchema");
  const resolvedRawJsonl = await requireNewContainedFile(
    rawJsonlPath,
    evidenceRoot,
    "rawJsonlPath",
  );
  const arguments_ = buildCodexExecArguments({
    worktree: resolvedWorktree.path,
    model,
    reasoningEffort,
    outputSchema: resolvedSchema.path,
    sandbox,
  });
  const environment = createCodexEnvironment(environmentSource);
  const [cli, executableSha256, schemaSha256] = await Promise.all([
    versionRunner({
      executable: resolvedExecutable,
      cwd: resolvedWorktree.path,
      environment,
    }),
    fileHasher(resolvedExecutable),
    fileHasher(resolvedSchema.path),
  ]);
  if (cli.version !== expectedCliVersion) {
    throw new Error(
      `Codex CLI version mismatch: expected ${expectedCliVersion}, observed ${cli.version}`,
    );
  }
  if (executableSha256 !== expectedCliBinarySha256) {
    throw new Error(
      `Codex CLI binary hash mismatch: expected ${expectedCliBinarySha256}, observed ${executableSha256}`,
    );
  }
  if (schemaSha256 !== expectedOutputSchemaSha256) {
    throw new Error(
      `Executor output schema hash mismatch: expected ${expectedOutputSchemaSha256}, observed ${schemaSha256}`,
    );
  }
  const result = await runner({
    executable: resolvedExecutable,
    arguments: arguments_,
    cwd: resolvedWorktree.path,
    stdinText: prompt,
    environment,
    timeoutMs,
    rawJsonlPath: resolvedRawJsonl.path,
    onEvent,
  });
  return {
    ...result,
    executor_result: validateExecutorResultText(result.last_agent_message),
    invocation: {
      executable: resolvedExecutable,
      arguments: arguments_,
      cwd: resolvedWorktree.path,
      prompt_sha256: createHash("sha256").update(prompt).digest("hex"),
      output_schema_sha256_expected: expectedOutputSchemaSha256,
      output_schema_sha256: schemaSha256,
      raw_jsonl_path: resolvedRawJsonl.path,
      codex_cli_version_expected: expectedCliVersion,
      codex_cli_version_observed: cli.version,
      codex_cli_version_output: cli.stdout,
      codex_cli_binary_sha256_expected: expectedCliBinarySha256,
      codex_cli_binary_sha256_observed: executableSha256,
      environment_keys: Object.keys(environment).sort(),
    },
  };
}
