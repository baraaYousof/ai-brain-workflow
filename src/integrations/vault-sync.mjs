import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, parse, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_FILES = 10_000;
const MAX_FILE_BYTES = 5_000_000;
const MAX_TOTAL_BYTES = 100_000_000;

export class CoreVaultSyncError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CoreVaultSyncError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new CoreVaultSyncError(code, message);
}

function contained(root, target) {
  const child = relative(root, target);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function git(repository, arguments_) {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repository, ...arguments_], {
      encoding: "buffer",
      maxBuffer: 16_000_000,
      windowsHide: true,
    });
    return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  } catch {
    fail("GIT_FAILURE", "the raw Brain checkout must have a readable committed HEAD");
  }
}

async function regularDirectory(path, label) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata?.isDirectory() || metadata.isSymbolicLink()) fail("INVALID_DIRECTORY", `${label} must be a regular directory`);
  return realpath(path);
}

function portableVaultPath(path) {
  if (!path.startsWith("vault/") || path.includes("\\") || path.includes("\0")) {
    fail("INVALID_CORE_PATH", "the committed core contains a non-portable vault path");
  }
  const value = path.slice("vault/".length);
  const parts = value.split("/");
  const forbidden = new Set([".git", ".obsidian", ".trash"]);
  if (!value || parts.some((part) => !part || part === "." || part === ".." || forbidden.has(part.toLowerCase()))) {
    fail("INVALID_CORE_PATH", "the committed core contains an unsafe vault path");
  }
  return value;
}

async function committedCoreFiles(repository) {
  const tree = await git(repository, ["ls-tree", "-r", "-z", "--full-tree", "HEAD", "--", "vault"]);
  const records = tree.toString("utf8").split("\0").filter(Boolean);
  if (records.length === 0 || records.length > MAX_FILES) fail("INVALID_CORE_VAULT", "the committed core vault has an invalid file count");

  const files = [];
  let totalBytes = 0;
  for (const record of records) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/u.exec(record);
    if (!match) fail("INVALID_CORE_ENTRY", "the committed core vault may contain only regular files");
    const path = portableVaultPath(match[3]);
    const bytes = await git(repository, ["cat-file", "blob", match[2]]);
    if (bytes.length > MAX_FILE_BYTES) fail("CORE_FILE_TOO_LARGE", `committed core file is too large: ${path}`);
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_BYTES) fail("CORE_VAULT_TOO_LARGE", "the committed core vault exceeds the byte limit");
    files.push({ bytes, hash: sha256(bytes), path });
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

async function targetProjection(target, apply) {
  const candidate = resolve(target);
  if (candidate === parse(candidate).root) fail("UNSAFE_TARGET", "the personal vault cannot be a filesystem root");
  const metadata = await lstat(candidate).catch(() => null);
  if (metadata) return regularDirectory(candidate, "personal vault");
  if (apply) {
    await mkdir(candidate, { recursive: true });
    return regularDirectory(candidate, "personal vault");
  }
  return candidate;
}

async function safeDestination(target, path, { createParents = false } = {}) {
  const parts = path.split("/");
  let parent = target;
  for (const part of parts.slice(0, -1)) {
    parent = resolve(parent, part);
    if (!contained(target, parent)) fail("UNSAFE_TARGET", "a core path escapes the personal vault");
    const metadata = await lstat(parent).catch(() => null);
    if (!metadata) {
      if (createParents) await mkdir(parent);
      else break;
    } else if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      fail("UNSAFE_TARGET", `a managed parent is not a regular directory: ${path}`);
    }
  }
  const destination = resolve(target, ...parts);
  if (!contained(target, destination)) fail("UNSAFE_TARGET", "a core path escapes the personal vault");
  return destination;
}

async function destinationHash(path) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata) return null;
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) {
    fail("UNSAFE_TARGET", "a managed destination must be one regular file");
  }
  if (metadata.size > MAX_FILE_BYTES) fail("TARGET_FILE_TOO_LARGE", "a managed destination exceeds the byte limit");
  return sha256(await readFile(path));
}

export async function syncCoreVault({ sourceRepositoryRoot, targetVaultRoot, apply = false } = {}) {
  if (typeof sourceRepositoryRoot !== "string" || !isAbsolute(sourceRepositoryRoot)) {
    fail("INVALID_ARGUMENT", "sourceRepositoryRoot must be absolute");
  }
  if (typeof targetVaultRoot !== "string" || !isAbsolute(targetVaultRoot)) {
    fail("INVALID_ARGUMENT", "targetVaultRoot must be absolute");
  }
  if (typeof apply !== "boolean") fail("INVALID_ARGUMENT", "apply must be boolean");

  const source = await regularDirectory(sourceRepositoryRoot, "raw Brain checkout");
  await regularDirectory(resolve(source, "vault"), "raw Brain vault");
  const target = await targetProjection(targetVaultRoot, false);
  if (contained(source, target) || contained(target, source)) fail("UNSAFE_TARGET", "raw core and the personal vault must be separate directories");

  const files = await committedCoreFiles(source);
  const creates = [];
  const updates = [];
  const unchanged = [];
  const targetExists = Boolean(await lstat(resolve(targetVaultRoot)).catch(() => null));
  for (const file of files) {
    const destination = await safeDestination(target, file.path);
    const currentHash = targetExists ? await destinationHash(destination) : null;
    if (currentHash === null) creates.push({ ...file, destination });
    else if (currentHash === file.hash) unchanged.push(file.path);
    else updates.push({ ...file, destination });
  }

  if (apply) {
    const canonicalTarget = await targetProjection(targetVaultRoot, true);
    if (contained(source, canonicalTarget) || contained(canonicalTarget, source)) fail("UNSAFE_TARGET", "raw core and the personal vault must remain separate");
    for (const operation of [...creates, ...updates]) {
      const destination = await safeDestination(canonicalTarget, operation.path, { createParents: true });
      const current = await lstat(destination).catch(() => null);
      if (operation.destination && current && (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1)) {
        fail("UNSAFE_TARGET", `managed destination changed before apply: ${operation.path}`);
      }
      await writeFile(destination, operation.bytes, { flag: current ? "w" : "wx" });
    }
  }

  return {
    kind: "brain-core-vault-sync",
    authority: "user-requested-local-integration",
    acceptance_effect: null,
    canonical_memory_write: false,
    source: "committed-head-only",
    dry_run: !apply,
    applied: apply,
    source_commit: (await git(source, ["rev-parse", "HEAD"])).toString("utf8").trim(),
    source_file_count: files.length,
    target_vault: resolve(targetVaultRoot),
    create_count: creates.length,
    update_count: updates.length,
    unchanged_count: unchanged.length,
    delete_count: 0,
    next_action: apply
      ? "shared committed core files are current; personal-only files were untouched"
      : "inspect the counts, then repeat with --apply; no personal-only file will be deleted",
  };
}
