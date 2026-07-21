import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serializeCanonicalJson } from "./evidence-bundle.mjs";
import {
  loadGatewayPreflightPlan,
  runGatewayPreflight,
  verifyGatewayPreflightRecord,
} from "./gateway-preflight.mjs";
import { GatewayPreflightError } from "./gateway-preflight-policy.mjs";

export const GATEWAY_PREFLIGHT_CLI_VERSION = "0.1.0";
export const DEFAULT_GATEWAY_BRAIN_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const HELP = `AI Development Brain offline model-gateway capability preflight ${GATEWAY_PREFLIGHT_CLI_VERSION}

Usage:
  node scripts/preflight-gateway.mjs plan
  node scripts/preflight-gateway.mjs run [--pull-base] [--docker <absolute-path>]
  node scripts/preflight-gateway.mjs negative-network [--pull-base] [--docker <absolute-path>]
  node scripts/preflight-gateway.mjs negative-secret [--pull-base] [--docker <absolute-path>]
  node scripts/preflight-gateway.mjs negative-artifact
  node scripts/preflight-gateway.mjs verify --record <directory>

run builds and inspects an offline executor/gateway/fake-upstream topology on two fresh internal Docker networks. It uses only synthetic credentials and responses. negative-network and negative-secret must be rejected before any container starts. negative-artifact proves that secret-bearing bytes are rejected before persistence.

All outputs are machine-capability-only. They do not run Codex, contact a provider, use a real credential, prove TLS or general egress policy, create per-attempt isolation evidence, change benchmark flags, or make evidence eligible.`;

const COMMANDS = Object.freeze({
  "negative-artifact": new Set(),
  "negative-network": new Set(["docker", "pull-base"]),
  "negative-secret": new Set(["docker", "pull-base"]),
  plan: new Set(),
  run: new Set(["docker", "pull-base"]),
  verify: new Set(["record"]),
});

function invalid(message) {
  return new GatewayPreflightError("INVALID_ARGUMENT", message);
}

export function parseGatewayPreflightArguments(arguments_) {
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
    if (name === "pull-base") {
      if (separator !== -1) throw invalid("--pull-base is a flag");
      values[name] = true;
      continue;
    }
    let value = separator === -1 ? arguments_[++index] : argument.slice(separator + 1);
    if (!value || value.startsWith("--")) throw invalid(`--${name} requires a value`);
    values[name] = value;
  }
  if (command === "verify" && !values.record) throw invalid("verify requires --record <directory>");
  if (values.docker && !isAbsolute(values.docker)) throw invalid("--docker must be absolute");
  return { command, docker: values.docker, pullBase: values["pull-base"] === true, record: values.record };
}

function receipt(result, brainRoot) {
  return {
    acceptance_effect: null,
    authority: "machine-capability-only",
    capability: result.record.capability,
    evidence_eligible: false,
    failure: result.record.failure,
    kind: "model-gateway-capability-preflight-receipt",
    mode: result.record.mode,
    record_directory: relative(brainRoot, result.directory).replaceAll("\\", "/"),
    record_sha256: result.record_sha256,
    run_id: result.record.run_id,
    verified: result.verification.valid,
  };
}

export async function executeGatewayPreflightCommand({ options, brainRoot = DEFAULT_GATEWAY_BRAIN_ROOT }) {
  const root = resolve(brainRoot);
  if (options.command === "help") return { exitCode: 0, format: "text", value: HELP };
  if (options.command === "version") return { exitCode: 0, format: "text", value: GATEWAY_PREFLIGHT_CLI_VERSION };
  if (options.command === "plan") return { exitCode: 0, format: "json", value: await loadGatewayPreflightPlan({ brainRoot: root }) };
  if (options.command === "verify") return { exitCode: 0, format: "json", value: await verifyGatewayPreflightRecord({ directory: resolve(options.record) }) };
  const mode = options.command === "run" ? "positive" : options.command;
  const result = await runGatewayPreflight({ brainRoot: root, dockerExecutable: options.docker ? resolve(options.docker) : null, mode, pullBase: options.pullBase });
  const expected = {
    "negative-artifact": "NEGATIVE_ARTIFACT_REJECTED",
    "negative-network": "NEGATIVE_NETWORK_REJECTED",
    "negative-secret": "NEGATIVE_SECRET_REJECTED",
  }[mode];
  const successful = mode === "positive"
    ? result.record.capability === "proven"
    : result.record.capability === "failed" && result.record.failure?.expected === true && result.record.failure?.code === expected;
  return { exitCode: successful ? 0 : 2, format: "json", value: receipt(result, root) };
}

export function gatewayPreflightCliError(error) {
  const known = error instanceof GatewayPreflightError;
  return {
    acceptance_effect: null,
    authority: "machine-capability-only",
    error: { code: known ? error.code : "GATEWAY_PREFLIGHT_CLI_FAILURE", message: known ? error.message : "gateway preflight command failed" },
    evidence_eligible: false,
    kind: "model-gateway-capability-preflight-error",
  };
}

export async function runGatewayPreflightCli({ arguments_: argv = [], stdout = process.stdout, stderr = process.stderr, brainRoot = DEFAULT_GATEWAY_BRAIN_ROOT } = {}) {
  try {
    const options = parseGatewayPreflightArguments(argv);
    const result = await executeGatewayPreflightCommand({ options, brainRoot });
    stdout.write(result.format === "json" ? serializeCanonicalJson(result.value) : `${result.value}\n`);
    return result.exitCode;
  } catch (error) {
    stderr.write(serializeCanonicalJson(gatewayPreflightCliError(error)));
    return error instanceof GatewayPreflightError ? 2 : 1;
  }
}
