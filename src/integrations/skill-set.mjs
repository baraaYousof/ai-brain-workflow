import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const REQUIRED_BRAIN_SKILLS = Object.freeze([
  "adopt-software-project",
  "ai-development-brain",
  "assure-software-quality",
  "brain",
  "deliver-software-feature",
  "design-product-experience",
  "govern-project-decision",
  "investigate-software",
  "maintain-software-project",
  "navigate-codebase",
  "orchestrate-software-work",
  "release-software-product",
  "shape-software-project",
]);

export const SKILL_SET_LIMITS = Object.freeze({
  maxFileBytes: 256_000,
  maxSkillLines: 500,
  maxReferenceLines: 800,
  maxEntriesPerSkill: 512,
  maxSkillTreeBytes: 8_000_000,
  maxSkills: 64,
});

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const ALLOWED_DIRECTORIES = new Set(["agents", "assets", "references", "scripts"]);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function compareText(left, right) {
  return left === right ? 0 : left < right ? -1 : 1;
}

function contained(root, target) {
  const child = relative(root, target);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function issue(code, path, message) {
  return { code, path, message };
}

async function readBoundedRegularFile(path, root, label) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata?.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) {
    throw new Error(`${label} must be a regular non-linked file`);
  }
  if (metadata.size > SKILL_SET_LIMITS.maxFileBytes) throw new Error(`${label} exceeds the byte limit`);
  const canonical = await realpath(path);
  if (!contained(root, canonical)) throw new Error(`${label} escapes the skill root`);
  const bytes = await readFile(path);
  if (bytes.length > SKILL_SET_LIMITS.maxFileBytes) throw new Error(`${label} exceeds the byte limit`);
  try {
    return decoder.decode(bytes).replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  } catch {
    throw new Error(`${label} is not valid UTF-8`);
  }
}

async function auditSkillTree(skillRoot, name) {
  const errors = [];
  const pending = [{ path: skillRoot, relativePath: name }];
  let entryCount = 0;
  let totalBytes = 0;
  while (pending.length > 0) {
    const directory = pending.pop();
    const entries = (await readdir(directory.path, { withFileTypes: true }))
      .sort((left, right) => compareText(left.name, right.name));
    for (const entry of entries) {
      entryCount += 1;
      const relativePath = `${directory.relativePath}/${entry.name}`;
      if (entryCount > SKILL_SET_LIMITS.maxEntriesPerSkill) {
        errors.push(issue("SKILL_TREE_LIMIT", name, "skill exceeds its entry-count limit"));
        return errors;
      }
      const path = resolve(directory.path, entry.name);
      const metadata = await lstat(path).catch(() => null);
      if (!metadata || metadata.isSymbolicLink()) {
        errors.push(issue("UNSAFE_SKILL_ENTRY", relativePath, "skill entries must not be links or junctions"));
        continue;
      }
      const canonical = await realpath(path).catch(() => null);
      if (!canonical || !contained(skillRoot, canonical)) {
        errors.push(issue("UNSAFE_SKILL_ENTRY", relativePath, "skill entry escapes its directory"));
        continue;
      }
      if (metadata.isDirectory()) {
        pending.push({ path: canonical, relativePath });
        continue;
      }
      if (!metadata.isFile() || metadata.nlink !== 1) {
        errors.push(issue("UNSAFE_SKILL_ENTRY", relativePath, "skill files must be regular and non-linked"));
        continue;
      }
      if (metadata.size > SKILL_SET_LIMITS.maxFileBytes) {
        errors.push(issue("SKILL_FILE_TOO_LARGE", relativePath, "skill file exceeds its byte limit"));
        continue;
      }
      totalBytes += metadata.size;
      if (totalBytes > SKILL_SET_LIMITS.maxSkillTreeBytes) {
        errors.push(issue("SKILL_TREE_LIMIT", name, "skill exceeds its total byte limit"));
        return errors;
      }
    }
  }
  return errors;
}

function parseFrontmatter(text) {
  if (!text.startsWith("---\n")) return { error: "SKILL.md must start with YAML frontmatter" };
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) return { error: "SKILL.md frontmatter is not closed" };
  const properties = new Map();
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^([a-z_]+):\s*(.+)$/u.exec(line);
    if (!match) return { error: "frontmatter must use one-line key/value fields" };
    if (properties.has(match[1])) return { error: `duplicate frontmatter field ${match[1]}` };
    properties.set(match[1], match[2].trim().replace(/^"|"$/gu, ""));
  }
  return { body: text.slice(end + 5), properties };
}

