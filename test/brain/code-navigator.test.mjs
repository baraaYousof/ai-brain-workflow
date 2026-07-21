import { strict as assert } from "node:assert";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, test } from "node:test";

import {
  CodeNavigatorError,
  canonicalJson,
  createCodeNavigatorService,
  scanJavaScriptModule,
} from "../../src/navigator/code-navigator.mjs";
import {
  parseCodeNavigatorArguments,
  runCodeNavigatorCli,
} from "../../src/navigator/cli.mjs";

const temporaryRoots = [];
const FIXED_TIME = new Date("2026-07-19T12:00:00.000Z");

afterEach(async () => {
  while (temporaryRoots.length > 0) await rm(temporaryRoots.pop(), { force: true, recursive: true });
});

async function writeFixture(root, path, content) {
  const destination = join(root, ...path.split("/"));
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
  return destination;
}

async function fixture(files = {}) {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-code-nav-"));
  temporaryRoots.push(root);
  const repository = join(root, "repository");
  const vault = join(root, "vault");
  const store = join(root, "store");
  await mkdir(repository);
  await mkdir(vault);
  await writeFixture(vault, "Home.md", [
    "---",
    "id: fixture-home",
    "kind: index",
    "status: active",
    "tags:",
    "  - fixture",
    "---",
    "",
    "# Fixture vault",
    "",
  ].join("\n"));
  const defaultFiles = {
    "package.json": `${JSON.stringify({ main: "./src/index.js", name: "fixture" }, null, 2)}\n`,
    "src/index.js": "import { value } from './lib.js';\nexport { value };\n",
    "src/lib.js": "export const value = 1;\n",
    "test/index.test.js": "import '../src/index.js';\n",
  };
  for (const [path, content] of Object.entries({ ...defaultFiles, ...files })) {
    if (content !== null) await writeFixture(repository, path, content);
  }
  return { repository, root, store, vault };
}

async function serviceFor(setup, options = {}) {
  let nonce = 0;
  return await createCodeNavigatorService({
    brainRoot: setup.root,
    clock: () => new Date(FIXED_TIME),
    nonceFactory: () => String(++nonce).padStart(16, "0"),
    storeRoot: setup.store,
    vaultRoot: setup.vault,
    ...options,
  });
}

async function repositoryId(setup) {
  const registry = JSON.parse(await readFile(join(setup.store, "registry.json"), "utf8"));
  return Object.keys(registry.repositories)[0];
}

async function currentPointer(setup) {
  const repoId = await repositoryId(setup);
  return JSON.parse(await readFile(join(setup.store, repoId, "current.json"), "utf8"));
}

function captureStream() {
  const stream = new PassThrough();
  let text = "";
  stream.on("data", (chunk) => {
    text += chunk.toString("utf8");
  });
  return { stream, text: () => text };
}

test("the lexical scanner ignores comments, strings, templates, and regular expressions", () => {
  const source = [
    "// import x from './comment.js'",
    "const text = \"require('./string.js')\";",
    "const expression = /import y from '.\\/regex.js'/;",
    "function regexAfterReturn() { return /require('regex-return')/; }",
    "const template = `import('./template.js')`;",
    "import value from './real.js';",
    "export { value as publicValue } from './reexport.js';",
    "const dynamic = import('./dynamic.js');",
    "const common = require('external-package');",
    "tool.import('./method.js');",
    "tool.require('./method-require.js');",
    "export const answer = 42;",
  ].join("\n");
  const result = scanJavaScriptModule(source);
  assert.deepEqual(result.imports.map((item) => item.specifier), [
    "./dynamic.js",
    "./real.js",
    "./reexport.js",
    "external-package",
  ]);
  assert.deepEqual(result.exports.map((item) => item.name), ["answer", "publicValue"]);
});

