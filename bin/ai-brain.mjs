#!/usr/bin/env node

const minimumNodeMajor = 22;
const currentNodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);

if (!Number.isInteger(currentNodeMajor) || currentNodeMajor < minimumNodeMajor) {
  process.stderr.write(
    `${JSON.stringify({
      kind: "brain-cli-error",
      authority: "context-only",
      acceptance_effect: null,
      read_only: true,
      error: {
        code: "UNSUPPORTED_NODE_VERSION",
        message: `AI Development Brain requires Node.js ${minimumNodeMajor} or newer`,
      },
    })}\n`,
  );
  process.exitCode = 1;
} else {
  const { runBrainCli } = await import("../src/brain/cli.mjs");
  process.exitCode = await runBrainCli({ arguments_: process.argv.slice(2) });
}
