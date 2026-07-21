import { equal, rejects } from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { syncCoreVault } from "../../src/integrations/vault-sync.mjs";

const execFileAsync = promisify(execFile);

async function git(repository, ...arguments_) {
  await execFileAsync("git", ["-C", repository, ...arguments_], { windowsHide: true });
}

async function write(root, path, content) {
  const destination = join(root, ...path.split("/"));
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content, "utf8");
}

async function commit(repository, message = "fixture") {
  await git(repository, "add", ".");
  await git(repository, "commit", "-m", message);
}

async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), "brain-simple-sync-"));
  const source = join(parent, "raw");
  const target = join(parent, "personal");
  await mkdir(source);
  await git(source, "init", "--quiet");
  await git(source, "config", "user.email", "fixture@example.invalid");
  await git(source, "config", "user.name", "Fixture");
  await write(source, "vault/Home.md", "# Home\n");
  await write(source, "vault/00 System/Contract.md", "Version one\n");
  await write(source, "outside.txt", "not shared\n");
  await commit(source);
  return { parent, source, target };
}

test("dry-run plans committed shared files without creating a vault", async () => {
  const { source, target } = await fixture();
  const result = await syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: target });
  equal(result.create_count, 2);
  equal(result.delete_count, 0);
  equal(await lstat(target).catch(() => null), null);
});

test("apply updates shared files and never touches personal-only files", async () => {
  const { source, target } = await fixture();
  await mkdir(target);
  await write(target, "40 Memories/Private.md", "private\n");
  await syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: target, apply: true });
  await write(source, "vault/Home.md", "# Home v2\n");
  await commit(source, "update home");
  const result = await syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: target, apply: true });
  equal(result.update_count, 1);
  equal(result.delete_count, 0);
  equal(await readFile(join(target, "Home.md"), "utf8"), "# Home v2\n");
  equal(await readFile(join(target, "40 Memories", "Private.md"), "utf8"), "private\n");
});

test("removed core files remain in the personal vault", async () => {
  const { source, target } = await fixture();
  await syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: target, apply: true });
  await git(source, "rm", "vault/Home.md");
  await commit(source, "remove home");
  const result = await syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: target, apply: true });
  equal(result.delete_count, 0);
  equal(await readFile(join(target, "Home.md"), "utf8"), "# Home\n");
});

test("sync reads committed HEAD rather than hidden worktree edits", async () => {
  const { source, target } = await fixture();
  await git(source, "update-index", "--assume-unchanged", "vault/Home.md");
  await write(source, "vault/Home.md", "# Private uncommitted edit\n");
  await syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: target, apply: true });
  equal(await readFile(join(target, "Home.md"), "utf8"), "# Home\n");
});

test("overlapping roots and linked managed parents are rejected", async () => {
  const { parent, source } = await fixture();
  await rejects(
    () => syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: join(source, "personal") }),
    (error) => error?.code === "UNSAFE_TARGET",
  );
  const target = join(parent, "personal");
  const outside = join(parent, "outside");
  await mkdir(target);
  await mkdir(outside);
  await symlink(outside, join(target, "00 System"), process.platform === "win32" ? "junction" : "dir");
  await rejects(
    () => syncCoreVault({ sourceRepositoryRoot: source, targetVaultRoot: target }),
    (error) => error?.code === "UNSAFE_TARGET",
  );
});