test("init publishes one deterministic, trusted generation with bounded queries", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  const initialized = await service.init({ repository: setup.repository });
  assert.equal(initialized.generation, 1);
  assert.equal(initialized.files, 4);
  assert.match(initialized.manifest_sha256, /^[0-9a-f]{64}$/u);

  const status = await service.status({ repository: setup.repository });
  assert.equal(status.initialized, true);
  assert.equal(status.freshness, "match");
  assert.equal(status.trusted, true);

  const search = await service.search({ repository: setup.repository, query: "index" });
  assert.equal(search.trusted, true);
  assert.ok(search.payload.results.some((item) => item.path === "src/index.js"));
  const neighbors = await service.neighbors({ repository: setup.repository, path: "src/index.js" });
  assert.ok(neighbors.payload.edges.some((edge) => edge.type === "imports"));
  const context = await service.context({ repository: setup.repository, seeds: ["src/index.js"] });
  assert.ok(context.payload.nodes.some((node) => node.path === "src/lib.js"));
  assert.equal(context.authority, "derived-navigation-only");
  assert.equal(context.acceptance_effect, null);
});

test("generation artifacts are byte-identical across independent stores", async () => {
  const setup = await fixture();
  const first = await serviceFor(setup);
  await first.init({ repository: setup.repository });
  const firstId = await repositoryId(setup);
  const firstDirectory = join(setup.store, firstId, "gen-000001");
  const firstBytes = await Promise.all(["manifest.json", "units.jsonl", "graph.json"].map((name) => readFile(join(firstDirectory, name))));

  const secondStore = join(setup.root, "second-store");
  const second = await serviceFor({ ...setup, store: secondStore });
  await second.init({ repository: setup.repository });
  const secondDirectory = join(secondStore, firstId, "gen-000001");
  const secondBytes = await Promise.all(["manifest.json", "units.jsonl", "graph.json"].map((name) => readFile(join(secondDirectory, name))));
  assert.deepEqual(secondBytes, firstBytes);
});

test("duplicate init is create-only and a stat-match refresh creates no generation", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  await assert.rejects(
    service.init({ repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && error.code === "ALREADY_INITIALIZED",
  );
  const refreshed = await service.refresh({ repository: setup.repository });
  assert.equal(refreshed.changed, false);
  assert.equal(refreshed.mode, "stat-match");
  const repoId = await repositoryId(setup);
  const generations = (await readdir(join(setup.store, repoId))).filter((name) => name.startsWith("gen-"));
  assert.deepEqual(generations, ["gen-000001"]);
});

test("touch-only refresh updates volatile freshness without creating a generation", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  const before = await currentPointer(setup);
  const path = join(setup.repository, "src", "lib.js");
  const information = await stat(path);
  await utimes(path, information.atime, new Date(information.mtimeMs + 5000));
  const stale = await service.status({ repository: setup.repository });
  assert.equal(stale.freshness, "stale");
  const refreshed = await service.refresh({ repository: setup.repository });
  assert.equal(refreshed.mode, "content-noop-pointer-refresh");
  assert.equal(refreshed.generation, 1);
  const after = await currentPointer(setup);
  assert.equal(after.generation, 1);
  assert.notEqual(after.volatile.stat_digest, before.volatile.stat_digest);
  assert.equal((await service.status({ repository: setup.repository })).trusted, true);
});

test("content refresh reuses unchanged units, re-derives edges, and reports rename as delete plus add", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  const oldPath = join(setup.repository, "src", "lib.js");
  const renamedPath = join(setup.repository, "src", "renamed.js");
  const bytes = await readFile(oldPath);
  await rm(oldPath);
  await writeFile(renamedPath, bytes);
  await writeFile(join(setup.repository, "src", "index.js"), "import { value } from './renamed.js';\nexport { value };\n");

  const refreshed = await service.refresh({ repository: setup.repository });
  assert.equal(refreshed.generation, 2);
  assert.ok(refreshed.added.includes("src/renamed.js"));
  assert.ok(refreshed.deleted.includes("src/lib.js"));
  assert.equal(refreshed.probable_renames.length, 1);
  assert.ok(refreshed.units_reused >= 2);
  const context = await service.context({ repository: setup.repository, seeds: ["src/index.js"] });
  assert.ok(context.payload.nodes.some((node) => node.path === "src/renamed.js"));
  assert.ok(!context.payload.nodes.some((node) => node.path === "src/lib.js"));
});

