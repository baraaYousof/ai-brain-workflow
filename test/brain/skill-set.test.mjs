import { equal, match, ok } from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, link, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { REQUIRED_BRAIN_SKILLS, validateSkillSet } from "../../src/integrations/skill-set.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(import.meta.dirname, "../..");
const skillsRoot = resolve(repositoryRoot, "integrations", "skills");

test("the complete public Brain skill set is structurally valid and dependency-free", async () => {
  const result = await validateSkillSet({ skillsRoot });
  equal(result.valid, true, JSON.stringify(result.errors, null, 2));
  equal(result.error_count, 0);
  ok(result.skill_count >= REQUIRED_BRAIN_SKILLS.length);
});

test("the opening skill teaches a read-only non-linear workflow and routes every public capability", async () => {
  const source = await readFile(resolve(skillsRoot, "brain", "SKILL.md"), "utf8");
  for (const skill of [
    "shape-software-project",
    "adopt-software-project",
    "investigate-software",
    "design-product-experience",
    "govern-project-decision",
    "deliver-software-feature",
    "assure-software-quality",
    "release-software-product",
    "maintain-software-project",
    "orchestrate-software-work",
  ]) match(source, new RegExp(`\\b${skill}\\b`, "u"));
  match(source, /Opening and routing are read-only/u);
  match(source, /Several proposal matches/u);
  match(source, /No canonical or proposal match/u);
  match(source, /Never replace a failed check by scanning the vault/u);
  match(source, /canonical-memory connection and proposal-workspace connection as two separately labeled fields/u);
  match(source, /Do not recommend adoption merely because the proposal resolver returned `none`/u);
  match(source, /Do not add an unsolicited Git status or file inventory/u);
  match(source, /Do not dump environment variables, inventory the checkout/u);
  match(source, /Do not introduce a temporary shell variable/u);
  match(source, /The three checks are the existence test/u);
});

test("direct specialist entry preserves orientation and known-project boundaries", async () => {
  const adoption = await readFile(resolve(skillsRoot, "adopt-software-project", "SKILL.md"), "utf8");
  match(adoption, /canonical status reports a project match, stop adoption/u);
  match(adoption, /missing proposal alone does not make a repository unknown/u);

  for (const name of [
    "design-product-experience",
    "govern-project-decision",
    "assure-software-quality",
    "release-software-product",
    "maintain-software-project",
  ]) {
    const source = await readFile(resolve(skillsRoot, name, "SKILL.md"), "utf8");
    match(source, /run `brain` once for read-only orientation and return here without asking it to choose another route/u, name);
  }

  const release = await readFile(resolve(skillsRoot, "release-software-product", "SKILL.md"), "utf8");
  match(release, /For a canonical-only project/u);
  match(release, /do not pass a canonical project ID to the proposal helper/u);
});

test("temporary reasoning-source and provider dependencies are absent from live skills", async () => {
  for (const name of REQUIRED_BRAIN_SKILLS) {
    const source = await readFile(resolve(skillsRoot, name, "SKILL.md"), "utf8");
    equal(/deep-thinking-methodology/iu.test(source), false, name);
    equal(/Claude Fable 5/iu.test(source), false, name);
    equal(/[A-Za-z]:\\/u.test(source), false, name);
  }
});

test("skill validation rejects duplicate picker labels and nested linked files", async () => {
  const parent = await mkdtemp(join(tmpdir(), "ai-brain-skill-validation-controls-"));
  const copiedSkills = join(parent, "skills");
  await cp(skillsRoot, copiedSkills, { recursive: true });

  const adopterInterface = resolve(copiedSkills, "adopt-software-project", "agents", "openai.yaml");
  const interfaceText = await readFile(adopterInterface, "utf8");
  await writeFile(adopterInterface, interfaceText.replace(
    'display_name: "Adopt Software Project"',
    'display_name: "AI Development Brain"',
  ));

  const external = join(parent, "external.txt");
  const nestedLink = resolve(copiedSkills, "brain", "references", "linked.txt");
  await writeFile(external, "outside the skill tree");
  await link(external, nestedLink);

  const result = await validateSkillSet({ skillsRoot: copiedSkills });
  ok(result.errors.some((error) => error.code === "DUPLICATE_DISPLAY_NAME"));
  ok(result.errors.some((error) => error.code === "UNSAFE_SKILL_ENTRY" && error.path.endsWith("linked.txt")));
});

test("the dependency-free validation CLI reports the checked skill set", async () => {
  const { stdout, stderr } = await execFileAsync(process.execPath, [resolve(repositoryRoot, "scripts", "validate-skills.mjs")], {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 1_000_000,
  });
  equal(stderr, "");
  const result = JSON.parse(stdout);
  equal(result.kind, "brain-skill-set-validation");
  equal(result.valid, true);
});
