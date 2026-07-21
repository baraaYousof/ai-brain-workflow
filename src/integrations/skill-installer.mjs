import { cp, lstat, mkdir, realpath, stat, symlink } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { REQUIRED_BRAIN_SKILLS, validateSkillSet } from "./skill-set.mjs";

export class SkillInstallerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SkillInstallerError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new SkillInstallerError(code, message);
}

function contained(root, target) {
  const child = relative(root, target);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

async function regularDirectory(path, label) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata?.isDirectory() || metadata.isSymbolicLink()) fail("INVALID_DIRECTORY", `${label} must be a regular directory`);
  return realpath(path);
}

async function targetDirectory(path, label) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata) return null;
  const canonical = await realpath(path).catch(() => null);
  const canonicalMetadata = canonical ? await stat(canonical).catch(() => null) : null;
  if (!canonical || !canonicalMetadata?.isDirectory()) {
    fail("INVALID_DIRECTORY", `${label} must resolve to a directory`);
  }
  return canonical;
}

function samePath(left, right) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export async function installBrainSkills({ sourceRoot, targetRoot, mode = "link", dryRun = false, addMissing = false } = {}) {
  if (typeof sourceRoot !== "string" || !isAbsolute(sourceRoot)) fail("INVALID_ARGUMENT", "sourceRoot must be absolute");
  if (typeof targetRoot !== "string" || !isAbsolute(targetRoot)) fail("INVALID_ARGUMENT", "targetRoot must be absolute");
  if (!["copy", "link"].includes(mode)) fail("INVALID_ARGUMENT", "mode must be copy or link");
  if (typeof dryRun !== "boolean") fail("INVALID_ARGUMENT", "dryRun must be boolean");
  if (typeof addMissing !== "boolean") fail("INVALID_ARGUMENT", "addMissing must be boolean");
  if (addMissing && mode !== "link") fail("INVALID_ARGUMENT", "addMissing is supported only for verified links");

  const source = await regularDirectory(sourceRoot, "skill source");
  const validation = await validateSkillSet({ skillsRoot: source });
  if (!validation.valid) fail("INVALID_SOURCE", "the source skill set failed structural validation");

  const targetCandidate = resolve(targetRoot);
  if (contained(source, targetCandidate)) fail("UNSAFE_TARGET", "the target skill directory cannot be inside the source skill set");
  const canonicalExistingTarget = await targetDirectory(targetCandidate, "target skill directory");
  let canonicalTarget = canonicalExistingTarget;
  const targetBase = canonicalExistingTarget ?? targetCandidate;
  if (contained(source, targetBase)) fail("UNSAFE_TARGET", "the canonical target cannot be inside the source skill set");

  const operations = [];
  const existingSkills = [];
  for (const name of REQUIRED_BRAIN_SKILLS) {
    const sourcePath = resolve(source, name);
    const destination = resolve(targetBase, name);
    if (!contained(targetBase, destination)) fail("UNSAFE_TARGET", "a skill destination escapes the target directory");
    await regularDirectory(sourcePath, `${name} source`);
    if (await lstat(destination).catch(() => null)) {
      if (!addMissing) fail("DESTINATION_EXISTS", `${name} already exists in the target; installation is create-only`);
      const [canonicalSource, canonicalDestination] = await Promise.all([
        realpath(sourcePath),
        realpath(destination).catch(() => null),
      ]);
      if (!canonicalDestination || !samePath(canonicalSource, canonicalDestination)) {
        fail("DESTINATION_CONFLICT", `${name} exists but does not resolve to this checkout's skill`);
      }
      existingSkills.push(name);
      continue;
    }
    operations.push({ destination, name, source: sourcePath });
  }

  if (!dryRun) {
    if (!canonicalExistingTarget) await mkdir(targetCandidate, { recursive: true });
    canonicalTarget = await targetDirectory(targetCandidate, "target skill directory");
    if (contained(source, canonicalTarget)) fail("UNSAFE_TARGET", "the canonical target cannot be inside the source skill set");
    for (const operation of operations) {
      const destination = resolve(canonicalTarget, operation.name);
      if (mode === "copy") {
        await cp(operation.source, destination, { recursive: true, force: false, errorOnExist: true });
      } else {
        await symlink(operation.source, destination, process.platform === "win32" ? "junction" : "dir");
      }
    }
  }

  return {
    kind: "brain-skill-installation",
    authority: "user-requested-local-integration",
    acceptance_effect: null,
    canonical_memory_write: false,
    dry_run: dryRun,
    add_missing: addMissing,
    mode,
    source_root: source,
    target_root: targetCandidate,
    canonical_target_root: canonicalTarget,
    skill_count: operations.length + existingSkills.length,
    installed_count: dryRun ? 0 : operations.length,
    pending_count: dryRun ? operations.length : 0,
    existing_count: existingSkills.length,
    skills: [...existingSkills, ...operations.map((operation) => operation.name)].sort(),
    installed_skills: dryRun ? [] : operations.map((operation) => operation.name),
    pending_skills: dryRun ? operations.map((operation) => operation.name) : [],
    existing_skills: existingSkills,
    requires_ai_brain_home: mode === "copy",
    next_action: operations.length === 0
      ? "all required Brain skills already resolve to this checkout"
      : dryRun
        ? "inspect this plan, then repeat without --dry-run to create the missing skill entries"
        : mode === "copy"
          ? "set AI_BRAIN_HOME to this checkout before using the copied skills"
          : "open the agent's skill picker and activate brain inside a software repository",
  };
}
