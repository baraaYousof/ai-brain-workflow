#!/usr/bin/env node

const minimumNodeMajor = 22;
const currentNodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);

if (!Number.isInteger(currentNodeMajor) || currentNodeMajor < minimumNodeMajor) {
  process.stderr.write(
    `${JSON.stringify({
      kind: "planning-cli-error",
      authority: "proposal-only",
      acceptance_effect: null,
      canonical_memory_write: false,
      error: {
        code: "UNSUPPORTED_NODE_VERSION",
        message: `AI Development Brain project shaping requires Node.js ${minimumNodeMajor} or newer`,
      },
    })}\n`,
  );
  process.exitCode = 1;
} else {
  const { runProjectDraftCli } = await import("../src/planning/cli.mjs");
  process.exitCode = await runProjectDraftCli({ arguments_: process.argv.slice(2) });
}