function quotedYamlValue(text, key) {
  const match = new RegExp(`^\\s*${key}:\\s*"([^"]+)"\\s*$`, "mu").exec(text);
  return match?.[1] ?? null;
}

async function validateSkill({ root, directory }) {
  const errors = [];
  const warnings = [];
  const name = directory.name;
  const skillRoot = resolve(root, name);
  if (!SKILL_NAME_PATTERN.test(name)) errors.push(issue("INVALID_SKILL_NAME", name, "skill directory must use lowercase hyphen-case"));
  if (!directory.isDirectory() || directory.isSymbolicLink()) {
    errors.push(issue("UNSAFE_SKILL_PATH", name, "skill must be a regular directory"));
    return { errors, name, warnings };
  }

  const canonicalSkillRoot = await realpath(skillRoot).catch(() => null);
  if (!canonicalSkillRoot || !contained(root, canonicalSkillRoot)) {
    errors.push(issue("UNSAFE_SKILL_PATH", name, "skill directory escapes the integration root"));
    return { errors, name, warnings };
  }

  errors.push(...await auditSkillTree(canonicalSkillRoot, name));

  const entries = await readdir(canonicalSkillRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) errors.push(issue("UNSAFE_SKILL_ENTRY", `${name}/${entry.name}`, "linked skill entries are forbidden"));
    else if (entry.isDirectory() && !ALLOWED_DIRECTORIES.has(entry.name)) {
      errors.push(issue("UNEXPECTED_SKILL_DIRECTORY", `${name}/${entry.name}`, "unexpected skill directory"));
    }
  }

  let skillText;
  try {
    skillText = await readBoundedRegularFile(resolve(canonicalSkillRoot, "SKILL.md"), canonicalSkillRoot, `${name}/SKILL.md`);
  } catch (error) {
    errors.push(issue("INVALID_SKILL_FILE", `${name}/SKILL.md`, error.message));
    return { errors, name, warnings };
  }
  const lineCount = skillText.split("\n").length;
  if (lineCount > SKILL_SET_LIMITS.maxSkillLines) errors.push(issue("SKILL_TOO_LONG", `${name}/SKILL.md`, "skill exceeds 500 lines"));
  if (/\bdeep-thinking-methodology\b/iu.test(skillText) || /[A-Za-z]:\\/u.test(skillText)) {
    errors.push(issue("NON_PORTABLE_SKILL_SOURCE", `${name}/SKILL.md`, "skill contains a temporary methodology dependency or absolute Windows path"));
  }

  const parsed = parseFrontmatter(skillText);
  if (parsed.error) {
    errors.push(issue("INVALID_FRONTMATTER", `${name}/SKILL.md`, parsed.error));
  } else {
    const keys = [...parsed.properties.keys()].sort(compareText);
    if (JSON.stringify(keys) !== JSON.stringify(["description", "name"])) {
      errors.push(issue("INVALID_FRONTMATTER_FIELDS", `${name}/SKILL.md`, "frontmatter must contain only name and description"));
    }
    if (parsed.properties.get("name") !== name) errors.push(issue("SKILL_NAME_MISMATCH", `${name}/SKILL.md`, "frontmatter name must match its directory"));
    const description = parsed.properties.get("description") ?? "";
    if (description.length < 40 || description.length > 1_000) {
      errors.push(issue("INVALID_DESCRIPTION", `${name}/SKILL.md`, "description must be bounded and explain its trigger"));
    }
    if (!/^#\s+\S/mu.test(parsed.body)) errors.push(issue("MISSING_SKILL_HEADING", `${name}/SKILL.md`, "skill body needs a top-level heading"));
  }

  const links = [...skillText.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)].map((match) => match[1]);
  for (const link of links) {
    if (/^(?:https?:|#)/u.test(link)) continue;
    if (isAbsolute(link) || link.includes("..")) {
      errors.push(issue("UNSAFE_SKILL_LINK", `${name}/SKILL.md`, `unsafe local link: ${link}`));
      continue;
    }
    const target = resolve(canonicalSkillRoot, ...link.split("/"));
    if (!contained(canonicalSkillRoot, target) || !(await lstat(target).catch(() => null))?.isFile()) {
      errors.push(issue("MISSING_SKILL_LINK", `${name}/SKILL.md`, `missing local reference: ${link}`));
    }
  }

  let interfaceText;
  try {
    interfaceText = await readBoundedRegularFile(resolve(canonicalSkillRoot, "agents", "openai.yaml"), canonicalSkillRoot, `${name}/agents/openai.yaml`);
  } catch (error) {
    errors.push(issue("INVALID_SKILL_INTERFACE", `${name}/agents/openai.yaml`, error.message));
    return { errors, name, warnings };
  }
  const displayName = quotedYamlValue(interfaceText, "display_name");
  const shortDescription = quotedYamlValue(interfaceText, "short_description");
  const defaultPrompt = quotedYamlValue(interfaceText, "default_prompt");
  if (!displayName) errors.push(issue("INVALID_SKILL_INTERFACE", `${name}/agents/openai.yaml`, "display_name must be a quoted string"));
  if (!shortDescription || shortDescription.length < 25 || shortDescription.length > 64) {
    errors.push(issue("INVALID_SKILL_INTERFACE", `${name}/agents/openai.yaml`, "short_description must contain 25 through 64 characters"));
  }
  if (!defaultPrompt || !defaultPrompt.includes(`$${name}`)) {
    errors.push(issue("INVALID_SKILL_INTERFACE", `${name}/agents/openai.yaml`, `default_prompt must explicitly mention $${name}`));
  }
  if (/^dependencies:/mu.test(interfaceText) || /\bmcp\b/iu.test(interfaceText)) {
    errors.push(issue("FORBIDDEN_SKILL_DEPENDENCY", `${name}/agents/openai.yaml`, "Brain skills must not declare MCP or tool dependencies"));
  }

  const referencesRoot = resolve(canonicalSkillRoot, "references");
  const referenceEntries = await readdir(referencesRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of referenceEntries) {
    if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith(".md")) {
      errors.push(issue("INVALID_SKILL_REFERENCE", `${name}/references/${entry.name}`, "references must be regular Markdown files"));
      continue;
    }
    try {
      const reference = await readBoundedRegularFile(resolve(referencesRoot, entry.name), canonicalSkillRoot, `${name}/references/${entry.name}`);
      if (reference.split("\n").length > SKILL_SET_LIMITS.maxReferenceLines) {
        errors.push(issue("SKILL_REFERENCE_TOO_LONG", `${name}/references/${entry.name}`, "reference exceeds its line limit"));
      }
      if (encoder.encode(reference).length === 0) warnings.push(issue("EMPTY_SKILL_REFERENCE", `${name}/references/${entry.name}`, "reference is empty"));
    } catch (error) {
      errors.push(issue("INVALID_SKILL_REFERENCE", `${name}/references/${entry.name}`, error.message));
    }
  }
  return { displayName, errors, name, warnings };
}

