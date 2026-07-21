#!/usr/bin/env node

const minimumNodeMajor = 22;
const currentNodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);

if (!Number.isInteger(currentNodeMajor) || currentNodeMajor < minimumNodeMajor) {
  process.stderr.write(
    `${JSON.stringify({
      acceptance_effect: null,
      authority: "qualification-only",
      error: {
        code: "UNSUPPORTED_NODE_VERSION",
        message: `AI Development Brain shakedown qualification requires Node.js ${minimumNodeMajor} or newer`,
      },
      evidence_eligible: false,
      kind: "shakedown-judge-qualification-error",
      qualification_only: true,
    })}\n`,
  );
  process.exitCode = 1;
} else {
  const { runShakedownQualificationCli } = await import(
    "../src/benchmark/shakedown-qualification-cli.mjs"
  );
  process.exitCode = await runShakedownQualificationCli({ arguments_: process.argv.slice(2) });
}
