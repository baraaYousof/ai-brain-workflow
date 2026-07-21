#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SkillInstallerError, installBrainSkills } from "../src/integrations/skill-installer.mjs";

const HELP = `AI Development Brain skill installer 0.1.0

Usage:
  node scripts/install-skills.mjs --target <agent-skill-directory> [--mode <link|copy>] [--dry-run] [--add-missing]

The target is explicit and installation is create-only. Existing skill directories are never replaced.
--add-missing accepts only existing links that already resolve to this checkout, then adds the missing links.
Dry-run reports pending entries and performs no writes. A target-directory link or junction must resolve to a directory.
Link mode keeps this checkout as the single source of truth. Copy mode requires AI_BRAIN_HOME to point here.
No agent settings, environment variables, MCP servers, or external services are changed.`;

function parseArguments(arguments_) {
  if (arguments_.length === 0 || ["help", "--help", "-h"].includes(arguments_[0])) return { command: "help" };
  const values = Object.create(null);
  let dryRun = false;
  let addMissing = false;
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--dry-run") {
      if (dryRun) throw new SkillInstallerError("INVALID_ARGUMENT", "--dry-run may be provided only once");
      dryRun = true;
      continue;
    }
    if (argument === "--add-missing") {
      if (addMissing) throw new SkillInstallerError("INVALID_ARGUMENT", "--add-missing may be provided only once");
      addMissing = true;
      continue;
    }
    if (!["--target", "--mode"].includes(argument)) throw new SkillInstallerError("INVALID_ARGUMENT", `unknown argument: ${argument}`);
    if (Object.hasOwn(values, argument)) throw new SkillInstallerError("INVALID_ARGUMENT", `${argument} may be provided only once`);
    if (index + 1 >= arguments_.length || arguments_[index + 1].startsWith("--")) {
      throw new SkillInstallerError("INVALID_ARGUMENT", `${argument} requires a value`);
    }
    values[argument] = arguments_[index + 1];
    index += 1;
  }
  if (!values["--target"]) throw new SkillInstallerError("INVALID_ARGUMENT", "--target is required");
  return { command: "install", target: values["--target"], mode: values["--mode"] ?? "link", dryRun, addMissing };
}

try {
  const options = parseArguments(process.argv.slice(2));
  if (options.command === "help") {
    process.stdout.write(`${HELP}\n`);
  } else {
    const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
    const result = await installBrainSkills({
      sourceRoot: resolve(repositoryRoot, "integrations", "skills"),
      targetRoot: resolve(process.cwd(), options.target),
      mode: options.mode,
      dryRun: options.dryRun,
      addMissing: options.addMissing,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  process.stderr.write(`${JSON.stringify({
    kind: "brain-skill-installation-error",
    authority: "user-requested-local-integration",
    acceptance_effect: null,
    canonical_memory_write: false,
    error: {
      code: error instanceof SkillInstallerError ? error.code : "SKILL_INSTALLATION_FAILURE",
      message: error instanceof SkillInstallerError ? error.message : "skill installation failed",
    },
  })}\n`);
  process.exitCode = error instanceof SkillInstallerError ? 2 : 1;
}
