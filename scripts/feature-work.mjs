#!/usr/bin/env node

const minimumNodeMajor = 22;
const currentNodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);

if (!Number.isInteger(currentNodeMajor) || currentNodeMajor < minimumNodeMajor) {
  process.stderr.write(
    `${JSON.stringify({
      kind: "feature-work-cli-error",
      authority: "delivery-proposal-only",
      acceptance_effect: null,
      canonical_memory_write: false,
      reported_observations_only: true,
      error: {
        code: "UNSUPPORTED_NODE_VERSION",
        message: `AI Development Brain feature delivery requires Node.js ${minimumNodeMajor} or newer`,
      },
    })}\n`,
  );
  process.exitCode = 1;
} else {
  const { runFeatureWorkCli } = await import("../src/delivery/cli.mjs");
  process.exitCode = await runFeatureWorkCli({ arguments_: process.argv.slice(2) });
}
