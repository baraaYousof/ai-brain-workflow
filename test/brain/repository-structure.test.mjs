import { equal, rejects } from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { RepositoryStructureError, checkRepositoryStructure } from "../../src/engineering/repository-structure.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("the production repository exposes its declared human-review surface", async () => {
  const result = await checkRepositoryStructure({ repository: repositoryRoot });
  equal(result.status, "pass");
  equal(result.semantic_quality_verified, false);
  equal(result.entrypoint_count >= 4, true);
});

test("missing reviewer entrypoints and foreign paths fail closed", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "brain-structure-"));
  try {
    for (const directory of ["src", "test", "bin", "scripts", "docs"]) await mkdir(join(fixture, directory), { recursive: true });
    for (const file of ["README.md", "AGENTS.md", "PROJECT_CONSTITUTION.md", "package.json", "docs/architecture.md"]) {
      await writeFile(join(fixture, ...file.split("/")), await readFile(join(repositoryRoot, ...file.split("/")), "utf8"), "utf8");
    }
    for (const file of ["bin/ai-brain.mjs", "scripts/project-draft.mjs", "scripts/feature-work.mjs", "scripts/code-nav.mjs"]) {
      await writeFile(join(fixture, ...file.split("/")), "// fixture entrypoint\n", "utf8");
    }
    const constitutionPath = join(fixture, "PROJECT_CONSTITUTION.md");
    const constitution = await readFile(constitutionPath, "utf8");
    await writeFile(constitutionPath, constitution.replace('"docs/architecture.md"', '"docs/missing-architecture.md"'), "utf8");
    await rejects(
      () => checkRepositoryStructure({ repository: fixture }),
      (error) => error instanceof RepositoryStructureError && ["INVALID_ARCHITECTURE_MAP", "MISSING_DECLARED_PATH"].includes(error.code),
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
