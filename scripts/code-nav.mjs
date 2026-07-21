#!/usr/bin/env node

const minimumNodeMajor = 22;
const currentNodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);

if (!Number.isInteger(currentNodeMajor) || currentNodeMajor < minimumNodeMajor) {
  process.stderr.write(
    `${JSON.stringify({
      acceptance_effect: null,
      authority: "derived-navigation-only",
      canonical_memory_write: false,
      error: {
        code: "UNSUPPORTED_NODE_VERSION",
        message: `AI Development Brain Code Layer Navigator requires Node.js ${minimumNodeMajor} or newer`,
      },
      kind: "code-nav-cli-error",
    })}\n`,
  );
  process.exitCode = 1;
} else {
  const { runCodeNavigatorCli } = await import("../src/navigator/cli.mjs");
  process.exitCode = await runCodeNavigatorCli({ arguments_: process.argv.slice(2) });
}
