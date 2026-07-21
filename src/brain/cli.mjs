import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import { BRAIN_AUTHORITY, BrainAccessError, createVaultAccess } from "./vault-access.mjs";
import { resolveRepositoryIdentity } from "./repository-identity.mjs";
import { VaultRoutingError, resolveWorkingVault } from "../integrations/vault-routing.mjs";

export const BRAIN_CLI_VERSION = "0.1.0";
export const DEFAULT_VAULT_ROOT = fileURLToPath(new URL("../../vault/", import.meta.url));

const COMMAND_OPTIONS = Object.freeze({
  context: new Set(["task", "vault", "repo", "max-results", "max-bytes"]),
  search: new Set(["query", "vault", "repo", "max-results", "max-bytes"]),
  read: new Set(["path", "vault", "repo", "max-bytes"]),
  status: new Set(["vault", "repo"]),
});

export const BRAIN_CLI_HELP = `AI Development Brain ${BRAIN_CLI_VERSION}

Usage:
  node bin/ai-brain.mjs context --task <text|-> [--repo <path>] [--vault <path>] [--max-results <n>] [--max-bytes <n>]
  node bin/ai-brain.mjs status [--repo <path>] [--vault <path>]
  node bin/ai-brain.mjs search --query <text|-> [--repo <path>] [--vault <path>] [--max-results <n>] [--max-bytes <n>]
  node bin/ai-brain.mjs read --path <vault-path> [--repo <path>] [--vault <path>] [--max-bytes <n>]

Vault precedence is --vault, AI_BRAIN_VAULT, then ~/.ai-development-brain/config.json.
Read-only context falls back to this clone's bundled public vault only when none is configured.
Use --task - or --query - to read that value explicitly from stdin.
All successful data commands emit one JSON object on stdout. Errors emit one JSON object on stderr.`;

function invalidArgument(message) {
  return new BrainAccessError("INVALID_ARGUMENT", message);
}

function parsePositiveInteger(value, name) {
  if (!/^[1-9][0-9]*$/u.test(value)) throw invalidArgument(`${name} must be a positive integer`);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw invalidArgument(`${name} must be a positive integer`);
  return number;
}

export function parseBrainArguments(arguments_) {
  if (!Array.isArray(arguments_)) throw invalidArgument("arguments must be an array");
  if (arguments_.length === 0 || ["help", "--help", "-h"].includes(arguments_[0])) return { command: "help" };
  if (arguments_[0] === "--version") return { command: "version" };

  const command = arguments_[0];
  const allowed = COMMAND_OPTIONS[command];
  if (!allowed) throw invalidArgument(`unknown command: ${command}`);

  const values = Object.create(null);
  for (let index = 1; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--help" || argument === "-h") return { command: "help" };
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

  if (command === "context" && !Object.hasOwn(values, "task")) {
    throw invalidArgument("context requires --task <text|->");
  }
  if (command === "search" && !Object.hasOwn(values, "query")) {
    throw invalidArgument("search requires --query <text|->");
  }
  if (command === "read" && !Object.hasOwn(values, "path")) {
    throw invalidArgument("read requires --path <vault-path>");
  }

  return {
    command,
    task: values.task,
    query: values.query,
    path: values.path,
    vault: values.vault,
    repository: values.repo,
    maxResults: values["max-results"]
      ? parsePositiveInteger(values["max-results"], "--max-results")
      : undefined,
    maxBytes: values["max-bytes"] ? parsePositiveInteger(values["max-bytes"], "--max-bytes") : undefined,
  };
}

async function readExplicitStdin(stream) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bytes.length;
    if (totalBytes > 8_192) throw invalidArgument("stdin exceeds the bounded task input limit");
    chunks.push(bytes);
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw invalidArgument("stdin must be valid UTF-8 text");
  }
}

function resolveConfiguredPath(cwd, configured, fallback) {
  const value = typeof configured === "string" && configured.trim().length > 0 ? configured : fallback;
  return resolve(cwd, value);
}

export async function executeBrainCommand({ options, cwd, environment, stdin }) {
  if (options.command === "help") return { format: "text", value: BRAIN_CLI_HELP };
  if (options.command === "version") return { format: "text", value: BRAIN_CLI_VERSION };

  const vaultRoot = await resolveWorkingVault({
    cwd,
    environment,
    explicitVault: options.vault,
    fallbackVault: DEFAULT_VAULT_ROOT,
  });
  const repository = resolveConfiguredPath(cwd, options.repository, cwd);
  const identity = await resolveRepositoryIdentity(repository);
  const access = await createVaultAccess({ vaultRoot });
  const scope = {
    workspaceRoots: identity.workspaceRoots,
    repositoryRemotes: identity.repositoryRemotes,
  };

  if (options.command === "status") {
    return { format: "json", value: await access.status(scope) };
  }
  if (options.command === "context") {
    const task = options.task === "-" ? await readExplicitStdin(stdin) : options.task;
    return {
      format: "json",
      value: await access.context({ task, maxResults: options.maxResults, maxBytes: options.maxBytes, ...scope }),
    };
  }
  if (options.command === "search") {
    const query = options.query === "-" ? await readExplicitStdin(stdin) : options.query;
    return {
      format: "json",
      value: await access.search({ query, maxResults: options.maxResults, maxBytes: options.maxBytes, ...scope }),
    };
  }
  return {
    format: "json",
    value: await access.read({ path: options.path, maxBytes: options.maxBytes, ...scope }),
  };
}

export function brainCliError(error) {
  const known = error instanceof BrainAccessError || error instanceof VaultRoutingError;
  return {
    kind: "brain-cli-error",
    authority: BRAIN_AUTHORITY,
    acceptance_effect: null,
    read_only: true,
    error: {
      code: known ? error.code : "BRAIN_CLI_FAILURE",
      message: known ? error.message : "The brain command could not complete the request",
    },
  };
}

export async function runBrainCli({
  arguments_: argv = [],
  cwd = process.cwd(),
  environment = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  try {
    const options = parseBrainArguments(argv);
    const result = await executeBrainCommand({ options, cwd: resolve(cwd), environment, stdin });
    stdout.write(result.format === "json" ? `${JSON.stringify(result.value)}\n` : `${result.value}\n`);
    return 0;
  } catch (error) {
    stderr.write(`${JSON.stringify(brainCliError(error))}\n`);
    if (!(error instanceof BrainAccessError) && !(error instanceof VaultRoutingError)) return 1;
    return error.code === "NOTE_NOT_AVAILABLE" ? 3 : 2;
  }
}
