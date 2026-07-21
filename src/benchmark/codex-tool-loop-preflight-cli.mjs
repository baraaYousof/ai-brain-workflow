import { isAbsolute, join, resolve } from "node:path";

import { fetchCodexPackage } from "./codex-package.mjs";
import {
  loadCodexToolLoopPreflightPlan,
  runCodexToolLoopPreflight,
  verifyCodexToolLoopPreflightRecord,
} from "./codex-tool-loop-preflight.mjs";

const USAGE = `Usage:
  node scripts/preflight-codex-tool-loop.mjs plan
  node scripts/preflight-codex-tool-loop.mjs fetch [--cache <absolute-directory>]
  node scripts/preflight-codex-tool-loop.mjs run --package <absolute-tarball> [--docker <absolute-path>]
  node scripts/preflight-codex-tool-loop.mjs verify --record <absolute-directory>

This proves one scripted synthetic Codex shell-tool loop only. It uses no hosted provider or real credential and cannot make benchmark, production, or quality-percentage claims.`;

function parseOptions(arguments_) {
  const options = {};
  for (let index = 0; index < arguments_.length; index += 2) {
    const key = arguments_[index];
    const value = arguments_[index + 1];
    if (!new Set(["--cache", "--docker", "--package", "--record"]).has(key) ||
        typeof value !== "string" || value === "") throw new Error(USAGE);
    if (Object.hasOwn(options, key)) throw new Error(USAGE);
    options[key] = value;
  }
  return options;
}

function requireAbsolute(value, label) {
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error(`${label} must be absolute\n\n${USAGE}`);
  return resolve(value);
}

export async function runCodexToolLoopPreflightCli({
  argv = process.argv.slice(2),
  brainRoot,
  writeOut = (value) => process.stdout.write(value),
  operations = {
    fetch: fetchCodexPackage,
    plan: loadCodexToolLoopPreflightPlan,
    run: runCodexToolLoopPreflight,
    verify: verifyCodexToolLoopPreflightRecord,
  },
} = {}) {
  const [command, ...rest] = argv;
  const options = parseOptions(rest);
  let result;
  if (command === "plan" && rest.length === 0) {
    result = await operations.plan({ brainRoot });
  } else if (command === "fetch") {
    if (Object.keys(options).some((key) => key !== "--cache")) throw new Error(USAGE);
    const cacheRoot = options["--cache"]
      ? requireAbsolute(options["--cache"], "--cache")
      : join(brainRoot, ".derived", "npm-cache");
    result = await operations.fetch({ cacheRoot });
  } else if (command === "run") {
    if (!options["--package"] || Object.keys(options).some((key) => !new Set(["--package", "--docker"]).has(key))) {
      throw new Error(USAGE);
    }
    result = await operations.run({
      brainRoot,
      packagePath: requireAbsolute(options["--package"], "--package"),
      dockerExecutable: options["--docker"] ? requireAbsolute(options["--docker"], "--docker") : null,
    });
  } else if (command === "verify") {
    if (!options["--record"] || Object.keys(options).length !== 1) throw new Error(USAGE);
    result = await operations.verify({ directory: requireAbsolute(options["--record"], "--record") });
  } else {
    throw new Error(USAGE);
  }
  writeOut(`${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export { USAGE as CODEX_TOOL_LOOP_PREFLIGHT_USAGE };
