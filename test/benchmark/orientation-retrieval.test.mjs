import { deepEqual, equal, match, ok } from "node:assert/strict";
import { readFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildOrientationMap } from "../../src/benchmark/orientation-map.mjs";
import {
  formatOrientationPacket,
  retrieveOrientation,
  verifyOrientationPacket,
} from "../../src/benchmark/orientation-retrieval.mjs";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(
  await readFile(resolve(testDirectory, "..", "..", "benchmark", "retrieval-config.json"), "utf8"),
);

async function createRepository() {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-orientation-retrieval-"));
  for (const directory of ["src/report", "src/main", "tools/schema", "src/unrelated"]) {
    await mkdir(join(root, directory), { recursive: true });
  }
  await Promise.all([
    writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "retrieval-fixture",
        type: "module",
        imports: { "#*": "./src/*" },
        scripts: { build: "node build.mjs", test: "node --test", release: "publish" },
      }),
    ),
    writeFile(
      join(root, "src/report/index.mjs"),
      'import json from "./json.mjs";\nexport function getReporter() { return json; }\n',
    ),
    writeFile(
      join(root, "src/report/json.mjs"),
      "export default function jsonReporter(value) { return JSON.stringify(value); }\n",
    ),
    writeFile(
      join(root, "src/main/report-wrap.mjs"),
      'import { getReporter } from "#report/index.mjs";\nexport function reportWrap() { return getReporter(); }\n',
    ),
    writeFile(
      join(root, "tools/schema/output-type.mjs"),
      "export const outputTypes = ['json'];\n",
    ),
    writeFile(join(root, "src/unrelated/random.mjs"), "export const banana = true;\n"),
  ]);
  return root;
}

test("retrieval is deterministic, bounded, hashed, and graph-aware", async (context) => {
  const repository = await createRepository();
  context.after(async () => {
    ok(resolve(repository).startsWith(resolve(tmpdir())));
    await rm(repository, { recursive: true, force: true });
  });

  const map = await buildOrientationMap(repository);
  const query = "Add a built-in reporter output type and update its schema and registry";
  const first = retrieveOrientation(map, query, config);
  const second = retrieveOrientation(map, query, config);

  deepEqual(first, second);
  equal(verifyOrientationPacket(first), true);
  ok(first.slices.length <= config.limit);
  ok(first.slices.some((slice) => slice.path === "src/report/index.mjs"));
  ok(first.slices.some((slice) => slice.path === "tools/schema/output-type.mjs"));
  ok(first.slices.some((slice) => slice.path === "src/main/report-wrap.mjs"));
  equal(first.slices.some((slice) => slice.path === "src/unrelated/random.mjs"), false);
  deepEqual(Object.keys(first.project_commands), ["build", "test"]);

  const markdown = formatOrientationPacket(first);
  match(markdown, /Deterministic repository orientation context/);
  match(markdown, /slice:file:src\/report\/index\.mjs/);
  equal(markdown.includes("JSON.stringify(value)"), false);
});