test("trusted queries fail closed on drift while diagnostic stale packets remain explicit", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  await writeFile(join(setup.repository, "src", "lib.js"), "export const value = 2;\n");
  await assert.rejects(
    service.search({ repository: setup.repository, query: "lib" }),
    (error) => error instanceof CodeNavigatorError && error.code === "STALE_GRAPH",
  );
  const diagnostic = await service.search({ allowStale: true, repository: setup.repository, query: "lib" });
  assert.equal(diagnostic.trusted, false);
  assert.equal(diagnostic.staleness, "stale");
  await service.refresh({ repository: setup.repository });
  assert.equal((await service.search({ repository: setup.repository, query: "lib" })).trusted, true);
});

test("deep verification detects the documented same-size same-mtime probe gap and verified refresh repairs it", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  const path = join(setup.repository, "src", "lib.js");
  const before = await stat(path);
  const original = await readFile(path, "utf8");
  const replacement = original.replace("1", "9");
  assert.equal(Buffer.byteLength(replacement), Buffer.byteLength(original));
  await writeFile(path, replacement);
  await utimes(path, before.atime, before.mtime);
  assert.ok(["match", "stale"].includes((await service.status({ repository: setup.repository })).freshness));
  assert.equal((await service.status({ repository: setup.repository, verify: true })).freshness, "stale");
  const refreshed = await service.refresh({ repository: setup.repository, verify: true });
  assert.equal(refreshed.generation, 2);
  assert.equal((await service.status({ repository: setup.repository, verify: true })).freshness, "verified");
});

