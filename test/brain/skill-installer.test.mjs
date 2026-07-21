import { deepEqual, equal, rejects } from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { REQUIRED_BRAIN_SKILLS } from "../../src/integrations/skill-set.mjs";
import { installBrainSkills } from "../../src/integrations/skill-installer.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const sourceRoot = resolve(repositoryRoot, "integrations", "skills");

test("skill installation dry-run is read-only and complete", async () => {
  const parent = await mkdtemp(join(tmpdir(), "ai-brain-skill-install-plan-"));
  const target = join(parent, "skills");
  const result = await installBrainSkills({ sourceRoot, targetRoot: target, mode: "copy", dryRun: true });
  equal(result.dry_run, true);
  equal(result.canonical_target_root, null);
  deepEqual(result.skills, REQUIRED_BRAIN_SKILLS);
  equal(result.installed_count, 0);
  equal(result.pending_count, REQUIRED_BRAIN_SKILLS.length);
  deepEqual(result.installed_skills, []);
  deepEqual(result.pending_skills, REQUIRED_BRAIN_SKILLS);
  equal(await lstat(target).catch(() => null), null);
});

test("link installation can add missing skills without replacing verified existing links", async () => {
  const parent = await mkdtemp(join(tmpdir(), "ai-brain-skill-install-links-"));
  const target = join(parent, "skills");
  await installBrainSkills({ sourceRoot, targetRoot: target, mode: "link" });
  const repeated = await installBrainSkills({ sourceRoot, targetRoot: target, mode: "link", addMissing: true });
  equal(repeated.installed_count, 0);
  equal(repeated.pending_count, 0);
  equal(repeated.existing_count, REQUIRED_BRAIN_SKILLS.length);
  deepEqual(repeated.existing_skills, REQUIRED_BRAIN_SKILLS);
});

test("installation accepts a target directory link and reports its canonical destination", async () => {
  const parent = await mkdtemp(join(tmpdir(), "ai-brain-skill-install-target-link-"));
  const canonicalTarget = join(parent, "shared-skills");
  const targetLink = join(parent, "product-skills");
  await mkdir(canonicalTarget);
  await symlink(canonicalTarget, targetLink, process.platform === "win32" ? "junction" : "dir");
  const result = await installBrainSkills({ sourceRoot, targetRoot: targetLink, mode: "link", dryRun: true });
  equal(result.target_root, targetLink);
  equal(result.canonical_target_root, canonicalTarget);
  equal(result.installed_count, 0);
  equal(result.pending_count, REQUIRED_BRAIN_SKILLS.length);
});

test("copy installation creates the validated set and refuses overwrite", async () => {
  const parent = await mkdtemp(join(tmpdir(), "ai-brain-skill-install-copy-"));
  const target = join(parent, "skills");
  const result = await installBrainSkills({ sourceRoot, targetRoot: target, mode: "copy" });
  equal(result.requires_ai_brain_home, true);
  equal(result.canonical_target_root, target);
  equal(result.installed_count, REQUIRED_BRAIN_SKILLS.length);
  equal(result.pending_count, 0);
  deepEqual((await readdir(target)).sort(), [...REQUIRED_BRAIN_SKILLS].sort());
  await rejects(
    () => installBrainSkills({ sourceRoot, targetRoot: target, mode: "copy" }),
    (error) => error?.code === "DESTINATION_EXISTS",
  );
});
