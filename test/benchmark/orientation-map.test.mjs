import { deepEqual, equal, ok } from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildOrientationMap,
  verifyOrientationMap,
} from "../../src/benchmark/orientation-map.mjs";

async function createRepository() {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-orientation-map-"));
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "node_modules", "ignored"), { recursive: true });
  await Promise.all([
    writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "orientation-fixture",
        version: "1.0.0",
        type: "module",
        imports: { "#*": "./src/*" },
        scripts: { test: "node --test", build: "node build.mjs", unrelated: "echo x" },
      }),
    ),
    writeFile(
      join(root, "src", "a.mjs"),
      'import value from "./b.mjs";\n/** Returns the fixture value without storing the function body. */\nexport function alpha() { return value; }\n',
    ),
    writeFile(join(root, "src", "b.mjs"), "export default 42;\n"),
    writeFile(join(root, "README.md"), "# Fixture\n\n## Architecture\n"),
    writeFile(join(root, ".env"), "SECRET_SHOULD_NOT_BE_PARSED=true\n"),
    writeFile(join(root, "node_modules", "ignored", "index.mjs"), "export const ignored = true;\n"),
  ]);
  return root;
}

test("orientation map is deterministic, uniform, and contains no source bodies", async (context) => {
  const repository = await createRepository();
  context.after(async () => {
    ok(resolve(repository).startsWith(resolve(tmpdir())));
    await rm(repository, { recursive: true, force: true });
  });

  const first = await buildOrientationMap(repository);
  const second = await buildOrientationMap(repository);

  deepEqual(first, second);
  equal(verifyOrientationMap(first), true);
  equal(first.algorithm, "uniform-orientation-map-v2");
  equal(first.extraction.source_bodies_stored, false);
  equal(first.files.some((file) => file.path.includes("node_modules")), false);
  deepEqual(
    first.files.map((file) => file.path),
    [".env", "README.md", "package.json", "src/a.mjs", "src/b.mjs"],
  );

  const sensitive = first.files.find((file) => file.path === ".env");
  equal(sensitive.parsed, false);
  deepEqual(sensitive.imports, []);
  deepEqual(sensitive.exports, []);

  const module = first.files.find((file) => file.path === "src/a.mjs");
  deepEqual(module.imports, ["./b.mjs"]);
  deepEqual(module.resolved_imports, ["src/b.mjs"]);
  deepEqual(module.exports, ["alpha"]);
  deepEqual(module.docstrings, ["Returns the fixture value without storing the function body."]);
  equal(Object.hasOwn(module, "content"), false);
});
