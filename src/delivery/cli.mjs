import { resolve } from "node:path";

import {
  FEATURE_WORK_AUTHORITY,
  FEATURE_WORK_LIMITS,
  FeatureWorkError,
  createFeatureWorkService,
} from "./feature-work.mjs";
import {
  BUNDLED_BRAIN_VAULT_ROOT,
  VaultRoutingError,
  resolveWorkingVault,
} from "../integrations/vault-routing.mjs";

export const FEATURE_WORK_CLI_VERSION = "0.2.0";

const COMMAND_OPTIONS = Object.freeze({
  start: new Set(["feature", "input", "project", "vault"]),
  migrate: new Set(["feature", "input", "project", "vault"]),
  tasks: new Set(["feature", "input", "project", "vault"]),
  plan: new Set(["feature", "input", "project", "vault"]),
  check: new Set(["feature", "project", "vault"]),
  issue: new Set(["feature", "input", "project", "purpose", "vault"]),
  packet: new Set(["feature", "max-bytes", "nonce", "project", "vault"]),
  void: new Set(["feature", "input", "nonce", "project", "vault"]),
  record: new Set(["feature", "input", "kind", "nonce", "project", "vault"]),
  transition: new Set(["feature", "input", "project", "to", "vault"]),
  "refresh-source": new Set(["feature", "input", "project", "vault"]),
  decision: new Set(["input", "project", "vault"]),
  slice: new Set(["feature", "id", "kind", "project", "vault"]),
});

export const FEATURE_WORK_CLI_HELP = `AI Development Brain feature delivery ${FEATURE_WORK_CLI_VERSION}

Usage:
  node scripts/feature-work.mjs start --project <id> --feature FEAT-NNN --input - [--vault <path>]
  node scripts/feature-work.mjs migrate --project <id> --feature FEAT-NNN --input - [--vault <path>]
  node scripts/feature-work.mjs tasks --project <id> --feature FEAT-NNN --input - [--vault <path>]
  node scripts/feature-work.mjs plan --project <id> --feature FEAT-NNN --input - [--vault <path>]
  node scripts/feature-work.mjs check --project <id> --feature FEAT-NNN [--vault <path>]
  node scripts/feature-work.mjs issue --project <id> --feature FEAT-NNN --purpose <review|attempt|validation|repair|completion-review> --input - [--vault <path>]
  node scripts/feature-work.mjs packet --project <id> --feature FEAT-NNN --nonce <id> [--max-bytes <n>] [--vault <path>]
  node scripts/feature-work.mjs void --project <id> --feature FEAT-NNN --nonce <id> --input - [--vault <path>]
  node scripts/feature-work.mjs record --project <id> --feature FEAT-NNN --kind <review|attempt|validation|repair|completion-review> --nonce <id> --input - [--vault <path>]
  node scripts/feature-work.mjs transition --project <id> --feature FEAT-NNN --to <status> --input - [--vault <path>]
  node scripts/feature-work.mjs refresh-source --project <id> --feature FEAT-NNN --input - [--vault <path>]
  node scripts/feature-work.mjs decision --project <id> --input - [--vault <path>]
  node scripts/feature-work.mjs slice --project <id> --feature FEAT-NNN --kind <contract|plan|task|events|failures|verification|maintenance|handoff> [--id TASK-NNN] [--vault <path>]

Feature workflows require a private working vault selected by --vault, AI_BRAIN_VAULT, or
~/.ai-development-brain/config.json. They never fall back to this clone's bundled raw vault.
Every mutating JSON payload is read explicitly with --input -. The helper never executes plan commands.
Review packet generation is local and never transmits data; external transmission requires separate user consent.
All records remain proposals and all execution or validation observations remain self-reported.`;

function invalidArgument(message) {
  return new FeatureWorkError("INVALID_ARGUMENT", message);
}

function parsePositiveInteger(value, name) {
  if (!/^[1-9][0-9]*$/u.test(value)) throw invalidArgument(`${name} must be a positive integer`);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw invalidArgument(`${name} must be a positive integer`);
  return number;
}

