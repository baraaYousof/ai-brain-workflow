import { deepEqual, equal, match, ok, rejects } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";

import {
  BrainAccessError,
  createVaultAccess,
  normalizeRepositoryRemote,
  VAULT_LIMITS,
} from "../../src/brain/vault-access.mjs";

async function writeNote(root, path, content) {
  const target = join(root, ...path.split("/"));
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, content, "utf8");
  return target;
}

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-vault-"));
  await writeNote(root, "Home.md", "# Brain Home\n\nVerified product context.\n");
  await writeNote(
    root,
    "10 Architecture/Runtime.md",
    "---\nid: runtime\nkind: architecture\nscope: global\n---\n# Runtime Architecture\n\nToken bounded retrieval and controller safety.\n",
  );
  await writeNote(
    root,
    "60 Projects/Alpha.md",
    `---\nid: alpha\nkind: project\nscope: project\nrepository: "${root.replaceAll("\\", "/")}"\n---\n# Alpha Project\n\nArchitecture decisions for token control.\n${"x".repeat(2_000)}`,
  );
  await writeNote(
    root,
    "40 Memories/Alpha Only.md",
    "---\nid: alpha-only\nkind: memory\nscope: project\nproject: alpha\n---\n# Alpha-only memory\n\nalpha-private-marker\n",
  );
  await writeNote(root, "80 Benchmarks/Secret.md", "# Held-out secret\n\narchitecture token password\n");
  await writeNote(root, "10 Architecture/.Hidden.md", "# Hidden\n\narchitecture token\n");
  await writeNote(root, ".private/Secret.md", "# Private\n\narchitecture token\n");
  return root;
}

function hasCode(code) {
  return (error) => error instanceof BrainAccessError && error.code === code;
}

test("public vault search is deterministic, bounded, and excludes benchmark and hidden notes", async () => {
  const root = await createFixture();
  const access = await createVaultAccess({ vaultRoot: root });
  const first = await access.search({ query: "token architecture", maxResults: 8, maxBytes: 2_000 });
  const second = await access.search({ query: "token architecture", maxResults: 8, maxBytes: 2_000 });

  deepEqual(second, first);
  ok(Buffer.byteLength(`${JSON.stringify(first)}\n`, "utf8") <= 2_000);
  ok(first.results.length > 0);
  equal(first.results[0].path, "10 Architecture/Runtime.md");
  equal(first.results.some((result) => result.path.startsWith("80 Benchmarks/")), false);
  equal(first.results.some((result) => result.path.includes(".Hidden")), false);
  equal(first.authority, "context-only");
  equal(first.acceptance_effect, null);
});

test("read returns provenance within its output cap without modifying the note", async () => {
  const root = await createFixture();
  const path = join(root, "60 Projects", "Alpha.md");
  const before = await readFile(path);
  const access = await createVaultAccess({ vaultRoot: root });
  const result = await access.read({ path: "60 Projects/Alpha.md", maxBytes: 2_000, workspaceRoots: [root] });
  const after = await readFile(path);

  deepEqual(after, before);
  equal(result.path, "60 Projects/Alpha.md");
  equal(result.authority, "context-only");
  equal(result.acceptance_effect, null);
  equal(result.truncated, true);
  match(result.sha256, /^[0-9a-f]{64}$/);
  ok(Buffer.byteLength(`${JSON.stringify(result)}\n`, "utf8") <= 2_000);
});

test("read rejects traversal, absolute, hidden, benchmark, and non-Markdown paths", async () => {
  const root = await createFixture();
  const access = await createVaultAccess({ vaultRoot: root });

  await rejects(() => access.read({ path: "10 Architecture/../80 Benchmarks/Secret.md" }), hasCode("INVALID_PATH"));
  await rejects(() => access.read({ path: join(root, "Home.md") }), hasCode("INVALID_PATH"));
  await rejects(() => access.read({ path: "10 Architecture/.Hidden.md" }), hasCode("INVALID_PATH"));
  await rejects(() => access.read({ path: "80 Benchmarks/Secret.md" }), hasCode("NOTE_NOT_AVAILABLE"));
  await rejects(() => access.read({ path: "10 Architecture/Runtime.txt" }), hasCode("INVALID_PATH"));
});

test("linked directory escapes are neither indexed nor readable", async (context) => {
  const root = await createFixture();
  const outside = await mkdtemp(join(tmpdir(), "ai-brain-outside-"));
  await writeNote(outside, "Secret.md", "# External secret\n\nexternal-token-marker\n");
  const link = join(root, "10 Architecture", "linked");

  try {
    await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) {
      context.skip(`filesystem cannot create a test link: ${error.code}`);
      return;
    }
    throw error;
  }

  const access = await createVaultAccess({ vaultRoot: root });
  const results = await access.search({ query: "external-token-marker" });
  equal(results.result_count, 0);
  await rejects(
    () => access.read({ path: "10 Architecture/linked/Secret.md" }),
    hasCode("NOTE_NOT_AVAILABLE"),
  );
});

