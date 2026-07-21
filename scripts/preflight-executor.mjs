#!/usr/bin/env node

const minimumNodeMajor = 22;
const currentNodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);

if (!Number.isInteger(currentNodeMajor) || currentNodeMajor < minimumNodeMajor) {
  process.stderr.write(
    `${JSON.stringify({
      acceptance_effect: null,
      authority: "machine-capability-only",
      error: {
        code: "UNSUPPORTED_NODE_VERSION",
        message: `AI Development Brain executor preflight requires Node.js ${minimumNodeMajor} or newer`,
      },
      evidence_eligible: false,
      kind: "executor-isolation-preflight-error",
    })}\n`,
  );
  process.exitCode = 1;
} else {
  const { runPreflightCli } = await import("../src/benchmark/isolation-preflight-cli.mjs");
  process.exitCode = await runPreflightCli({ arguments_: process.argv.slice(2) });
}
