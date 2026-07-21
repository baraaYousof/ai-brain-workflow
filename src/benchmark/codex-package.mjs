import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, realpath, rename, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const CODEX_PREFLIGHT_PACKAGE = Object.freeze({
  binary_path: "package/vendor/x86_64-unknown-linux-musl/bin/codex",
  binary_sha256: "a31ae9450a26216eb1e7c53102fd42123dd675974310b0e2ca3aa4cb622a2c15",
  cli_version: "0.144.6",
  filename: "openai-codex-0.144.6-linux-x64.tgz",
  integrity: "sha512-4E7EnzCg0OnBxCyYnwJ+qnZwWHYe0YScr5ucKWbngE9u4+0XrpWELqq2Kn9jl5GZK8MDjU7PrJwFIwusHOHjuw==",
  name: "@openai/codex",
  package_bytes: 131_212_687,
  package_version: "0.144.6-linux-x64",
  sha1: "93ea4f11d6950c0a9619eeb79499d6f8279935f3",
  sha512: "e04ec49f30a0d0e9c1c42c989f027eaa767058761ed1849caf9b9c2966e7804f6ee3ed17ae95842eaab62a7f639791992bc3038d4ecfac9c05230bac1ce1e3bb",
  tarball_url: "https://registry.npmjs.org/@openai/codex/-/codex-0.144.6-linux-x64.tgz",
});

const HASH_PATTERNS = Object.freeze({
  sha1: /^[a-f0-9]{40}$/u,
  sha512: /^[a-f0-9]{128}$/u,
});

export class CodexPackageError extends Error {
  constructor(code, message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "CodexPackageError";
    this.code = code;
  }
}

function packageError(code, message) {
  return new CodexPackageError(code, message);
}

function requireFacts(facts) {
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) {
    throw packageError("PACKAGE_INTEGRITY_INVALID", "package facts are invalid");
  }
  if (!Number.isSafeInteger(facts.bytes) || facts.bytes < 0) {
    throw packageError("PACKAGE_INTEGRITY_INVALID", "package byte count is invalid");
  }
  for (const [field, pattern] of Object.entries(HASH_PATTERNS)) {
    if (!pattern.test(facts[field] ?? "")) {
      throw packageError("PACKAGE_INTEGRITY_INVALID", `package ${field} is invalid`);
    }
  }
}

export function assertCodexPackageFacts(facts) {
  requireFacts(facts);
  const expected = CODEX_PREFLIGHT_PACKAGE;
  if (
    facts.bytes !== expected.package_bytes ||
    facts.sha1 !== expected.sha1 ||
    facts.sha512 !== expected.sha512
  ) {
    throw packageError(
      "PACKAGE_INTEGRITY_MISMATCH",
      "Codex package does not match the pinned byte count, SHA-1, and SHA-512",
    );
  }
  const observedIntegrity = `sha512-${Buffer.from(facts.sha512, "hex").toString("base64")}`;
  if (observedIntegrity !== expected.integrity) {
    throw packageError("PACKAGE_INTEGRITY_MISMATCH", "Codex package npm integrity differs from the pin");
  }
  return {
    bytes: facts.bytes,
    integrity: observedIntegrity,
    sha1: facts.sha1,
    sha512: facts.sha512,
  };
}

async function requireOrdinaryDirectory(path, label) {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw packageError("PACKAGE_PATH_INVALID", `${label} must be absolute`);
  }
  const requested = resolve(path);
  const requestedMetadata = await lstat(requested);
  if (!requestedMetadata.isDirectory() || requestedMetadata.isSymbolicLink()) {
    throw packageError("PACKAGE_PATH_INVALID", `${label} must be an ordinary directory`);
  }
  const canonical = await realpath(requested);
  const metadata = await lstat(canonical);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw packageError("PACKAGE_PATH_INVALID", `${label} must be an ordinary directory`);
  }
  return canonical;
}

async function digestPackage(path) {
  const sha1 = createHash("sha1");
  const sha512 = createHash("sha512");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    if (bytes > CODEX_PREFLIGHT_PACKAGE.package_bytes) {
      throw packageError("PACKAGE_INTEGRITY_MISMATCH", "Codex package exceeds the pinned byte count");
    }
    sha1.update(chunk);
    sha512.update(chunk);
  }
  return assertCodexPackageFacts({
    bytes,
    sha1: sha1.digest("hex"),
    sha512: sha512.digest("hex"),
  });
}

