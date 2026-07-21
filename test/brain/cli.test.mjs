import { deepEqual, equal, match, ok, throws } from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { spawn } from "node:child_process";
import test from "node:test";

import { parseBrainArguments } from "../../src/brain/cli.mjs";
import { resolveRepositoryIdentity } from "../../src/brain/repository-identity.mjs";
import { createVaultAccess } from "../../src/brain/vault-access.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(import.meta.dirname, "../..");
const executable = join(repositoryRoot, "bin", "ai-brain.mjs");

async function writeNote(root, path, content) {
  const target = join(root, ...path.split("/"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  return target;
}

async function makeFixture({ repository, remote } = {}) {
  const vault = await mkdtemp(join(tmpdir(), "ai-brain-cli-vault-"));
  await writeNote(vault, "Home.md", "---\nscope: global\n---\n# Brain\n");
  await writeNote(
    vault,
    "10 Architecture/Runtime.md",
    "---\nscope: global\n---\n# Runtime\n\npublic-neural-runtime 🧠\n" + "bounded context ".repeat(300),
  );
  const repositoryProperty = repository ? `repository: "${repository.replaceAll("\\", "/")}"\n` : "";
  const remoteProperty = remote ? `repository_remote: "${remote}"\n` : "";
  await writeNote(
    vault,
    "60 Projects/Portable.md",
    `---\nid: portable\nscope: project\n${repositoryProperty}${remoteProperty}---\n# Portable\n\nportable-project-marker\n`,
  );
  await writeNote(
    vault,
    "40 Memories/Portable.md",
    "---\nscope: project\nproject: portable\n---\n# Portable memory\n\nportable-memory-marker\n",
  );
  return vault;
}

function runCli(arguments_, { cwd = repositoryRoot, environment = {}, input = "" } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [executable, ...arguments_], {
      cwd,
      env: { ...process.env, AI_BRAIN_VAULT: join(repositoryRoot, "vault"), ...environment },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code, signal) => {
      resolvePromise({
        code,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    });
    child.stdin.end(input, "utf8");
  });
}

test("argument parsing requires an explicit task source and rejects ambiguity", () => {
  deepEqual(parseBrainArguments(["context", "--task", "-"]), {
    command: "context",
    task: "-",
    query: undefined,
    path: undefined,
    vault: undefined,
    repository: undefined,
    maxResults: undefined,
    maxBytes: undefined,
  });
  throws(() => parseBrainArguments(["context"]), /requires --task/u);
  throws(() => parseBrainArguments(["context", "--task", "one", "--task", "two"]), /only once/u);
  throws(() => parseBrainArguments(["context", "implicit task"]), /unexpected positional/u);
  throws(() => parseBrainArguments(["status", "--max-bytes", "2000"]), /not valid/u);
});

test("the clone-local executable works without installation or runtime packages", async () => {
  const result = await runCli(["status", "--repo", repositoryRoot]);
  equal(result.code, 0);
  equal(result.stderr.length, 0);
  const status = JSON.parse(result.stdout.toString("utf8"));
  equal(status.kind, "brain-link-status");
  equal(status.authority, "context-only");

  const manifest = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8"));
  equal(manifest.dependencies, undefined);
  equal(manifest.devDependencies, undefined);
  equal(manifest.bin["ai-brain"], "./bin/ai-brain.mjs");

  const version = await runCli(["--version"]);
  equal(version.code, 0);
  equal(version.stdout.toString("utf8").trim(), manifest.version);
});

test("read-only context prefers durable user vault configuration over the bundled fallback", async () => {
  const project = await mkdtemp(join(tmpdir(), "ai-brain-configured-project-"));
  const vault = await makeFixture({ repository: project });
  const configRoot = await mkdtemp(join(tmpdir(), "ai-brain-configured-home-"));
  const configPath = join(configRoot, "config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, vault_root: vault })}\n`, "utf8");

  const result = await runCli(["search", "--query", "portable-memory-marker", "--repo", project], {
    environment: { AI_BRAIN_CONFIG: configPath, AI_BRAIN_VAULT: "" },
  });
  equal(result.code, 0, result.stderr.toString("utf8"));
  equal(JSON.parse(result.stdout.toString("utf8")).results[0].path, "40 Memories/Portable.md");
});

test("context reads stdin only through the explicit sentinel and obeys the total UTF-8 byte cap", async () => {
  const project = await mkdtemp(join(tmpdir(), "ai-brain-cli-project-"));
  const vault = await makeFixture({ repository: project });
  const before = await readFile(join(vault, "10 Architecture", "Runtime.md"));
  const result = await runCli(
    [
      "context",
      "--task",
      "-",
      "--vault",
      vault,
      "--repo",
      project,
      "--max-results",
      "3",
      "--max-bytes",
      "2400",
    ],
    { input: "public neural runtime and portable memory" },
  );
  const after = await readFile(join(vault, "10 Architecture", "Runtime.md"));

  equal(result.code, 0);
  equal(result.stderr.length, 0);
  ok(result.stdout.length <= 2_400);
  const packet = JSON.parse(result.stdout.toString("utf8"));
  equal(packet.kind, "brain-context-packet");
  equal(packet.task, "public neural runtime and portable memory");
  ok(packet.notes.some((note) => note.path === "40 Memories/Portable.md"));
  ok(packet.notes.every((note) => !note.content.startsWith("---")));
  deepEqual(after, before);
});

test("missing and out-of-scope direct reads have identical process-visible failures", async () => {
  const matchingProject = await mkdtemp(join(tmpdir(), "ai-brain-scope-match-"));
  const otherProject = await mkdtemp(join(tmpdir(), "ai-brain-scope-other-"));
  const vault = await makeFixture({ repository: matchingProject });
  const common = ["--vault", vault, "--repo", otherProject, "--max-bytes", "2000"];
  const outOfScope = await runCli(["read", "--path", "40 Memories/Portable.md", ...common]);
  const missing = await runCli(["read", "--path", "40 Memories/Missing.md", ...common]);

  equal(outOfScope.code, 3);
  equal(missing.code, 3);
  equal(outOfScope.stdout.length, 0);
  equal(missing.stdout.length, 0);
  deepEqual(outOfScope.stderr, missing.stderr);
  const failure = JSON.parse(missing.stderr.toString("utf8"));
  equal(failure.error.code, "NOTE_NOT_AVAILABLE");
  equal(failure.authority, "context-only");
});

test("diagnostic search and read commands preserve scope, provenance, and byte limits", async () => {
  const project = await mkdtemp(join(tmpdir(), "ai-brain-diagnostics-project-"));
  const vault = await makeFixture({ repository: project });
  const common = ["--vault", vault, "--repo", project, "--max-bytes", "2200"];
  const search = await runCli(["search", "--query", "portable-memory-marker", ...common]);
  equal(search.code, 0);
  ok(search.stdout.length <= 2_200);
  const results = JSON.parse(search.stdout.toString("utf8"));
  equal(results.results[0].path, "40 Memories/Portable.md");

  const read = await runCli(["read", "--path", results.results[0].path, ...common]);
  equal(read.code, 0);
  ok(read.stdout.length <= 2_200);
  const note = JSON.parse(read.stdout.toString("utf8"));
  equal(note.path, "40 Memories/Portable.md");
  match(note.sha256, /^[0-9a-f]{64}$/u);
  ok(note.content.includes("portable-memory-marker"));
});

test("a normalized Git remote scopes a public clone while an equal directory name does not", async () => {
  const firstParent = await mkdtemp(join(tmpdir(), "ai-brain-remote-first-"));
  const secondParent = await mkdtemp(join(tmpdir(), "ai-brain-remote-second-"));
  const matchingProject = join(firstParent, "portable");
  const wrongProject = join(secondParent, "portable");
  await mkdir(matchingProject);
  await mkdir(wrongProject);
  await execFileAsync("git", ["init", "--quiet", matchingProject]);
  await execFileAsync("git", ["-C", matchingProject, "remote", "add", "origin", "git@github.com:Example/Portable.git"]);
  await execFileAsync("git", ["init", "--quiet", wrongProject]);
  await execFileAsync("git", ["-C", wrongProject, "remote", "add", "origin", "git@github.com:Example/Other.git"]);

  const vault = await makeFixture({
    repository: join(firstParent, "location-that-does-not-exist"),
    remote: "https://github.com/Example/Portable.git",
  });
  const access = await createVaultAccess({ vaultRoot: vault });
  const matchingIdentity = await resolveRepositoryIdentity(matchingProject);
  const wrongIdentity = await resolveRepositoryIdentity(wrongProject);
  const matching = await access.search({ query: "portable-memory-marker", ...matchingIdentity });
  const wrong = await access.search({ query: "portable-memory-marker", ...wrongIdentity });

  equal(matching.results[0].path, "40 Memories/Portable.md");
  equal(wrong.result_count, 0);
});

test("CLI validation errors are stable JSON and never spill internal stack traces", async () => {
  const result = await runCli(["context", "--task", "x", "--max-bytes", "1"]);
  equal(result.code, 2);
  equal(result.stdout.length, 0);
  const failure = JSON.parse(result.stderr.toString("utf8"));
  equal(failure.kind, "brain-cli-error");
  equal(failure.error.code, "INVALID_ARGUMENT");
  match(failure.error.message, /max_bytes/u);
  equal(result.stderr.toString("utf8").includes(repositoryRoot), false);
});
