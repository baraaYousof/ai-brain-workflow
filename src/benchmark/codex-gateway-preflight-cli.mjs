import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadCodexGatewayPreflightPlan,
  runCodexGatewayPreflight,
  verifyCodexGatewayPreflightRecord,
} from "./codex-gateway-preflight.mjs";
import { CodexGatewayPreflightError } from "./codex-gateway-preflight-policy.mjs";
import {
  CODEX_PREFLIGHT_PACKAGE,
  CodexPackageError,
  fetchCodexPackage,
} from "./codex-package.mjs";
import { serializeCanonicalJson } from "./evidence-bundle.mjs";

export const CODEX_GATEWAY_PREFLIGHT_CLI_VERSION = "0.1.0";
export const DEFAULT_CODEX_GATEWAY_BRAIN_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const HELP = `AI Development Brain Codex-through-gateway capability preflight ${CODEX_GATEWAY_PREFLIGHT_CLI_VERSION}

Usage:
  node scripts/preflight-codex-gateway.mjs plan
  node scripts/preflight-codex-gateway.mjs fetch [--cache <absolute-directory>]
  node scripts/preflight-codex-gateway.mjs run [--package <absolute-tarball>] [--docker <absolute-path>]
  node scripts/preflight-codex-gateway.mjs negative-package
  node scripts/preflight-codex-gateway.mjs negative-secret [--package <absolute-tarball>] [--docker <absolute-path>]
  node scripts/preflight-codex-gateway.mjs negative-token [--package <absolute-tarball>] [--docker <absolute-path>]
  node scripts/preflight-codex-gateway.mjs verify --record <directory>

fetch is the only operation that accesses the internet. It downloads the exact pinned @openai/codex Linux package into the ignored local cache and verifies byte count, npm SRI/SHA-512, and SHA-1. The digest-pinned Node base image must already be local; runtime fails closed instead of pulling it. Runtime image builds use --network=none. run and the runtime negative controls never contact a hosted provider and never use a real credential.

The positive command proves only that pinned Codex CLI 0.144.6 produced one deterministic nonce-bound answer through the inspected synthetic gateway. It does not create benchmark evidence, prove a hosted provider path, handle a real provider credential, prove general model-only egress, or establish production readiness.`;

const COMMANDS = Object.freeze({
  fetch: new Set(["cache"]),
  "negative-package": new Set(),
  "negative-secret": new Set(["docker", "package"]),
  "negative-token": new Set(["docker", "package"]),
  plan: new Set(),
  run: new Set(["docker", "package"]),
  verify: new Set(["record"]),
});

function invalid(message) {
  return new CodexGatewayPreflightError("INVALID_ARGUMENT", message);
}

export function parseCodexGatewayPreflightArguments(arguments_) {
  if (!Array.isArray(arguments_)) throw invalid("arguments must be an array");
  if (arguments_.length === 0 || ["help", "--help", "-h"].includes(arguments_[0])) return { command: "help" };
  if (arguments_[0] === "--version") return { command: "version" };
  const command = arguments_[0];
  const allowed = COMMANDS[command];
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
    const value = separator === -1 ? arguments_[++index] : argument.slice(separator + 1);
    if (!value || value.startsWith("--")) throw invalid(`--${name} requires a value`);
    values[name] = value;
  }
  if (command === "verify" && !values.record) throw invalid("verify requires --record <directory>");
  for (const name of ["cache", "docker", "package"]) {
    if (values[name] && !isAbsolute(values[name])) throw invalid(`--${name} must be absolute`);
  }
  return {
    cache: values.cache,
    command,
    docker: values.docker,
    package: values.package,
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
    kind: "codex-gateway-capability-preflight-receipt",
    mode: result.record.mode,
    record_directory: portableRelative(brainRoot, result.directory),
    record_sha256: result.record_sha256,
    run_id: result.record.run_id,
    verified: result.verification.valid,
  };
}

function portableRelative(root, path) {
  return relative(root, path).replaceAll("\\", "/");
}

export async function executeCodexGatewayPreflightCommand({ options, brainRoot = DEFAULT_CODEX_GATEWAY_BRAIN_ROOT }) {
  const root = resolve(brainRoot);
  const defaultCache = join(root, ".derived", "npm-cache");
  const defaultPackage = join(defaultCache, CODEX_PREFLIGHT_PACKAGE.filename);
  if (options.command === "help") return { exitCode: 0, format: "text", value: HELP };
  if (options.command === "version") return { exitCode: 0, format: "text", value: CODEX_GATEWAY_PREFLIGHT_CLI_VERSION };
  if (options.command === "plan") return { exitCode: 0, format: "json", value: await loadCodexGatewayPreflightPlan({ brainRoot: root }) };
  if (options.command === "fetch") {
    const result = await fetchCodexPackage({ cacheRoot: resolve(options.cache ?? defaultCache) });
    return {
      exitCode: 0,
      format: "json",
      value: {
        bytes: result.bytes,
        downloaded: result.downloaded,
        integrity: result.integrity,
        kind: "codex-gateway-pinned-package-receipt",
        package_path: portableRelative(root, result.package_path),
        sha1: result.sha1,
        sha512: result.sha512,
        verified: true,
      },
    };
  }
  if (options.command === "verify") {
    return { exitCode: 0, format: "json", value: await verifyCodexGatewayPreflightRecord({ directory: resolve(options.record) }) };
  }
  const mode = options.command === "run" ? "positive" : options.command;
  const result = await runCodexGatewayPreflight({
    brainRoot: root,
    dockerExecutable: options.docker ? resolve(options.docker) : null,
    mode,
    packagePath: mode === "negative-package" ? null : resolve(options.package ?? defaultPackage),
  });
  const expected = {
    "negative-package": "NEGATIVE_PACKAGE_REJECTED",
    "negative-secret": "NEGATIVE_SECRET_REJECTED",
    "negative-token": "NEGATIVE_TOKEN_REJECTED",
  }[mode];
  const successful = mode === "positive"
    ? result.record.capability === "proven"
    : result.record.capability === "failed" && result.record.failure?.expected === true && result.record.failure?.code === expected;
  return { exitCode: successful ? 0 : 2, format: "json", value: receipt(result, root) };
}

export function codexGatewayPreflightCliError(error) {
  const known = error instanceof CodexGatewayPreflightError || error instanceof CodexPackageError;
  return {
    acceptance_effect: null,
    authority: "machine-capability-only",
    error: {
      code: known ? error.code : "CODEX_GATEWAY_PREFLIGHT_CLI_FAILURE",
      message: known ? error.message : "Codex gateway preflight command failed",
    },
    evidence_eligible: false,
    kind: "codex-gateway-capability-preflight-error",
  };
}

export async function runCodexGatewayPreflightCli({
  arguments_: argv = [],
  stdout = process.stdout,
  stderr = process.stderr,
  brainRoot = DEFAULT_CODEX_GATEWAY_BRAIN_ROOT,
} = {}) {
  try {
    const options = parseCodexGatewayPreflightArguments(argv);
    const result = await executeCodexGatewayPreflightCommand({ options, brainRoot });
    stdout.write(result.format === "json" ? serializeCanonicalJson(result.value) : `${result.value}\n`);
    return result.exitCode;
  } catch (error) {
    stderr.write(serializeCanonicalJson(codexGatewayPreflightCliError(error)));
    return error instanceof CodexGatewayPreflightError || error instanceof CodexPackageError ? 2 : 1;
  }
}
