import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CodeNavigatorError,
  canonicalJson,
  createCodeNavigatorService,
} from "./code-navigator.mjs";
import {
  BUNDLED_BRAIN_VAULT_ROOT,
  VaultRoutingError,
  resolveWorkingVault,
} from "../integrations/vault-routing.mjs";

export const CODE_NAV_CLI_VERSION = "0.1.0";
export const DEFAULT_CODE_NAV_BRAIN_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const COMMAND_OPTIONS = Object.freeze({
  context: new Set(["allow-stale", "max-bytes", "repo", "seed", "store", "verify"]),
  impact: new Set(["allow-stale", "depth", "limit", "max-bytes", "path", "repo", "store", "verify"]),
  init: new Set(["repo", "store"]),
  neighbors: new Set(["allow-stale", "id", "limit", "max-bytes", "path", "repo", "store", "verify"]),
  project: new Set(["repo", "store", "vault"]),
  recover: new Set(["repo", "store"]),
  refresh: new Set(["repo", "store", "verify"]),
  reset: new Set(["confirm", "repo", "store"]),
  search: new Set(["allow-stale", "limit", "max-bytes", "query", "repo", "store", "verify"]),
  status: new Set(["repo", "store", "verify"]),
  unlock: new Set(["confirm", "repo", "store"]),
});

const FLAG_OPTIONS = new Set(["allow-stale", "verify"]);
const REPEATABLE_OPTIONS = new Set(["seed"]);

export const CODE_NAV_CLI_HELP = `AI Development Brain Code Layer Navigator ${CODE_NAV_CLI_VERSION}

Usage:
  node scripts/code-nav.mjs init --repo <path> [--store <path>]
  node scripts/code-nav.mjs refresh --repo <path> [--verify] [--store <path>]
  node scripts/code-nav.mjs status --repo <path> [--verify] [--store <path>]
  node scripts/code-nav.mjs search --repo <path> --query <text|-> [--limit <n>] [--max-bytes <n>] [--verify] [--allow-stale]
  node scripts/code-nav.mjs neighbors --repo <path> (--path <relative>|--id <node-id>) [--limit <n>] [--max-bytes <n>] [--verify] [--allow-stale]
  node scripts/code-nav.mjs impact --repo <path> --path <relative> [--depth <1|2>] [--limit <n>] [--max-bytes <n>] [--verify] [--allow-stale]
  node scripts/code-nav.mjs context --repo <path> --seed <relative> [--seed <relative> ...] [--max-bytes <n>] [--verify] [--allow-stale]
  node scripts/code-nav.mjs project --repo <path> [--vault <path>] [--store <path>]
  node scripts/code-nav.mjs recover --repo <path> [--store <path>]
  node scripts/code-nav.mjs unlock --repo <path> --confirm <repo-id> [--store <path>]
  node scripts/code-nav.mjs reset --repo <path> --confirm <repo-id> [--store <path>]

The raw graph defaults to this clone's ignored .derived/code-nav directory; it never enters the Obsidian index.
Projection requires a private working vault selected by --vault, AI_BRAIN_VAULT, or
~/.ai-development-brain/config.json; it never falls back to the bundled raw vault.
Init is create-only. Refresh is incremental at extraction-unit level and fully re-derives graph relations.
Trusted queries fail closed on source drift. --allow-stale is diagnostic only and remains marked untrusted.
V1 extracts conservative JavaScript/TypeScript module syntax; it is not a semantic parser or call graph.`;

function invalidArgument(message) {
  return new CodeNavigatorError("INVALID_ARGUMENT", message);
}

function positiveInteger(value, name) {
  if (!/^[1-9][0-9]*$/u.test(value ?? "")) throw invalidArgument(`${name} must be a positive integer`);
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw invalidArgument(`${name} must be a positive integer`);
  return result;
}

