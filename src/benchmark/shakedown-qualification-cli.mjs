import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serializeCanonicalJson } from "./evidence-bundle.mjs";
import {
  buildShakedownQualificationPlan,
  qualifyShakedownJudge,
  verifyShakedownQualification,
} from "./shakedown-qualification.mjs";

export const SHAKEDOWN_QUALIFICATION_CLI_VERSION = "0.1.0";
export const DEFAULT_SHAKEDOWN_BRAIN_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const HELP = `AI Development Brain public-shakedown judge qualifier ${SHAKEDOWN_QUALIFICATION_CLI_VERSION}

Usage:
  node scripts/qualify-shakedown.mjs plan --task <TASK-ID> --target-repo <path> [--derived-root <path>] [--git <absolute-path>]
  node scripts/qualify-shakedown.mjs qualify --task <TASK-ID> --target-repo <path> [--derived-root <path>] [--git <absolute-path>]
  node scripts/qualify-shakedown.mjs verify --task <TASK-ID> --target-repo <path> --record <path> [--git <absolute-path>]

The qualifier checks only a public calibration judge. It never creates benchmark evidence, never assigns an attempt ID, never changes acceptance, and never mutates the benchmark manifest.`;

const COMMAND_OPTIONS = Object.freeze({
  plan: new Set(["derived-root", "git", "target-repo", "task"]),
  qualify: new Set(["derived-root", "git", "target-repo", "task"]),
  verify: new Set(["git", "record", "target-repo", "task"]),
});

export class ShakedownQualificationCliError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ShakedownQualificationCliError";
    this.code = code;
  }
}

function invalid(message) {
  return new ShakedownQualificationCliError("INVALID_ARGUMENT", message);
}

export function parseShakedownQualificationArguments(arguments_) {
  if (!Array.isArray(arguments_)) throw invalid("arguments must be an array");
  if (arguments_.length === 0 || ["help", "--help", "-h"].includes(arguments_[0])) {
    return { command: "help" };
  }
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
  if (!values.task) throw invalid(`${command} requires --task <TASK-ID>`);
  if (!values["target-repo"]) throw invalid(`${command} requires --target-repo <path>`);
  if (command === "verify" && !values.record) {
    throw invalid("verify requires --record <directory>");
  }
  if (values.git && !isAbsolute(values.git)) throw invalid("--git must be an absolute path");
  return {
    command,
    derivedRoot: values["derived-root"],
    gitExecutable: values.git,
    recordDirectory: values.record,
    targetRepository: values["target-repo"],
    taskId: values.task,
  };
}

export async function executeShakedownQualificationCommand({
  options,
  brainRoot = DEFAULT_SHAKEDOWN_BRAIN_ROOT,
}) {
  const repoRoot = resolve(brainRoot);
  if (options.command === "help") return { exitCode: 0, format: "text", value: HELP };
  if (options.command === "version") {
    return { exitCode: 0, format: "text", value: SHAKEDOWN_QUALIFICATION_CLI_VERSION };
  }
  const common = {
    gitExecutable: options.gitExecutable ?? "git",
    publicRoot: resolve(repoRoot, "benchmark", "shakedown"),
    repoRoot,
    targetRepository: resolve(options.targetRepository),
    taskId: options.taskId,
  };
  if (options.command === "plan") {
    return {
      exitCode: 0,
      format: "json",
      value: await buildShakedownQualificationPlan({
        ...common,
        derivedRoot: resolve(options.derivedRoot ?? resolve(repoRoot, ".derived", "shakedown")),
      }),
    };
  }
  if (options.command === "verify") {
    return {
      exitCode: 0,
      format: "json",
      value: await verifyShakedownQualification({
        ...common,
        recordDirectory: resolve(options.recordDirectory),
      }),
    };
  }
  const result = await qualifyShakedownJudge({
    ...common,
    derivedRoot: resolve(options.derivedRoot ?? resolve(repoRoot, ".derived", "shakedown")),
  });
  return {
    exitCode: 0,
    format: "json",
    value: {
      acceptance_effect: null,
      authority: "qualification-only",
      controller_commit: result.controller_commit ?? null,
      created: result.created,
      evidence_eligible: false,
      input_sha256: result.input_sha256,
      kind: "shakedown-judge-qualification-receipt",
      qualification_only: true,
      record_directory: result.record_directory,
      record_sha256: result.record_sha256,
      task_id: result.task_id,
      verified: result.valid,
    },
  };
}

export function shakedownQualificationCliError(error) {
  const known = error instanceof ShakedownQualificationCliError;
  return {
    acceptance_effect: null,
    authority: "qualification-only",
    error: {
      code: known ? error.code : "QUALIFICATION_FAILED",
      message: known ? error.message : "The shakedown qualification command could not complete",
    },
    evidence_eligible: false,
    kind: "shakedown-judge-qualification-error",
    qualification_only: true,
  };
}

export async function runShakedownQualificationCli({
  arguments_: argv = [],
  stdout = process.stdout,
  stderr = process.stderr,
  brainRoot = DEFAULT_SHAKEDOWN_BRAIN_ROOT,
} = {}) {
  try {
    const options = parseShakedownQualificationArguments(argv);
    const result = await executeShakedownQualificationCommand({ options, brainRoot });
    stdout.write(result.format === "json" ? serializeCanonicalJson(result.value) : `${result.value}\n`);
    return result.exitCode;
  } catch (error) {
    stderr.write(serializeCanonicalJson(shakedownQualificationCliError(error)));
    return error instanceof ShakedownQualificationCliError ? 2 : 1;
  }
}