test("direct read does not distinguish missing, out-of-scope, oversized, or invalid-UTF-8 notes", async () => {
  const root = await createFixture();
  await writeNote(
    root,
    "40 Memories/Huge.md",
    "---\nid: huge\nkind: memory\nscope: project\nproject: alpha\n---\n" + "x".repeat(1_000_001),
  );
  const invalidPath = join(root, "40 Memories", "Invalid.md");
  await writeFile(invalidPath, Buffer.from([0xff, 0xfe, 0xfd]));
  await writeNote(root, "40 Memories/Malformed.md", "---\nnot: [valid yaml\n---\n# Malformed\n");
  await mkdir(join(root, "40 Memories", "Directory.md"));
  const access = await createVaultAccess({ vaultRoot: root });

  for (const path of [
    "40 Memories/Alpha Only.md",
    "40 Memories/Does Not Exist.md",
    "40 Memories/Huge.md",
    "40 Memories/Invalid.md",
    "40 Memories/Malformed.md",
    "40 Memories/Directory.md",
  ]) {
    await rejects(() => access.read({ path, workspaceRoots: [] }), hasCode("NOTE_NOT_AVAILABLE"));
  }
});

test("search and status skip malformed notes and report aggregate index degradation", async () => {
  const root = await createFixture();
  await writeNote(root, "10 Architecture/Huge.md", "x".repeat(1_000_001));
  await writeFile(join(root, "10 Architecture", "Invalid.md"), Buffer.from([0xff, 0xfe, 0xfd]));
  const access = await createVaultAccess({ vaultRoot: root });

  const results = await access.search({ query: "controller safety" });
  equal(results.results[0].path, "10 Architecture/Runtime.md");
  equal(results.skipped_note_count, 2);
  equal(results.index_degraded, true);

  const status = await access.status();
  equal(status.skipped_note_count, 2);
  equal(status.index_degraded, true);
});

test("project notes and memories require a matching registered workspace identity", async () => {
  const root = await createFixture();
  const otherWorkspace = await mkdtemp(join(tmpdir(), "ai-brain-other-project-"));
  const access = await createVaultAccess({ vaultRoot: root });

  const withoutRoots = await access.search({ query: "alpha-private-marker" });
  equal(withoutRoots.result_count, 0);
  const wrongRoot = await access.search({ query: "alpha-private-marker", workspaceRoots: [otherWorkspace] });
  equal(wrongRoot.result_count, 0);
  await rejects(
    () => access.read({ path: "40 Memories/Alpha Only.md", workspaceRoots: [otherWorkspace] }),
    hasCode("NOTE_NOT_AVAILABLE"),
  );

  const matching = await access.search({ query: "alpha-private-marker", workspaceRoots: [root] });
  equal(matching.results[0].path, "40 Memories/Alpha Only.md");
  const note = await access.read({ path: "40 Memories/Alpha Only.md", workspaceRoots: [root] });
  ok(note.content.includes("alpha-private-marker"));
});

test("vault root and numeric limits are validated before access", async () => {
  const root = await createFixture();
  await rejects(() => createVaultAccess({ vaultRoot: "relative/vault" }), hasCode("INVALID_VAULT_ROOT"));
  equal(isAbsolute(root), true);

  const access = await createVaultAccess({ vaultRoot: root });
  await rejects(
    () => access.search({ query: "architecture", maxResults: VAULT_LIMITS.maxResults + 1 }),
    hasCode("INVALID_ARGUMENT"),
  );
  await rejects(
    () => access.search({ query: "architecture", maxBytes: VAULT_LIMITS.minOutputBytes - 1 }),
    hasCode("INVALID_ARGUMENT"),
  );
});

test("context packets use fair UTF-8-safe byte budgets and per-note truncation metadata", async () => {
  const root = await createFixture();
  await writeNote(
    root,
    "10 Architecture/Unicode.md",
    "---\nscope: global\n---\n# Unicode Architecture\n\n" + "neural 🧠 شبكة ".repeat(500),
  );
  const access = await createVaultAccess({ vaultRoot: root });
  const packet = await access.context({
    task: "neural architecture",
    maxResults: 3,
    maxBytes: 2_400,
    workspaceRoots: [root],
  });

  equal(packet.kind, "brain-context-packet");
  ok(packet.notes.length > 0);
  ok(packet.notes.every((note) => Buffer.byteLength(note.content, "utf8") === note.returned_bytes));
  ok(packet.notes.some((note) => note.truncated));
  ok(Buffer.byteLength(`${JSON.stringify(packet)}\n`, "utf8") <= 2_400);
  JSON.parse(JSON.stringify(packet));
});

test("portable Git remotes normalize without weakening host identity", () => {
  equal(normalizeRepositoryRemote("git@GitHub.com:Example/Brain.git"), "github.com/Example/Brain");
  equal(normalizeRepositoryRemote("https://github.com/Example/Brain.git/"), "github.com/Example/Brain");
  equal(normalizeRepositoryRemote("ssh://git@github.com/Example/Brain.git"), "github.com/Example/Brain");
  equal(normalizeRepositoryRemote("D:/Example/Brain"), null);
});
