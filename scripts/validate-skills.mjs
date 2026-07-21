#!/usr/bin/env node

import { fileURLToPath } from "node:url";

import { validateSkillSet } from "../src/integrations/skill-set.mjs";

const skillsRoot = fileURLToPath(new URL("../integrations/skills/", import.meta.url));

try {
  const result = await validateSkillSet({ skillsRoot });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.valid) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${JSON.stringify({
    kind: "brain-skill-set-validation-error",
    authority: "structural-only",
    acceptance_effect: null,
    canonical_memory_write: false,
    error: { code: "SKILL_VALIDATION_FAILURE", message: error.message },
  })}\n`);
  process.exitCode = 1;
}
