import { resolve } from "node:path";

import {
  PLANNING_AUTHORITY,
  PROJECT_DRAFT_LIMITS,
  ProjectDraftError,
  createProjectDraftService,
} from "./project-draft.mjs";
import {
  BUNDLED_BRAIN_VAULT_ROOT,
  VaultRoutingError,
  resolveWorkingVault,
} from "../integrations/vault-routing.mjs";
import { isShapingPhase } from "./shaping-context.mjs";

export const PROJECT_DRAFT_CLI_VERSION = "0.2.0";

const COMMAND_OPTIONS = Object.freeze({
  resolve: new Set(["repo", "vault"]),
  start: new Set(["title", "slug", "idea", "repo", "vault"]),
  check: new Set(["project", "vault"]),
  packet: new Set(["project", "vault", "max-bytes"]),
  "phase-packet": new Set(["project", "phase", "vault", "max-bytes"]),
  resume: new Set(["project", "vault", "max-bytes"]),
  "context-profile": new Set(["project", "vault"]),
  "record-review": new Set(["project", "vault", "packet-sha256", "critic", "input"]),
});

export const PROJECT_DRAFT_CLI_HELP = `AI Development Brain project shaping ${PROJECT_DRAFT_CLI_VERSION}

Usage:
  node scripts/project-draft.mjs resolve [--repo <path>] [--vault <path>]
  node scripts/project-draft.mjs start --title <text> --slug <slug> --idea <text|-> [--repo <path>] [--vault <path>]
  node scripts/project-draft.mjs check --project <project-id> [--vault <path>]
  node scripts/project-draft.mjs packet --project <project-id> [--vault <path>] [--max-bytes <n>]
  node scripts/project-draft.mjs phase-packet --project <project-id> --phase <intake|architecture|constitution|review|specification> [--vault <path>] [--max-bytes <n>]
  node scripts/project-draft.mjs resume --project <project-id> [--vault <path>] [--max-bytes <n>]
  node scripts/project-draft.mjs context-profile --project <project-id> [--vault <path>]
  node scripts/project-draft.mjs record-review --project <project-id> --packet-sha256 <hex> --critic <id> --input - [--vault <path>]

Project workflows require a private working vault selected by --vault, AI_BRAIN_VAULT, or
~/.ai-development-brain/config.json. They never fall back to this clone's bundled raw vault.
Use --idea - or --input - to read that value explicitly from stdin.
The helper writes only proposal notes under 30 Proposals/Projects. It never promotes canonical memory.
Packet generation is local and never transmits data; external transmission requires separate user consent.
Phase packets contain exact note bodies without summaries and are intended for one fresh shaping phase.
Successful commands emit one JSON object on stdout. Errors emit one JSON object on stderr.`;

function invalidArgument(message) {
  return new ProjectDraftError("INVALID_ARGUMENT", message);
}

function parsePositiveInteger(value, name) {
  if (!/^[1-9][0-9]*$/u.test(value)) throw invalidArgument(`${name} must be a positive integer`);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw invalidArgument(`${name} must be a positive integer`);
  return number;
}

export function parseProjectDraftArguments(arguments_) {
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

  const required = command === "resolve"
    ? []
    : command === "start"
    ? ["title", "slug", "idea"]
    : command === "record-review"
      ? ["project", "packet-sha256", "critic", "input"]
      : command === "phase-packet"
        ? ["project", "phase"]
      : ["project"];
  for (const name of required) {
    if (!Object.hasOwn(values, name)) throw invalidArgument(`${command} requires --${name} <value>`);
  }
  if (command === "record-review" && values.input !== "-") {
    throw invalidArgument("record-review requires --input - so critic output is read explicitly from stdin");
  }

  return {
    command,
    title: values.title,
    slug: values.slug,
    idea: values.idea,
    repository: values.repo,
    vault: values.vault,
    projectId: values.project,
    phase: values.phase,
    maxBytes: values["max-bytes"] ? parsePositiveInteger(values["max-bytes"], "--max-bytes") : undefined,
    packetSha256: values["packet-sha256"],
    critic: values.critic,
  };
}

async function readExplicitStdin(stream, maximumBytes, label) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bytes.length;
    if (totalBytes > maximumBytes) throw invalidArgument(`stdin exceeds the bounded ${label} input limit`);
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

