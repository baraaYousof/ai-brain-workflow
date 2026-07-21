#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runCodexToolLoopPreflightCli } from "../src/benchmark/codex-tool-loop-preflight-cli.mjs";

const brainRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

runCodexToolLoopPreflightCli({ brainRoot }).catch((error) => {
  process.stderr.write(`${JSON.stringify({
    kind: "codex-tool-loop-integration-preflight-error",
    code: error?.code ?? "FAILED",
    message: String(error?.message ?? "Codex tool-loop preflight failed"),
  })}\n`);
  process.exitCode = 1;
});
