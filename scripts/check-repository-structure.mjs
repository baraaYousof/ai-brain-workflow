#!/usr/bin/env node

import { resolve } from "node:path";

import { RepositoryStructureError, checkRepositoryStructure } from "../src/engineering/repository-structure.mjs";

try {
  const result = await checkRepositoryStructure({ repository: resolve(process.argv[2] ?? process.cwd()) });
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const known = error instanceof RepositoryStructureError;
  process.stderr.write(`${JSON.stringify({
    kind: "repository-structure-error",
    error: {
      code: known ? error.code : "REPOSITORY_STRUCTURE_FAILURE",
      message: known ? error.message : "Repository structure check failed",
    },
  })}\n`);
  process.exitCode = known ? 2 : 1;
}
