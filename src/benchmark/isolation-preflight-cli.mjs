import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serializeCanonicalJson } from "./evidence-bundle.mjs";
import {
  loadPreflightPlan,
  runIsolationPreflight,
  verifyPreflightRecord,
} from "./isolation-preflight.mjs";
import { PreflightError } from "./isolation-preflight-policy.mjs";

export const PREFLIGHT_CLI_VERSION = "0.1.0";
export const DEFAULT_PREFLIGHT_BRAIN_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const HELP = `AI Development Brain executor-isolation capability preflight ${PREFLIGHT_CLI_VERSION}

Usage:
  node scripts/preflight-executor.mjs plan
  node scripts/preflight-executor.mjs run [--pull-base] [--keep] [--docker <absolute-path>]
  node scripts/preflight-executor.mjs negative-control [--pull-base] [--docker <absolute-path>]
  node scripts/preflight-executor.mjs verify --record <directory>

plan performs no Docker call. run builds and inspects the digest-pinned offline probe image, creates a target-only container, verifies it before start, runs the nonce-bound probe, verifies it after exit, and removes live resources. negative-control injects an extra mount and succeeds only when pre-start verification rejects it.

These commands produce machine-capability evidence only. They do not run a model, prove per-attempt isolation, enforce model-API egress, protect credentials, change benchmark flags, or make evidence eligible.`;

const COMMAND_OPTIONS = Object.freeze({
  "negative-control": new Set(["docker", "pull-base"]),
  plan: new Set(),
  run: new Set(["docker", "keep", "pull-base"]),
  verify: new Set(["record"]),
});
const FLAGS = new Set(["keep", "pull-base"]);

function invalid(message) {
  return new PreflightError("INVALID_ARGUMENT", message);
}

export function parsePreflightArguments(arguments_) {
  if (!Array.isArray(arguments_)) throw invalid("arguments must be an array");
  if (arguments_.length === 0 || ["help", "--help", "-h"].includes(arguments_[0])) return { command: "help" };
  if (arguments_[0] === "--version") return { command: "version" };
  const command = arguments_[0];
  const allowed = COMMAND_OPTIONS[command];
  if (!allowed) throw invalid(`unknown command: ${command}`);
  const values = Object.create(null);
  for (let index = 1; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (["--help", "-h"].includes(argument)) return { command: "help" };
    if (!argument.startsWith("--")) throw invalid(`unexpected positional argument: ${argument}`);
    const separator = argument.indexOf("=");
    const name = argument.slice(2, separator === -1 ? undefined : separator);
    if (!allowed.has(name)) throw invalid(`--${name} is not valid for ${command}`);
    if (Object.hasOwn(values, name)) throw invalid(`--${name} may be provided only once`);
    if (FLAGS.has(name)) {
      if (separator !== -1) throw invalid(`--${name} is a flag and takes no value`);
      values[name] = true;
      continue;
    }
    let value;
    if (separator !== -1) value = argument.slice(separator + 1);
    else {
      if (index + 1 >= arguments_.length || arguments_[index + 1].startsWith("--")) {
        throw invalid(`--${name} requires a value`);
      }
      value = arguments_[index + 1];
      index += 1;
    }
    if (!value) throw invalid(`--${name} requires a value`);
    values[name] = value;
  }
  if (command === "verify" && !values.record) throw invalid("verify requires --record <directory>");
  if (values.docker && !isAbsolute(values.docker)) throw invalid("--docker must be an absolute path");
  return {
    command,
    docker: values.docker,
    keep: values.keep === true,
    pullBase: values["pull-base"] === true,
    record: values.record,
  };
}

function receipt(result, brainRoot) {
  return {
    acceptance_effect: null,
    authority: "machine-capability-only",
    capability: result.record.capability,
    evidence_eligible: false,
    failure: result.record.failure,
    kind: "executor-isolation-preflight-receipt",
    mode: result.record.mode,
    record_directory: relative(brainRoot, result.directory).replaceAll("\\", "/"),
    record_sha256: result.record_sha256,
    run_id: result.record.run_id,
    verified: result.verification.valid,
  };
}

export async function executePreflightCommand({ options, brainRoot = DEFAULT_PREFLIGHT_BRAIN_ROOT }) {
  const root = resolve(brainRoot);
  if (options.command === "help") return { exitCode: 0, format: "text", value: HELP };
  if (options.command === "version") return { exitCode: 0, format: "text", value: PREFLIGHT_CLI_VERSION };
  if (options.command === "plan") {
    return { exitCode: 0, format: "json", value: await loadPreflightPlan({ brainRoot: root }) };
  }
  if (options.command === "verify") {
    return {
      exitCode: 0,
      format: "json",
      value: await verifyPreflightRecord({ directory: resolve(options.record) }),
    };
  }
  const mode = options.command === "negative-control" ? "negative-control" : "positive";
  const result = await runIsolationPreflight({
    brainRoot: root,
    dockerExecutable: options.docker ? resolve(options.docker) : null,
    keep: options.keep,
    mode,
    pullBase: options.pullBase,
  });
  const expectedNegative =
    mode === "negative-control" &&
    result.record.capability === "failed" &&
    result.record.failure?.code === "NEGATIVE_CONTROL_REJECTED" &&
    result.record.failure?.expected === true &&
    result.record.cleanup.container_removed === true &&
    result.record.cleanup.target_removed === true;
  const successful = result.record.capability === "proven" || expectedNegative;
  return { exitCode: successful ? 0 : 2, format: "json", value: receipt(result, root) };
}

export function preflightCliError(error) {
  const known = error instanceof PreflightError;
  return {
    acceptance_effect: null,
    authority: "machine-capability-only",
    error: {
      code: known ? error.code : "PREFLIGHT_CLI_FAILURE",
      message: known ? error.message : "The preflight command could not complete",
    },
    evidence_eligible: false,
    kind: "executor-isolation-preflight-error",
  };
}

export async function runPreflightCli({
  arguments_: argv = [],
  stdout = process.stdout,
  stderr = process.stderr,
  brainRoot = DEFAULT_PREFLIGHT_BRAIN_ROOT,
} = {}) {
  try {
    const options = parsePreflightArguments(argv);
    const result = await executePreflightCommand({ options, brainRoot });
    stdout.write(result.format === "json" ? serializeCanonicalJson(result.value) : `${result.value}\n`);
    return result.exitCode;
  } catch (error) {
    stderr.write(serializeCanonicalJson(preflightCliError(error)));
    return error instanceof PreflightError ? 2 : 1;
  }
}