export async function verifyCodexPackageFile({ packagePath }) {
  if (typeof packagePath !== "string" || !isAbsolute(packagePath)) {
    throw packageError("PACKAGE_PATH_INVALID", "package path must be absolute");
  }
  const requested = resolve(packagePath);
  let requestedMetadata;
  let canonical;
  try {
    requestedMetadata = await lstat(requested);
    canonical = await realpath(requested);
  } catch (cause) {
    throw new CodexPackageError("PACKAGE_NOT_FOUND", "pinned Codex package is absent", { cause });
  }
  if (!requestedMetadata.isFile() || requestedMetadata.isSymbolicLink()) {
    throw packageError("PACKAGE_PATH_INVALID", "package path must be an ordinary file");
  }
  const metadata = await lstat(canonical);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw packageError("PACKAGE_PATH_INVALID", "package path must be an ordinary file");
  }
  const facts = await digestPackage(canonical);
  return {
    ...facts,
    package_path: canonical,
  };
}

function validatingTransform() {
  const hashes = { sha1: createHash("sha1"), sha512: createHash("sha512") };
  let bytes = 0;
  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > CODEX_PREFLIGHT_PACKAGE.package_bytes) {
        callback(packageError("PACKAGE_INTEGRITY_MISMATCH", "download exceeded the pinned byte count"));
        return;
      }
      hashes.sha1.update(chunk);
      hashes.sha512.update(chunk);
      callback(null, chunk);
    },
  });
  return {
    facts: () => ({ bytes, sha1: hashes.sha1.digest("hex"), sha512: hashes.sha512.digest("hex") }),
    stream,
  };
}

export async function fetchCodexPackage({ cacheRoot, fetcher = globalThis.fetch } = {}) {
  if (typeof fetcher !== "function") throw packageError("PACKAGE_FETCH_FAILED", "fetch is unavailable");
  if (typeof cacheRoot !== "string" || !isAbsolute(cacheRoot)) {
    throw packageError("PACKAGE_PATH_INVALID", "package cache root must be absolute");
  }
  const absoluteRoot = resolve(cacheRoot);
  await mkdir(absoluteRoot, { recursive: true, mode: 0o700 });
  const root = await requireOrdinaryDirectory(absoluteRoot, "package cache root");
  const target = join(root, CODEX_PREFLIGHT_PACKAGE.filename);
  try {
    const existing = await verifyCodexPackageFile({ packagePath: target });
    return { ...existing, downloaded: false };
  } catch (error) {
    if (!(error instanceof CodexPackageError) || error.code !== "PACKAGE_NOT_FOUND") throw error;
  }

  const temporary = join(root, `.${CODEX_PREFLIGHT_PACKAGE.filename}.${randomUUID()}.partial`);
  try {
    const response = await fetcher(CODEX_PREFLIGHT_PACKAGE.tarball_url, {
      headers: { accept: "application/octet-stream" },
      redirect: "follow",
    });
    if (!response?.ok || !response.body) {
      throw packageError("PACKAGE_FETCH_FAILED", `registry returned HTTP ${String(response?.status ?? "unknown")}`);
    }
    const declared = response.headers?.get?.("content-length");
    if (declared !== null && declared !== String(CODEX_PREFLIGHT_PACKAGE.package_bytes)) {
      throw packageError("PACKAGE_INTEGRITY_MISMATCH", "registry content-length differs from the pin");
    }
    const validator = validatingTransform();
    await pipeline(
      Readable.fromWeb(response.body),
      validator.stream,
      createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
    );
    assertCodexPackageFacts(validator.facts());
    await rename(temporary, target);
    return { ...(await verifyCodexPackageFile({ packagePath: target })), downloaded: true };
  } catch (cause) {
    await rm(temporary, { force: true });
    if (cause instanceof CodexPackageError) throw cause;
    throw new CodexPackageError("PACKAGE_FETCH_FAILED", "pinned Codex package download failed", { cause });
  }
}