test("repository bounds fail closed without publishing partial graph state", async () => {
  const setup = await fixture({ "src/extra.js": "export const extra = true;\n" });
  const service = await serviceFor(setup, { limits: { max_files: 2 } });
  await assert.rejects(
    service.init({ repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && error.code === "BOUNDS_EXCEEDED",
  );
  const repoId = await repositoryId(setup);
  const names = await readdir(join(setup.store, repoId));
  assert.ok(!names.some((name) => name.startsWith("gen-")));
});

test("projection emits bounded valid Markdown, Base, and JSON Canvas with slugged filenames", async () => {
  const setup = await fixture({ "evil]]/module.js": "export const safe = true;\n" });
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  const projected = await service.project({ repository: setup.repository, vault: setup.vault });
  const directory = join(setup.vault, ...projected.vault_directory.split("/"));
  const names = await readdir(directory);
  assert.ok(names.includes("Repository.md"));
  assert.ok(names.includes("Impact.canvas"));
  assert.ok(names.every((name) => !name.includes("]]")));
  const canvas = JSON.parse(await readFile(join(directory, "Impact.canvas"), "utf8"));
  const nodeIds = new Set(canvas.nodes.map((node) => node.id));
  assert.equal(nodeIds.size, canvas.nodes.length);
  assert.ok(canvas.edges.every((edge) => nodeIds.has(edge.fromNode) && nodeIds.has(edge.toNode)));
  const base = await readFile(join(setup.vault, "70 Derived", "Code", "Code Modules.base"), "utf8");
  assert.match(base, /derived_code_nav == true/u);
  assert.ok(names.filter((name) => name.endsWith(".md")).length <= 51);
});

test("CLI parsing is explicit, supports repeated seeds, and emits stable errors without stacks", async () => {
  assert.deepEqual(
    parseCodeNavigatorArguments(["context", "--repo", ".", "--seed", "a.js", "--seed=b.js", "--verify"]),
    {
      allowStale: false,
      command: "context",
      confirm: undefined,
      depth: undefined,
      id: undefined,
      limit: undefined,
      maxBytes: undefined,
      path: undefined,
      query: undefined,
      repository: ".",
      seeds: ["a.js", "b.js"],
      store: undefined,
      vault: undefined,
      verify: true,
    },
  );
  assert.throws(() => parseCodeNavigatorArguments(["search", "--repo", "."]), /requires --query/u);

  const output = captureStream();
  const errors = captureStream();
  const code = await runCodeNavigatorCli({
    arguments_: ["search", "--repo", ".", "--query", "-"],
    cwd: "Z:\\path-that-does-not-exist",
    stdin: Readable.from(["query"]),
    stdout: output.stream,
    stderr: errors.stream,
  });
  assert.equal(code, 2);
  const error = JSON.parse(errors.text());
  assert.equal(error.error.code, "INVALID_REPOSITORY");
  assert.ok(!errors.text().includes("stack"));
});

test("navigator implementation imports no subprocess, network, worker, or provider client", async () => {
  const source = [
    await readFile(new URL("../../src/navigator/code-navigator.mjs", import.meta.url), "utf8"),
    await readFile(new URL("../../src/navigator/cli.mjs", import.meta.url), "utf8"),
  ].join("\n");
  assert.doesNotMatch(source, /node:child_process|node:worker_threads|\bfetch\s*\(|@anthropic|openai|google-generative/u);
});

test("a published generation without a pointer is recoverable but remains stale until refresh", async () => {
  const setup = await fixture();
  let injected = false;
  const service = await serviceFor(setup, {
    faultInjector(point) {
      if (point === "after-generation-publish" && !injected) {
        injected = true;
        throw new Error("fixture crash after generation publish");
      }
    },
  });
  await assert.rejects(service.init({ repository: setup.repository }), /fixture crash/u);
  const status = await service.status({ repository: setup.repository });
  assert.equal(status.recovery_required, true);
  const recovered = await service.recover({ repository: setup.repository });
  assert.equal(recovered.generation, 1);
  assert.equal(recovered.freshness, "stale-until-refresh");
  assert.equal((await service.status({ repository: setup.repository })).freshness, "stale");
  const refreshed = await service.refresh({ repository: setup.repository });
  assert.equal(refreshed.mode, "content-noop-pointer-refresh");
  assert.equal((await service.status({ repository: setup.repository })).trusted, true);
});

test("recover rejects a corrupt current generation and repoints to the newest valid predecessor", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  await writeFile(join(setup.repository, "src", "lib.js"), "export const value = 2;\n");
  await service.refresh({ repository: setup.repository });
  const repoId = await repositoryId(setup);
  await writeFile(join(setup.store, repoId, "gen-000002", "graph.json"), "{\"corrupt\":true}\n");
  await assert.rejects(
    service.status({ repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && ["CORRUPT_GENERATION", "CORRUPT_POINTER"].includes(error.code),
  );
  const recovered = await service.recover({ repository: setup.repository });
  assert.equal(recovered.generation, 1);
  assert.equal((await currentPointer(setup)).generation, 1);
  assert.equal((await service.status({ repository: setup.repository })).freshness, "stale");
  assert.equal((await service.refresh({ repository: setup.repository })).generation, 2);
});

test("an interrupted refresh leaves the old pointer readable and requires explicit recovery of the new generation", async () => {
  const setup = await fixture();
  let publishCount = 0;
  const service = await serviceFor(setup, {
    faultInjector(point) {
      if (point === "after-generation-publish") {
        publishCount += 1;
        if (publishCount === 2) throw new Error("fixture refresh interruption");
      }
    },
  });
  await service.init({ repository: setup.repository });
  await writeFile(join(setup.repository, "src", "lib.js"), "export const value = 7;\n");
  await assert.rejects(service.refresh({ repository: setup.repository }), /fixture refresh interruption/u);
  assert.equal((await currentPointer(setup)).generation, 1);
  await assert.rejects(
    service.refresh({ repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && error.code === "RECOVERY_REQUIRED",
  );
  const recovered = await service.recover({ repository: setup.repository });
  assert.equal(recovered.generation, 2);
  assert.equal((await service.refresh({ repository: setup.repository })).mode, "content-noop-pointer-refresh");
  assert.equal((await service.status({ repository: setup.repository })).trusted, true);
});

test("writer locks are never auto-stolen, explicit dead-owner unlock works, and reset needs exact confirmation", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  const repoId = await repositoryId(setup);
  const lock = join(setup.store, repoId, "lock");
  await mkdir(lock);
  await writeFile(join(lock, "owner.json"), `${canonicalJson({
    acquired_at: FIXED_TIME.toISOString(),
    host: (await import("node:os")).hostname(),
    nonce: "fixture",
    pid: 2_147_483_647,
  })}\n`);
  await assert.rejects(
    service.refresh({ repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && error.code === "REPOSITORY_LOCKED",
  );
  await assert.rejects(
    service.unlock({ confirm: "wrong", repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && error.code === "CONFIRMATION_REQUIRED",
  );
  assert.equal((await service.unlock({ confirm: repoId, repository: setup.repository })).unlocked, true);
  await assert.rejects(
    service.reset({ confirm: "wrong", repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && error.code === "CONFIRMATION_REQUIRED",
  );
  assert.equal((await service.reset({ confirm: repoId, repository: setup.repository })).reset, true);
  assert.equal((await service.status({ repository: setup.repository })).initialized, false);
});

test("filesystem identity replacement is fatal even when the canonical repository path is reused", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  await rm(setup.repository, { recursive: true });
  await mkdir(setup.repository);
  await writeFixture(setup.repository, "src/index.js", "export const replacement = true;\n");
  await assert.rejects(
    service.status({ repository: setup.repository }),
    (error) => error instanceof CodeNavigatorError && error.code === "IDENTITY_MISMATCH",
  );
});

test("linked escapes and sensitive files are excluded while binary and oversized files stay honestly labeled", async (context) => {
  const setup = await fixture({
    ".env": "TOKEN=do-not-index\n",
    "private.key": "do-not-index\n",
    "src/binary.js": Buffer.from([0, 1, 2, 3]),
    "src/oversized.js": "x".repeat(256),
  });
  const outside = join(setup.root, "outside");
  await mkdir(outside);
  await writeFixture(outside, "secret.js", "export const outside = true;\n");
  try {
    await symlink(outside, join(setup.repository, "linked"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (["EPERM", "EACCES"].includes(error?.code)) context.diagnostic("link creation unavailable; link assertion skipped");
    else throw error;
  }
  const service = await serviceFor(setup, { limits: { max_parse_bytes: 128 } });
  const initialized = await service.init({ repository: setup.repository });
  assert.equal(initialized.skipped.sensitive_files, 2);
  if (await lstat(join(setup.repository, "linked")).catch(() => null)) assert.equal(initialized.skipped.linked_entries, 1);
  const repoId = await repositoryId(setup);
  const units = (await readFile(join(setup.store, repoId, "gen-000001", "units.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(JSON.parse);
  assert.ok(!units.some((unit) => unit.path === ".env" || unit.path === "private.key" || unit.path === "linked/secret.js"));
  assert.equal(units.find((unit) => unit.path === "src/binary.js").flags.binary, true);
  assert.equal(units.find((unit) => unit.path === "src/oversized.js").flags.oversized, true);
  assert.doesNotMatch(await readFile(join(setup.store, repoId, "gen-000001", "units.jsonl"), "utf8"), /export const value = 1/u);
});

test("hard packet byte caps truncate deterministically instead of leaking oversized output", async () => {
  const imports = [];
  const files = {};
  for (let index = 0; index < 60; index += 1) {
    const name = `module-${String(index).padStart(2, "0")}.js`;
    imports.push(`import './${name}';`);
    files[`src/${name}`] = `export const value${index} = ${index};\n`;
  }
  files["src/index.js"] = `${imports.join("\n")}\n`;
  const setup = await fixture(files);
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  const packet = await service.neighbors({ limit: 100, maxBytes: 2048, path: "src/index.js", repository: setup.repository });
  assert.equal(packet.truncated, true);
  assert.ok(Buffer.byteLength(`${canonicalJson(packet)}\n`) <= 2048);
});

test("large refresh receipts expose totals and bounded path samples", async () => {
  const files = {};
  for (let index = 0; index < 30; index += 1) files[`bulk/file-${index}.js`] = `export const v${index} = ${index};\n`;
  const setup = await fixture(files);
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  for (let index = 0; index < 30; index += 1) await rm(join(setup.repository, "bulk", `file-${index}.js`));
  const refreshed = await service.refresh({ repository: setup.repository });
  assert.equal(refreshed.deleted_count, 30);
  assert.equal(refreshed.deleted.length, 12);
  assert.equal(refreshed.path_samples_truncated, true);
  assert.ok(Buffer.byteLength(`${canonicalJson(refreshed)}\n`) < 64 * 1024);
});

test("nested Git repositories and the Brain's own benchmark root are policy boundaries", async () => {
  const setup = await fixture({
    "benchmark/private-task.md": "# excluded benchmark task\n",
    "nested/project/src/foreign.js": "export const foreign = true;\n",
  });
  await mkdir(join(setup.repository, "nested", "project", ".git"), { recursive: true });
  let nonce = 0;
  const service = await createCodeNavigatorService({
    brainRoot: setup.repository,
    clock: () => new Date(FIXED_TIME),
    nonceFactory: () => String(++nonce).padStart(16, "0"),
    storeRoot: setup.store,
    vaultRoot: setup.vault,
  });
  const initialized = await service.init({ repository: setup.repository });
  assert.equal(initialized.skipped.policy_excluded_directories, 1);
  assert.equal(initialized.skipped.nested_repositories, 1);
  const search = await service.search({ repository: setup.repository, query: "foreign" });
  assert.equal(search.payload.results.length, 0);
  const benchmark = await service.search({ repository: setup.repository, query: "private-task" });
  assert.equal(benchmark.payload.results.length, 0);
});

test("stale graph state cannot be projected into Obsidian", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  await writeFile(join(setup.repository, "src", "lib.js"), "export const value = 3;\n");
  await assert.rejects(
    service.project({ repository: setup.repository, vault: setup.vault }),
    (error) => error instanceof CodeNavigatorError && error.code === "STALE_GRAPH",
  );
});

test("raw stores inside the Obsidian vault are rejected", async () => {
  const setup = await fixture();
  await assert.rejects(
    createCodeNavigatorService({
      brainRoot: setup.root,
      storeRoot: join(setup.vault, ".derived", "code-nav"),
      vaultRoot: setup.vault,
    }),
    (error) => error instanceof CodeNavigatorError && error.code === "UNSAFE_STORE_PATH",
  );
});

test("the clone-local CLI performs init and explicit-stdin search without installation", async () => {
  const setup = await fixture();
  const output = captureStream();
  const errors = captureStream();
  const initCode = await runCodeNavigatorCli({
    arguments_: ["init", "--repo", setup.repository, "--store", setup.store],
    cwd: setup.root,
    stdin: Readable.from([]),
    stdout: output.stream,
    stderr: errors.stream,
  });
  assert.equal(initCode, 0, errors.text());
  assert.equal(JSON.parse(output.text()).generation, 1);

  const searchOutput = captureStream();
  const searchErrors = captureStream();
  const searchCode = await runCodeNavigatorCli({
    arguments_: ["search", "--repo", setup.repository, "--store", setup.store, "--query", "-"],
    cwd: setup.root,
    stdin: Readable.from(["index"]),
    stdout: searchOutput.stream,
    stderr: searchErrors.stream,
  });
  assert.equal(searchCode, 0, searchErrors.text());
  assert.equal(JSON.parse(searchOutput.text()).trusted, true);
});

test("CLI projection uses durable vault configuration instead of the bundled raw vault", async () => {
  const setup = await fixture();
  const service = await serviceFor(setup);
  await service.init({ repository: setup.repository });
  const configPath = join(setup.root, "brain-config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, vault_root: setup.vault })}\n`, "utf8");
  const output = captureStream();
  const errors = captureStream();
  const code = await runCodeNavigatorCli({
    arguments_: ["project", "--repo", setup.repository, "--store", setup.store],
    cwd: setup.root,
    environment: { AI_BRAIN_CONFIG: configPath },
    stdin: Readable.from([]),
    stdout: output.stream,
    stderr: errors.stream,
  });
  assert.equal(code, 0, errors.text());
  const projected = JSON.parse(output.text());
  assert.equal((await stat(join(setup.vault, ...projected.vault_directory.split("/")))).isDirectory(), true);
});
