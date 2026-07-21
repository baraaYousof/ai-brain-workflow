import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";

import { BrainAccessError, normalizeRepositoryRemote } from "./vault-access.mjs";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 2_000;
const GIT_MAX_BUFFER_BYTES = 16_384;

async function runGit(repository, arguments_) {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repository, ...arguments_], {
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function resolveRepositoryIdentity(repository) {
  if (typeof repository !== "string" || !isAbsolute(repository)) {
    throw new BrainAccessError("INVALID_REPOSITORY", "repository must resolve to an existing directory");
  }

  const canonicalInput = await realpath(repository).catch(() => null);
  const metadata = canonicalInput ? await stat(canonicalInput).catch(() => null) : null;
  if (!metadata?.isDirectory()) {
    throw new BrainAccessError("INVALID_REPOSITORY", "repository must resolve to an existing directory");
  }

  const reportedRoot = await runGit(canonicalInput, ["rev-parse", "--show-toplevel"]);
  const canonicalRoot = reportedRoot ? await realpath(reportedRoot).catch(() => null) : null;
  const rootMetadata = canonicalRoot ? await stat(canonicalRoot).catch(() => null) : null;
  const workspaceRoot = rootMetadata?.isDirectory() ? canonicalRoot : canonicalInput;

  const remote = normalizeRepositoryRemote(await runGit(workspaceRoot, ["remote", "get-url", "origin"]));
  return Object.freeze({
    workspaceRoots: [workspaceRoot],
    repositoryRemotes: remote ? [remote] : [],
  });
}