export function parseFeatureWorkArguments(arguments_) {
  if (!Array.isArray(arguments_)) throw invalidArgument("arguments must be an array");
  if (arguments_.length === 0 || ["help", "--help", "-h"].includes(arguments_[0])) return { command: "help" };
  if (arguments_[0] === "--version") return { command: "version" };
  const command = arguments_[0];
  const allowed = COMMAND_OPTIONS[command];
  if (!allowed) throw invalidArgument(`unknown command: ${command}`);
  const values = Object.create(null);
  for (let index = 1; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (["--help", "-h"].includes(argument)) return { command: "help" };
    if (!argument.startsWith("--")) throw invalidArgument(`unexpected positional argument: ${argument}`);
    const separator = argument.indexOf("=");
    const name = argument.slice(2, separator === -1 ? undefined : separator);
    if (!allowed.has(name)) throw invalidArgument(`--${name} is not valid for ${command}`);
    if (Object.hasOwn(values, name)) throw invalidArgument(`--${name} may be provided only once`);
    let value;
    if (separator !== -1) {
      value = argument.slice(separator + 1);
    } else {
      if (index + 1 >= arguments_.length || arguments_[index + 1].startsWith("--")) {
        throw invalidArgument(`--${name} requires a value`);
      }
      value = arguments_[index + 1];
      index += 1;
    }
    if (value.length === 0) throw invalidArgument(`--${name} requires a value`);
    values[name] = value;
  }

  const requiredByCommand = {
    start: ["project", "feature", "input"],
    migrate: ["project", "feature", "input"],
    tasks: ["project", "feature", "input"],
    plan: ["project", "feature", "input"],
    check: ["project", "feature"],
    issue: ["project", "feature", "purpose", "input"],
    packet: ["project", "feature", "nonce"],
    void: ["project", "feature", "nonce", "input"],
    record: ["project", "feature", "kind", "nonce", "input"],
    transition: ["project", "feature", "to", "input"],
    "refresh-source": ["project", "feature", "input"],
    decision: ["project", "input"],
    slice: ["project", "feature", "kind"],
  };
  for (const name of requiredByCommand[command]) {
    if (!Object.hasOwn(values, name)) throw invalidArgument(`${command} requires --${name} <value>`);
  }
  if (Object.hasOwn(values, "input") && values.input !== "-") {
    throw invalidArgument(`${command} requires --input - so JSON is read explicitly from stdin`);
  }
  if (command === "slice" && values.kind === "task" && !values.id) {
    throw invalidArgument("task slice requires --id TASK-NNN");
  }
  if (command === "slice" && values.kind !== "task" && values.id) {
    throw invalidArgument("--id is valid only for a task slice");
  }
  return {
    command,
    projectId: values.project,
    featureId: values.feature,
    purpose: values.purpose,
    kind: values.kind,
    nonce: values.nonce,
    to: values.to,
    id: values.id,
    vault: values.vault,
    maxBytes: values["max-bytes"] ? parsePositiveInteger(values["max-bytes"], "--max-bytes") : undefined,
    readsInput: Object.hasOwn(values, "input"),
  };
}

async function readExplicitJson(stream) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bytes.length;
    if (totalBytes > FEATURE_WORK_LIMITS.maxInputBytes) throw invalidArgument("stdin exceeds the bounded JSON input limit");
    chunks.push(bytes);
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw invalidArgument("stdin must be valid UTF-8 text");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw invalidArgument("stdin must contain one valid JSON value");
  }
}

export async function executeFeatureWorkCommand({ options, cwd, environment, stdin }) {
  if (options.command === "help") return { format: "text", value: FEATURE_WORK_CLI_HELP };
  if (options.command === "version") return { format: "text", value: FEATURE_WORK_CLI_VERSION };
  const vaultRoot = await resolveWorkingVault({
    cwd,
    disallowedVaults: [BUNDLED_BRAIN_VAULT_ROOT],
    environment,
    explicitVault: options.vault,
    requireConfigured: true,
  });
  const service = await createFeatureWorkService({ vaultRoot });
  const input = options.readsInput ? await readExplicitJson(stdin) : undefined;
  const common = { projectId: options.projectId, featureId: options.featureId };
  let value;
  if (options.command === "start") value = await service.start({ ...common, input });
  else if (options.command === "migrate") value = await service.migrateLegacy({ ...common, input });
  else if (options.command === "tasks") value = await service.setTasks({ ...common, input });
  else if (options.command === "plan") value = await service.setPlan({ ...common, input });
  else if (options.command === "check") value = await service.check(common);
  else if (options.command === "issue") value = await service.issue({ ...common, purpose: options.purpose, input });
  else if (options.command === "packet") value = await service.packet({ ...common, nonce: options.nonce, maxBytes: options.maxBytes });
  else if (options.command === "void") value = await service.voidNonce({ ...common, nonce: options.nonce, input });
  else if (options.command === "record") value = await service.record({ ...common, nonce: options.nonce, kind: options.kind, input });
  else if (options.command === "transition") value = await service.transition({ ...common, to: options.to, input });
  else if (options.command === "refresh-source") value = await service.refreshSource({ ...common, input });
  else if (options.command === "decision") value = await service.recordDecision({ projectId: options.projectId, input });
  else value = await service.slice({ ...common, kind: options.kind, id: options.id });
  return { format: "json", value };
}

export function featureWorkCliError(error) {
  const known = error instanceof FeatureWorkError || error instanceof VaultRoutingError;
  return {
    kind: "feature-work-cli-error",
    authority: FEATURE_WORK_AUTHORITY,
    acceptance_effect: null,
    canonical_memory_write: false,
    reported_observations_only: true,
    error: {
      code: known ? error.code : "FEATURE_WORK_CLI_FAILURE",
      message: known ? error.message : "The feature-work command could not complete the request",
    },
  };
}

export async function runFeatureWorkCli({
  arguments_: argv = [],
  cwd = process.cwd(),
  environment = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  try {
    const options = parseFeatureWorkArguments(argv);
    const result = await executeFeatureWorkCommand({ options, cwd: resolve(cwd), environment, stdin });
    stdout.write(result.format === "json" ? `${JSON.stringify(result.value)}\n` : `${result.value}\n`);
    return 0;
  } catch (error) {
    stderr.write(`${JSON.stringify(featureWorkCliError(error))}\n`);
    return error instanceof FeatureWorkError || error instanceof VaultRoutingError ? 2 : 1;
  }
}