export async function executeProjectDraftCommand({ options, cwd, environment, stdin }) {
  if (options.command === "help") return { format: "text", value: PROJECT_DRAFT_CLI_HELP };
  if (options.command === "version") return { format: "text", value: PROJECT_DRAFT_CLI_VERSION };

  const vaultRoot = await resolveWorkingVault({
    cwd,
    disallowedVaults: [BUNDLED_BRAIN_VAULT_ROOT],
    environment,
    explicitVault: options.vault,
    requireConfigured: true,
  });
  const service = await createProjectDraftService({ vaultRoot });

  if (options.command === "resolve") {
    return {
      format: "json",
      value: await service.resolveRepository({
        repository: resolveConfiguredPath(cwd, options.repository, cwd),
      }),
    };
  }
  if (options.command === "start") {
    const idea = options.idea === "-"
      ? await readExplicitStdin(stdin, PROJECT_DRAFT_LIMITS.maxIdeaBytes, "idea")
      : options.idea;
    return {
      format: "json",
      value: await service.start({
        title: options.title,
        slug: options.slug,
        idea,
        repository: resolveConfiguredPath(cwd, options.repository, cwd),
      }),
    };
  }
  if (options.command === "check") {
    return { format: "json", value: await service.check({ projectId: options.projectId }) };
  }
  if (options.command === "packet") {
    return {
      format: "json",
      value: await service.packet({ projectId: options.projectId, maxBytes: options.maxBytes }),
    };
  }
  if (options.command === "phase-packet") {
    return {
      format: "json",
      value: await service.phasePacket({
        projectId: options.projectId,
        phase: options.phase,
        maxBytes: options.maxBytes,
      }),
    };
  }
  if (options.command === "resume") {
    const check = await service.check({ projectId: options.projectId });
    let phasePacket = null;
    if (isShapingPhase(check.next_phase)) {
      phasePacket = check.next_phase === "review"
        ? await service.packet({ projectId: options.projectId, maxBytes: options.maxBytes ?? PROJECT_DRAFT_LIMITS.maxPacketBytes })
        : await service.phasePacket({
          projectId: options.projectId,
          phase: check.next_phase,
          maxBytes: options.maxBytes,
        });
    }
    if (phasePacket) {
      const stableCheck = await service.check({ projectId: options.projectId });
      if (
        stableCheck.source_fingerprint !== check.source_fingerprint ||
        stableCheck.next_phase !== check.next_phase
      ) {
        throw new ProjectDraftError("SOURCE_DRIFT", "the proposal changed while its resume packet was being assembled; retry from a fresh check");
      }
    }
    return {
      format: "json",
      value: {
        kind: "planning-resume-packet",
        authority: PLANNING_AUTHORITY,
        acceptance_effect: null,
        canonical_memory_write: false,
        semantic_quality_verified: false,
        project_id: options.projectId,
        fresh_session_required: true,
        prior_conversation_required: false,
        next_phase: check.next_phase,
        source_fingerprint: check.source_fingerprint,
        check,
        phase_packet: phasePacket,
      },
    };
  }
  if (options.command === "context-profile") {
    return {
      format: "json",
      value: await service.contextProfile({ projectId: options.projectId }),
    };
  }

  const output = await readExplicitStdin(stdin, PROJECT_DRAFT_LIMITS.maxReviewBytes, "review");
  return {
    format: "json",
    value: await service.recordReview({
      projectId: options.projectId,
      packetSha256: options.packetSha256,
      critic: options.critic,
      output,
    }),
  };
}

export function projectDraftCliError(error) {
  const known = error instanceof ProjectDraftError || error instanceof VaultRoutingError;
  return {
    kind: "planning-cli-error",
    authority: PLANNING_AUTHORITY,
    acceptance_effect: null,
    canonical_memory_write: false,
    error: {
      code: known ? error.code : "PLANNING_CLI_FAILURE",
      message: known ? error.message : "The project-shaping command could not complete the request",
    },
  };
}

export async function runProjectDraftCli({
  arguments_: argv = [],
  cwd = process.cwd(),
  environment = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  try {
    const options = parseProjectDraftArguments(argv);
    const result = await executeProjectDraftCommand({ options, cwd: resolve(cwd), environment, stdin });
    stdout.write(result.format === "json" ? `${JSON.stringify(result.value)}\n` : `${result.value}\n`);
    return 0;
  } catch (error) {
    stderr.write(`${JSON.stringify(projectDraftCliError(error))}\n`);
    return error instanceof ProjectDraftError || error instanceof VaultRoutingError ? 2 : 1;
  }
}