export async function validateSkillSet({ skillsRoot } = {}) {
  if (typeof skillsRoot !== "string" || !isAbsolute(skillsRoot)) throw new TypeError("skillsRoot must be an absolute path");
  const root = await realpath(skillsRoot).catch(() => null);
  const metadata = root ? await lstat(root).catch(() => null) : null;
  if (!metadata?.isDirectory() || metadata.isSymbolicLink()) throw new TypeError("skillsRoot must be a regular directory");
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => !entry.name.startsWith("."))
    .sort((left, right) => compareText(left.name, right.name));
  if (entries.length > SKILL_SET_LIMITS.maxSkills) throw new TypeError("skill count exceeds the validation limit");

  const errors = [];
  const warnings = [];
  const displayNames = new Map();
  const names = new Set(entries.map((entry) => entry.name));
  for (const name of REQUIRED_BRAIN_SKILLS) {
    if (!names.has(name)) errors.push(issue("MISSING_REQUIRED_SKILL", name, "required Brain skill is missing"));
  }
  for (const directory of entries) {
    const result = await validateSkill({ root, directory });
    errors.push(...result.errors);
    warnings.push(...result.warnings);
    if (result.displayName) {
      const key = result.displayName.toLowerCase();
      const existing = displayNames.get(key);
      if (existing) {
        errors.push(issue(
          "DUPLICATE_DISPLAY_NAME",
          `${result.name}/agents/openai.yaml`,
          `display_name duplicates ${existing}/agents/openai.yaml`,
        ));
      } else {
        displayNames.set(key, result.name);
      }
    }
  }
  errors.sort((left, right) => compareText(left.path, right.path) || compareText(left.code, right.code));
  warnings.sort((left, right) => compareText(left.path, right.path) || compareText(left.code, right.code));
  return {
    kind: "brain-skill-set-validation",
    authority: "structural-only",
    acceptance_effect: null,
    canonical_memory_write: false,
    valid: errors.length === 0,
    skill_count: entries.length,
    required_skill_count: REQUIRED_BRAIN_SKILLS.length,
    error_count: errors.length,
    warning_count: warnings.length,
    errors,
    warnings,
  };
}