export function parseCodeNavigatorArguments(arguments_) {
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
    if (FLAG_OPTIONS.has(name)) {
      if (separator !== -1) throw invalidArgument(`--${name} is a flag and takes no value`);
      if (Object.hasOwn(values, name)) throw invalidArgument(`--${name} may be provided only once`);
      values[name] = true;
      continue;
    }
    let value;
    if (separator !== -1) value = argument.slice(separator + 1);
    else {
      if (index + 1 >= arguments_.length || arguments_[index + 1].startsWith("--")) {
        throw invalidArgument(`--${name} requires a value`);
      }
      value = arguments_[index + 1];
      index += 1;
    }
    if (value === "") throw invalidArgument(`--${name} requires a value`);
    if (REPEATABLE_OPTIONS.has(name)) {
      const items = values[name] ?? [];
      items.push(value);
      values[name] = items;
    } else {
      if (Object.hasOwn(values, name)) throw invalidArgument(`--${name} may be provided only once`);
      values[name] = value;
    }
  }

  if (!Object.hasOwn(values, "repo")) throw invalidArgument(`${command} requires --repo <path>`);
  if (["reset", "unlock"].includes(command) && !values.confirm) throw invalidArgument(`${command} requires --confirm <repo-id>`);
  if (command === "search" && !values.query) throw invalidArgument("search requires --query <text|->");
  if (command === "neighbors" && Boolean(values.path) === Boolean(values.id)) {
    throw invalidArgument("neighbors requires exactly one of --path or --id");
  }
  if (command === "impact" && !values.path) throw invalidArgument("impact requires --path <relative>");
  if (command === "context" && (!Array.isArray(values.seed) || values.seed.length === 0)) {
    throw invalidArgument("context requires at least one --seed <relative>");
  }

  return {
    allowStale: values["allow-stale"] === true,
    command,
    confirm: values.confirm,
    depth: values.depth ? positiveInteger(values.depth, "--depth") : undefined,
    id: values.id,
    limit: values.limit ? positiveInteger(values.limit, "--limit") : undefined,
    maxBytes: values["max-bytes"] ? positiveInteger(values["max-bytes"], "--max-bytes") : undefined,
    path: values.path,
    query: values.query,
    repository: values.repo,
    seeds: values.seed,
    store: values.store,
    vault: values.vault,
    verify: values.verify === true,
  };
}

async function readExplicitText(stream, maximumBytes = 16 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bytes.length;
    if (total > maximumBytes) throw invalidArgument(`stdin exceeds ${maximumBytes} UTF-8 bytes`);
    chunks.push(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw invalidArgument("stdin must be valid UTF-8 text");
  }
}

export async function executeCodeNavigatorCommand({ options, cwd, environment, stdin }) {
  if (options.command === "help") return { format: "text", value: CODE_NAV_CLI_HELP };
  if (options.command === "version") return { format: "text", value: CODE_NAV_CLI_VERSION };
  const brainRoot = resolve(DEFAULT_CODE_NAV_BRAIN_ROOT);
  const projectionVault = options.command === "project"
    ? await resolveWorkingVault({
      cwd,
      disallowedVaults: [BUNDLED_BRAIN_VAULT_ROOT],
      environment,
      explicitVault: options.vault,
      requireConfigured: true,
    })
    : undefined;
  const service = await createCodeNavigatorService({
    brainRoot,
    storeRoot: options.store ? resolve(cwd, options.store) : undefined,
    vaultRoot: projectionVault,
  });
  const common = { repository: resolve(cwd, options.repository) };
  let value;
  if (options.command === "init") value = await service.init(common);
  else if (options.command === "refresh") value = await service.refresh({ ...common, verify: options.verify });
  else if (options.command === "status") value = await service.status({ ...common, verify: options.verify });
  else if (options.command === "search") {
    const query = options.query === "-" ? await readExplicitText(stdin) : options.query;
    value = await service.search({ ...common, allowStale: options.allowStale, limit: options.limit, maxBytes: options.maxBytes, query, verify: options.verify });
  } else if (options.command === "neighbors") {
    value = await service.neighbors({ ...common, allowStale: options.allowStale, id: options.id, limit: options.limit, maxBytes: options.maxBytes, path: options.path, verify: options.verify });
  } else if (options.command === "impact") {
    value = await service.impact({ ...common, allowStale: options.allowStale, depth: options.depth, limit: options.limit, maxBytes: options.maxBytes, path: options.path, verify: options.verify });
  } else if (options.command === "context") {
    value = await service.context({ ...common, allowStale: options.allowStale, maxBytes: options.maxBytes, seeds: options.seeds, verify: options.verify });
  } else if (options.command === "project") {
    value = await service.project({ ...common, vault: projectionVault });
  } else if (options.command === "recover") value = await service.recover(common);
  else if (options.command === "unlock") value = await service.unlock({ ...common, confirm: options.confirm });
  else value = await service.reset({ ...common, confirm: options.confirm });
  return { format: "json", value };
}

export function codeNavigatorCliError(error) {
  const known = error instanceof CodeNavigatorError || error instanceof VaultRoutingError;
  return {
    acceptance_effect: null,
    authority: "derived-navigation-only",
    canonical_memory_write: false,
    error: {
      code: known ? error.code : "CODE_NAV_CLI_FAILURE",
      message: known ? error.message : "The code navigator command could not complete the request",
    },
    kind: "code-nav-cli-error",
  };
}

export async function runCodeNavigatorCli({
  arguments_: argv = [],
  cwd = process.cwd(),
  environment = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  try {
    const options = parseCodeNavigatorArguments(argv);
    const result = await executeCodeNavigatorCommand({ options, cwd: resolve(cwd), environment, stdin });
    stdout.write(result.format === "json" ? `${canonicalJson(result.value)}\n` : `${result.value}\n`);
    return 0;
  } catch (error) {
    stderr.write(`${canonicalJson(codeNavigatorCliError(error))}\n`);
    return error instanceof CodeNavigatorError || error instanceof VaultRoutingError ? 2 : 1;
  }
}
