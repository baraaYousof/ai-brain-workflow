import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  link,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import {
  SHAPING_PHASES,
  buildExactShapingPacket,
  buildShapingContextProfile,
  deriveShapingPhase,
  isShapingPhase,
  serializedJsonLineBytes,
  shapingPhaseNoteNames,
} from "./shaping-context.mjs";

export const PLANNING_AUTHORITY = "proposal-only";
export const PROJECT_DRAFT_LIMITS = Object.freeze({
  maxIdeaBytes: 32_000,
  maxReviewBytes: 96_000,
  maxNoteBytes: 256_000,
  maxPacketBytes: 128_000,
  minPacketBytes: 4_000,
  defaultPacketBytes: 64_000,
  defaultPhasePacketBytes: 128_000,
  maxSlugChars: 40,
  maxTitleChars: 120,
  maxPortablePathChars: 240,
  maxClarificationRounds: 3,
  maxClarificationQuestionsPerRound: 3,
  maxReviewRounds: 3,
  maxFindings: 50,
  maxProjectCandidates: 500,
  maxRepositoryMatches: 16,
});

export const WORKFLOW_STATUSES = Object.freeze([
  "draft",
  "waiting-user",
  "in-review",
  "planning-ready",
  "abandoned",
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const PROJECT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{8}$/u;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REVIEW_FILE_PATTERN = /^20 Critical Review (0[1-3])\.md$/u;
const CRITIC_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const FINDING_ID_PATTERN = /^F-[0-9]{3}$/u;
const DECISION_ID_PATTERN = /^DEC-[0-9]{3}$/u;
const FEATURE_ID_PATTERN = /^FEAT-[0-9]{3}$/u;
const SCENARIO_ID_PATTERN = /^AC-[0-9]{3}$/u;
const CONSTITUTION_RULE_ID_PATTERN = /^CONST-[0-9]{3}$/u;
const STARTED_FEATURE_FILE_PATTERN = /^40 (FEAT-[0-9]{3}) Contract\.md$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SENTINEL_PATTERN = /\{\{FIELD:[A-Z0-9_]+\}\}/gu;
const RESERVED_WINDOWS_NAMES = new Set([
  "aux",
  "clock$",
  "con",
  "nul",
  "prn",
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`),
]);

const TEMPLATE_FILES = Object.freeze({
  intake: "Project Intake.md",
  architecture: "Architecture Draft.md",
  constitution: "Engineering Constitution.md",
  review: "Critical Review.md",
  specification: "Specification Draft.md",
});

const START_FILES = Object.freeze([
  { key: "intake", name: "00 Intake.md" },
  { key: "architecture", name: "10 Architecture Draft.md" },
  { key: "constitution", name: "15 Engineering Constitution.md" },
  { key: "specification", name: "30 Specification Draft.md" },
]);

const INTAKE_HEADINGS = Object.freeze([
  "Original idea",
  "Users and problem",
  "Desired outcomes",
  "Scope boundaries",
  "Constraints",
  "Success evidence",
  "Clarification record",
  "Assumptions",
  "Open product-intent questions",
  "Human decisions",
]);

const ARCHITECTURE_HEADINGS = Object.freeze([
  "Context and goals",
  "Quality attributes",
  "System boundary",
  "Components and responsibilities",
  "Data flow",
  "Control flow",
  "Interfaces and contracts",
  "Security and privacy",
  "Failure and recovery",
  "Alternatives and trade-offs",
  "Architecture decisions",
  "Verification strategy",
  "Rollback and evolution",
  "Assumptions and open risks",
]);

const CONSTITUTION_HEADINGS = Object.freeze([
  "Technology stack",
  "Repository structure",
  "Module boundaries",
  "Naming rules",
  "Testing and quality gates",
  "Error handling and observability",
  "Security and configuration",
  "Reviewer entrypoints and documentation",
  "Maintenance and evolution",
  "Enforceable rules",
  "Exceptions and open engineering questions",
]);

const CONSTITUTION_CATEGORIES = Object.freeze([
  "architecture",
  "documentation",
  "errors-observability",
  "maintenance",
  "naming",
  "security-configuration",
  "testing",
]);

const SPECIFICATION_HEADINGS = Object.freeze([
  "Product outcome",
  "Users and value",
  "Included scope",
  "Non-goals",
  "Constraints",
  "Interfaces and data",
  "Features",
  "Acceptance scenarios",
  "Rollout and rollback",
  "Verification plan",
  "Traceability",
  "Remaining uncertainties",
]);

const REVIEW_HEADINGS = Object.freeze([
  "Provenance",
  "Verbatim critic output",
  "Dispositions",
]);

export class ProjectDraftError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ProjectDraftError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new ProjectDraftError(code, message);
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function isContained(root, target) {
  const child = relative(root, target);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function assertPortablePath(path, label) {
  if (path.length > PROJECT_DRAFT_LIMITS.maxPortablePathChars) {
    fail("PATH_TOO_LONG", `${label} exceeds the portable path limit`);
  }
  return path;
}

function utf8Length(value) {
  return encoder.encode(value).length;
}

export function normalizePlanningText(value) {
  const withoutBom = value.startsWith("\uFEFF") ? value.slice(1) : value;
  return withoutBom.replaceAll("\r\n", "\n").replaceAll("\r", "\n").normalize("NFC");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function jsonBytes(value) {
  return utf8Length(JSON.stringify(value));
}

function clampInteger(value, fallback, minimum, maximum, name) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    fail("INVALID_ARGUMENT", `${name} must be an integer from ${minimum} through ${maximum}`);
  }
  return value;
}

function yamlQuote(value) {
  return JSON.stringify(String(value));
}

function validateTitle(value) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > PROJECT_DRAFT_LIMITS.maxTitleChars ||
    /[\u0000-\u001f\u007f]/u.test(value) ||
    value.includes("{{") ||
    value.includes("}}")
  ) {
    fail("INVALID_ARGUMENT", "title must be a bounded single-line value without template markers");
  }
  return value.trim();
}

export function validateProjectSlug(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > PROJECT_DRAFT_LIMITS.maxSlugChars ||
    !SLUG_PATTERN.test(value) ||
    RESERVED_WINDOWS_NAMES.has(value)
  ) {
    fail(
      "INVALID_ARGUMENT",
      "slug must be 1-40 lowercase ASCII letters, digits, or single hyphens and not a reserved device name",
    );
  }
  return value;
}

function validateProjectId(value) {
  const slug = typeof value === "string" ? value.slice(0, -9) : "";
  if (
    typeof value !== "string" ||
    !PROJECT_ID_PATTERN.test(value) ||
    slug.length === 0 ||
    slug.length > PROJECT_DRAFT_LIMITS.maxSlugChars ||
    !SLUG_PATTERN.test(slug) ||
    RESERVED_WINDOWS_NAMES.has(slug)
  ) {
    fail("INVALID_PROJECT_ID", "project must be a generated planning project id");
  }
  return value;
}

function validateCriticId(value) {
  if (typeof value !== "string" || value.length > 40 || !CRITIC_ID_PATTERN.test(value)) {
    fail("INVALID_ARGUMENT", "critic must be a lowercase ASCII identifier");
  }
  return value;
}

function validateIdea(value) {
  if (typeof value !== "string") fail("INVALID_ARGUMENT", "idea must be UTF-8 text");
  const normalized = normalizePlanningText(value);
  if (
    normalized.trim().length === 0 ||
    normalized.includes("\0") ||
    utf8Length(normalized) > PROJECT_DRAFT_LIMITS.maxIdeaBytes
  ) {
    fail("INVALID_ARGUMENT", "idea must be non-empty and no larger than the bounded input limit");
  }
  return normalized;
}

function markdownFence(language, value) {
  const longest = Math.max(0, ...[...value.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${value}\n${fence}`;
}

function parseFrontmatter(text, path) {
  if (!text.startsWith("---\n")) fail("INVALID_DRAFT_NOTE", `${path} has no readable frontmatter`);
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) fail("INVALID_DRAFT_NOTE", `${path} has unclosed frontmatter`);

  const properties = new Map();
  for (const line of text.slice(4, end).split("\n")) {
    if (line.trim() === "" || /^\s/u.test(line)) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (!match) continue;
    if (properties.has(match[1])) fail("INVALID_DRAFT_NOTE", `${path} contains a duplicate property`);
    const raw = match[2].trim();
    let value = raw;
    if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        value = JSON.parse(raw);
      } catch {
        fail("INVALID_DRAFT_NOTE", `${path} contains an invalid quoted property`);
      }
    } else if (raw.startsWith("'") && raw.endsWith("'")) {
      value = raw.slice(1, -1);
    }
    properties.set(match[1], value);
  }
  return { body: text.slice(end + 5), properties };
}

function templateBody(text, name) {
  const parsed = parseFrontmatter(text, name);
  return parsed.body;
}

function replaceRequired(value, token, replacement, templateName) {
  if (!value.includes(token)) fail("INVALID_TEMPLATE", `${templateName} is missing ${token}`);
  return value.replaceAll(token, () => replacement);
}

function renderHeader({ projectId, createdAt, repository, noteKey, title, review }) {
  const lines = [
    "---",
    `id: ${yamlQuote(`${projectId}-${noteKey}`)}`,
    "kind: planning-proposal",
    "scope: project",
    "status: proposed",
    `project: ${yamlQuote(projectId)}`,
    `project_title: ${yamlQuote(title)}`,
    `created_at: ${yamlQuote(createdAt)}`,
    "source_type: user-and-agent-draft",
  ];

  if (noteKey === "intake") {
    lines.push(
      `repository: ${yamlQuote(repository)}`,
      "workflow_status: draft",
      "status_decided_by: pending",
      "question_rounds: 0",
    );
  } else {
    lines.push("depends_on:", '  - "[[00 Intake]]"');
    if (["constitution", "specification"].includes(noteKey)) {
      lines.push('  - "[[10 Architecture Draft]]"');
    }
    if (noteKey === "specification") {
      lines.push('  - "[[15 Engineering Constitution]]"');
    }
  }

  if (review) {
    lines.push(
      `review_round: ${review.round}`,
      `critic: ${yamlQuote(review.critic)}`,
      `packet_sha256: ${review.packetSha256}`,
      `critic_output_sha256: ${review.criticOutputSha256}`,
    );
  }

  lines.push("tags:", "  - brain/proposal", "  - brain/planning", "---", "");
  return lines.join("\n");
}

function assertRequiredHeadings(body, headings, path, blockers) {
  for (const heading of headings) {
    if (!body.split("\n").some((line) => line === `## ${heading}`)) {
      blockers.push({
        code: "MISSING_HEADING",
        path,
        field: heading,
        message: `missing required heading: ${heading}`,
      });
    }
  }
}

function extractNamedJson(body, name) {
  const expression = new RegExp("```json " + name + "\\n([\\s\\S]*?)\\n```", "gu");
  const matches = [...body.matchAll(expression)];
  if (matches.length === 0) return { error: `missing json ${name} block` };
  if (matches.length !== 1) return { error: `duplicate json ${name} blocks` };
  try {
    return { value: JSON.parse(matches[0][1]) };
  } catch {
    return { error: `invalid json ${name} block` };
  }
}

function extractMarkedFence(body, name) {
  const startMarker = `<!-- brain:${name}:start -->`;
  const endMarker = `<!-- brain:${name}:end -->`;
  const start = body.indexOf(startMarker);
  const end = body.lastIndexOf(endMarker);
  if (start === -1 || end === -1 || end <= start) return { error: `missing ${name} block` };
  const block = body.slice(start + startMarker.length, end).trim();
  const firstNewline = block.indexOf("\n");
  if (firstNewline === -1) return { error: `invalid ${name} fence` };
  const opening = block.slice(0, firstNewline);
  const openingMatch = /^(`{3,})(?:json)?$/u.exec(opening);
  if (!openingMatch || !block.endsWith(openingMatch[1])) return { error: `invalid ${name} fence` };
  return { value: block.slice(firstNewline + 1, -openingMatch[1].length).replace(/\n$/u, "") };
}

function extractMarkedText(body, name) {
  const startMarker = `<!-- brain:${name}:start -->`;
  const endMarker = `<!-- brain:${name}:end -->`;
  const start = body.indexOf(startMarker);
  const end = body.lastIndexOf(endMarker);
  if (start === -1 || end === -1 || end <= start) return null;
  return body.slice(start + startMarker.length, end).trim();
}

function validateIdArray(items, pattern, label, path, blockers) {
  if (!Array.isArray(items) || items.length === 0) {
    blockers.push({ code: `INVALID_${label}`, path, message: `${label.toLowerCase()} must be a non-empty array` });
    return new Set();
  }
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.id !== "string" || !pattern.test(item.id)) {
      blockers.push({ code: `INVALID_${label}`, path, message: `${label.toLowerCase()} contains an invalid id` });
      continue;
    }
    if (ids.has(item.id)) {
      blockers.push({ code: `DUPLICATE_${label}_ID`, path, field: item.id, message: `duplicate id: ${item.id}` });
    }
    ids.add(item.id);
  }
  return ids;
}

function isRepositoryRelativePath(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= PROJECT_DRAFT_LIMITS.maxPortablePathChars &&
    !isAbsolute(value) &&
    !value.includes("\\") &&
    !/[:*?"<>|]/u.test(value) &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    value.split("/").every((part) => (
      part !== "" && part !== "." && part !== ".." && !part.endsWith(".") && !part.endsWith(" ") && !RESERVED_WINDOWS_NAMES.has(part.toLowerCase())
    ));
}

function exactObjectKeys(value, expected) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort(compareText).join("\0") === [...expected].sort(compareText).join("\0");
}

function validateEngineeringConstitution(note, blockers) {
  assertRequiredHeadings(note.body, CONSTITUTION_HEADINGS, note.name, blockers);
  for (const sentinel of [...new Set(note.body.match(SENTINEL_PATTERN) ?? [])].sort(compareText)) {
    blockers.push({ code: "UNRESOLVED_FIELD", path: note.name, field: sentinel, message: `unresolved field: ${sentinel}` });
  }

  const layoutBlock = extractNamedJson(note.body, "brain-repository-layout");
  const rulesBlock = extractNamedJson(note.body, "brain-constitution-rules");
  if (layoutBlock.error) {
    blockers.push({ code: "INVALID_REPOSITORY_LAYOUT", path: note.name, message: layoutBlock.error });
  } else {
    const layout = layoutBlock.value;
    const layoutKeys = ["architecture_map", "backend", "commands", "entrypoints", "frontend", "reviewer_files", "source_roots", "technology_stack", "test_roots", "version"];
    if (!exactObjectKeys(layout, layoutKeys)) {
      blockers.push({ code: "INVALID_REPOSITORY_LAYOUT", path: note.name, message: "repository layout has unsupported or missing fields" });
    } else {
      if (layout.version !== 1) blockers.push({ code: "INVALID_REPOSITORY_LAYOUT_VERSION", path: note.name, field: "version", message: "repository layout version must equal 1" });
      const pathArrays = ["reviewer_files", "source_roots", "test_roots"];
      for (const field of pathArrays) {
        if (!Array.isArray(layout[field]) || layout[field].length === 0 || new Set(layout[field]).size !== layout[field].length || layout[field].some((item) => !isRepositoryRelativePath(item))) {
          blockers.push({ code: "INVALID_REPOSITORY_PATHS", path: note.name, field, message: `${field} must contain unique portable repository-relative paths` });
        }
      }
      if (!isRepositoryRelativePath(layout.architecture_map)) {
        blockers.push({ code: "INVALID_ARCHITECTURE_MAP", path: note.name, field: "architecture_map", message: "architecture_map must be a portable repository-relative path" });
      }
      const reviewerFiles = new Set(Array.isArray(layout.reviewer_files) ? layout.reviewer_files : []);
      for (const required of ["README.md", "AGENTS.md", "PROJECT_CONSTITUTION.md"]) {
        if (!reviewerFiles.has(required)) blockers.push({ code: "MISSING_REVIEWER_FILE", path: note.name, field: required, message: `${required} is required in reviewer_files` });
      }
      if (isRepositoryRelativePath(layout.architecture_map) && !reviewerFiles.has(layout.architecture_map)) {
        blockers.push({ code: "MISSING_ARCHITECTURE_ENTRYPOINT", path: note.name, field: "architecture_map", message: "the architecture map must also be a reviewer file" });
      }
      if (!Array.isArray(layout.technology_stack) || layout.technology_stack.length === 0) {
        blockers.push({ code: "MISSING_TECHNOLOGY_STACK", path: note.name, field: "technology_stack", message: "technology_stack must be a non-empty array" });
      } else {
        for (const [index, item] of layout.technology_stack.entries()) {
          if (!exactObjectKeys(item, ["name", "role", "version_policy"]) || [item?.name, item?.role, item?.version_policy].some((text) => typeof text !== "string" || text.trim().length === 0)) {
            blockers.push({ code: "INVALID_TECHNOLOGY_STACK", path: note.name, field: `technology_stack[${index}]`, message: "each technology needs name, role, and version_policy" });
          }
        }
      }
      for (const side of ["frontend", "backend"]) {
        const boundary = layout[side];
        if (!exactObjectKeys(boundary, ["applicable", "not_applicable_reason", "root"]) || typeof boundary.applicable !== "boolean") {
          blockers.push({ code: "INVALID_COMPONENT_BOUNDARY", path: note.name, field: side, message: `${side} must declare applicable, root, and not_applicable_reason` });
        } else if (boundary.applicable) {
          if (!isRepositoryRelativePath(boundary.root) || boundary.not_applicable_reason !== null) {
            blockers.push({ code: "INVALID_COMPONENT_BOUNDARY", path: note.name, field: side, message: `applicable ${side} requires a portable root and a null not_applicable_reason` });
          } else if (!new Set(layout.source_roots).has(boundary.root)) {
            blockers.push({ code: "UNDECLARED_COMPONENT_ROOT", path: note.name, field: side, message: `${side} root must also be declared in source_roots` });
          }
        } else if (boundary.root !== null || typeof boundary.not_applicable_reason !== "string" || boundary.not_applicable_reason.trim().length === 0) {
          blockers.push({ code: "UNEXPLAINED_COMPONENT_NA", path: note.name, field: side, message: `non-applicable ${side} requires a null root and a specific reason` });
        }
      }
      if (!Array.isArray(layout.entrypoints) || layout.entrypoints.length === 0) {
        blockers.push({ code: "MISSING_ENTRYPOINTS", path: note.name, field: "entrypoints", message: "at least one production entrypoint is required" });
      } else {
        for (const [index, entry] of layout.entrypoints.entries()) {
          if (!exactObjectKeys(entry, ["name", "path", "purpose"]) || !isRepositoryRelativePath(entry?.path) || [entry?.name, entry?.purpose].some((text) => typeof text !== "string" || text.trim().length === 0)) {
            blockers.push({ code: "INVALID_ENTRYPOINT", path: note.name, field: `entrypoints[${index}]`, message: "each entrypoint needs a name, portable path, and purpose" });
          }
        }
      }
      if (!Array.isArray(layout.commands) || layout.commands.length === 0) {
        blockers.push({ code: "MISSING_ENGINEERING_COMMANDS", path: note.name, field: "commands", message: "commands must declare structure and quality gates" });
      } else {
        const kinds = new Set();
        for (const [index, command] of layout.commands.entries()) {
          const validKind = ["build", "format", "lint", "structure", "test", "typecheck"].includes(command?.kind);
          if (!exactObjectKeys(command, ["applicable", "command", "kind", "not_applicable_reason"]) || !validKind || typeof command.applicable !== "boolean" || kinds.has(command.kind)) {
            blockers.push({ code: "INVALID_ENGINEERING_COMMAND", path: note.name, field: `commands[${index}]`, message: "commands require unique supported kinds and exact applicability fields" });
            continue;
          }
          kinds.add(command.kind);
          if (command.applicable ? (typeof command.command !== "string" || command.command.trim().length === 0 || command.not_applicable_reason !== null) : (command.command !== null || typeof command.not_applicable_reason !== "string" || command.not_applicable_reason.trim().length === 0)) {
            blockers.push({ code: "INVALID_ENGINEERING_COMMAND", path: note.name, field: command.kind, message: "applicable commands need command text; N/A commands need a reason" });
          }
        }
        for (const required of ["structure", "test"]) {
          const command = layout.commands.find((item) => item?.kind === required);
          if (!command?.applicable) blockers.push({ code: "MISSING_REQUIRED_GATE", path: note.name, field: required, message: `${required} must be an applicable command` });
        }
      }
    }
  }

  if (rulesBlock.error) {
    blockers.push({ code: "INVALID_CONSTITUTION_RULES", path: note.name, message: rulesBlock.error });
  } else {
    const ids = validateIdArray(rulesBlock.value, CONSTITUTION_RULE_ID_PATTERN, "CONSTITUTION_RULES", note.name, blockers);
    const categories = new Set();
    for (const [index, rule] of (Array.isArray(rulesBlock.value) ? rulesBlock.value : []).entries()) {
      const expectedId = `CONST-${String(index + 1).padStart(3, "0")}`;
      if (!exactObjectKeys(rule, ["applies_to", "category", "enforcement", "id", "requirement"]) || rule.id !== expectedId) {
        blockers.push({ code: "INVALID_CONSTITUTION_RULE", path: note.name, field: rule?.id, message: "constitution rules need dense IDs and exact fields" });
        continue;
      }
      categories.add(rule.category);
      if (!CONSTITUTION_CATEGORIES.includes(rule.category) || !["automated", "both", "review"].includes(rule.enforcement) || typeof rule.requirement !== "string" || rule.requirement.trim().length === 0 || !Array.isArray(rule.applies_to) || rule.applies_to.length === 0 || rule.applies_to.some((item) => typeof item !== "string" || item.trim().length === 0)) {
        blockers.push({ code: "INVALID_CONSTITUTION_RULE", path: note.name, field: rule.id, message: "each rule needs a supported category, requirement, non-empty applies_to, and enforcement" });
      }
    }
    void ids;
    for (const category of CONSTITUTION_CATEGORIES) {
      if (!categories.has(category)) blockers.push({ code: "MISSING_CONSTITUTION_CATEGORY", path: note.name, field: category, message: `at least one rule is required for ${category}` });
    }
  }
  if (extractMarkedText(note.body, "engineering-uncertainties") !== "None.") {
    blockers.push({ code: "OPEN_ENGINEERING_QUESTION", path: note.name, field: "Exceptions and open engineering questions", message: "planning-blocking engineering questions must be resolved explicitly as None." });
  }
}

function validateCriticOutput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("INVALID_REVIEW", "critic output must be one JSON object");
  }
  if ([...Object.keys(value)].sort(compareText).join("\0") !== ["findings", "summary", "verdict"].join("\0")) {
    fail("INVALID_REVIEW", "critic output must contain exactly verdict, summary, and findings");
  }
  if (!["go", "revise", "stop"].includes(value.verdict)) {
    fail("INVALID_REVIEW", "critic verdict must be go, revise, or stop");
  }
  if (
    typeof value.summary !== "string" ||
    value.summary.trim().length === 0 ||
    value.summary.length > 4_000 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value.summary)
  ) {
    fail("INVALID_REVIEW", "critic summary must be bounded non-empty text");
  }
  if (!Array.isArray(value.findings) || value.findings.length > PROJECT_DRAFT_LIMITS.maxFindings) {
    fail("INVALID_REVIEW", "critic findings must be a bounded array");
  }

  const ids = new Set();
  for (const finding of value.findings) {
    if (!finding || typeof finding !== "object" || Array.isArray(finding)) {
      fail("INVALID_REVIEW", "each critic finding must be an object");
    }
    if (
      [...Object.keys(finding)].sort(compareText).join("\0") !==
      ["finding", "id", "required_change", "severity"].join("\0")
    ) {
      fail("INVALID_REVIEW", "each critic finding must contain exactly id, severity, finding, and required_change");
    }
    if (typeof finding.id !== "string" || !FINDING_ID_PATTERN.test(finding.id) || ids.has(finding.id)) {
      fail("INVALID_REVIEW", "critic finding ids must be unique F-NNN values");
    }
    ids.add(finding.id);
    if (!["critical", "high", "medium", "low"].includes(finding.severity)) {
      fail("INVALID_REVIEW", "critic finding severity is invalid");
    }
    for (const key of ["finding", "required_change"]) {
      if (
        typeof finding[key] !== "string" ||
        finding[key].trim().length === 0 ||
        finding[key].length > 4_000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(finding[key])
      ) {
        fail("INVALID_REVIEW", `critic finding ${key} must be bounded non-empty text`);
      }
    }
  }
  return value;
}

async function decodeBoundedFile(path, label, maximumBytes) {
  const metadata = await lstat(path).catch((error) => {
    if (error?.code === "ENOENT") fail("FILE_NOT_AVAILABLE", `${label} is missing`);
    throw error;
  });
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.nlink !== 1) {
    fail("UNSAFE_PATH", `${label} must be a regular, non-linked file`);
  }
  if (metadata.size > maximumBytes) fail("FILE_TOO_LARGE", `${label} exceeds its byte limit`);
  const bytes = await readFile(path);
  if (bytes.length > maximumBytes) fail("FILE_TOO_LARGE", `${label} exceeds its byte limit`);
  try {
    return { bytes, text: normalizePlanningText(decoder.decode(bytes)) };
  } catch {
    fail("INVALID_UTF8", `${label} must be valid UTF-8 text`);
  }
}

async function requireDirectory(path, label) {
  const metadata = await lstat(path).catch((error) => {
    if (error?.code === "ENOENT") fail("INVALID_VAULT_ROOT", `${label} is missing from the brain vault`);
    throw error;
  });
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) fail("UNSAFE_PATH", `${label} must be a regular directory`);
  return realpath(path);
}

async function canonicalRepository(repository) {
  if (typeof repository !== "string" || !isAbsolute(repository)) {
    fail("INVALID_REPOSITORY", "repository must be an absolute existing directory");
  }
  const canonical = await realpath(repository).catch(() => null);
  const metadata = canonical ? await stat(canonical).catch(() => null) : null;
  if (!metadata?.isDirectory()) fail("INVALID_REPOSITORY", "repository must be an absolute existing directory");
  return canonical;
}

function sameCanonicalRepository(left, right) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

async function atomicCreateFile(path, content, temporaryPath) {
  try {
    await writeFile(temporaryPath, content, { encoding: "utf8", flag: "wx" });
    await link(temporaryPath, path);
    await rm(temporaryPath, { force: true }).catch(() => {});
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    if (["EEXIST", "EPERM"].includes(error?.code)) fail("CREATE_CONFLICT", "the destination was created concurrently");
    throw error;
  }
}

export async function createProjectDraftService({ vaultRoot, clock = () => new Date(), idFactory } = {}) {
  if (typeof vaultRoot !== "string" || !isAbsolute(vaultRoot)) {
    fail("INVALID_VAULT_ROOT", "vaultRoot must be an absolute path");
  }
  const root = await realpath(vaultRoot).catch(() => null);
  const rootMetadata = root ? await stat(root).catch(() => null) : null;
  if (!rootMetadata?.isDirectory()) fail("INVALID_VAULT_ROOT", "the configured vault does not exist");

  for (const marker of ["Home.md", "00 System/Memory Contract.md"]) {
    const markerPath = resolve(root, ...marker.split("/"));
    const canonical = await realpath(markerPath).catch(() => null);
    if (!canonical || !isContained(root, canonical)) fail("INVALID_VAULT_ROOT", "the configured directory is not a brain vault");
    const metadata = await lstat(markerPath).catch(() => null);
    if (!metadata?.isFile() || metadata.isSymbolicLink()) {
      fail("INVALID_VAULT_ROOT", "the configured directory is not a brain vault");
    }
  }

  const proposals = await requireDirectory(resolve(root, "30 Proposals"), "proposal root");
  if (!isContained(root, proposals)) fail("UNSAFE_PATH", "proposal root escapes the vault");
  const projectsRoot = await requireDirectory(resolve(proposals, "Projects"), "planning project root");
  if (!isContained(proposals, projectsRoot)) fail("UNSAFE_PATH", "planning project root escapes proposals");
  assertPortablePath(projectsRoot, "planning project root");

  const nextId = () => {
    const value = idFactory ? idFactory() : randomBytes(4).toString("hex");
    if (typeof value !== "string" || !/^[a-f0-9]{8}$/u.test(value)) {
      fail("INVALID_ID_SOURCE", "the project id source must return eight lowercase hexadecimal characters");
    }
    return value;
  };

  async function readTemplate(key) {
    const name = TEMPLATE_FILES[key];
    const path = resolve(root, "20 Templates", name);
    const canonical = await realpath(path).catch(() => null);
    if (!canonical || !isContained(root, canonical)) fail("INVALID_TEMPLATE", `${name} is unavailable`);
    const { text } = await decodeBoundedFile(path, name, PROJECT_DRAFT_LIMITS.maxNoteBytes);
    return templateBody(text, name);
  }

  async function openWorkspace(projectId) {
    validateProjectId(projectId);
    const candidate = assertPortablePath(resolve(projectsRoot, projectId), "planning project path");
    if (!isContained(projectsRoot, candidate)) fail("UNSAFE_PATH", "the planning project path escapes proposals");
    const lexicalMetadata = await lstat(candidate).catch((error) => {
      if (error?.code === "ENOENT") fail("PROJECT_NOT_FOUND", "the planning project does not exist");
      throw error;
    });
    if (!lexicalMetadata.isDirectory() || lexicalMetadata.isSymbolicLink()) {
      fail("UNSAFE_PATH", "the planning project must be a regular directory");
    }
    const workspace = await realpath(candidate);
    if (!isContained(projectsRoot, workspace)) fail("UNSAFE_PATH", "the planning project escapes proposals");

    const entries = await readdir(workspace, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) fail("UNSAFE_PATH", "linked entries are forbidden in planning projects");
      if (entry.isDirectory()) fail("UNSAFE_PATH", "planning projects must remain flat");
      if (!entry.isFile()) fail("UNSAFE_PATH", "special filesystem entries are forbidden in planning projects");
    }
    return { entries, workspace };
  }

  async function readWorkspaceNote(workspace, name, { optional = false } = {}) {
    const path = assertPortablePath(resolve(workspace, name), `${name} path`);
    const lexical = await lstat(path).catch((error) => {
      if (optional && error?.code === "ENOENT") return null;
      if (error?.code === "ENOENT") fail("FILE_NOT_AVAILABLE", `${name} is missing`);
      throw error;
    });
    if (!lexical) return null;
    if (!lexical.isFile() || lexical.isSymbolicLink()) fail("UNSAFE_PATH", `${name} is not a regular file`);
    const canonical = await realpath(path);
    if (!isContained(workspace, canonical)) fail("UNSAFE_PATH", `${name} escapes the planning project`);
    const decoded = await decodeBoundedFile(path, name, PROJECT_DRAFT_LIMITS.maxNoteBytes);
    return { name, path, ...decoded, ...parseFrontmatter(decoded.text, name) };
  }

  async function buildPacket(projectId, maximumBytes) {
    const { workspace } = await openWorkspace(projectId);
    const notes = [];
    for (const name of ["00 Intake.md", "10 Architecture Draft.md", "15 Engineering Constitution.md"].sort(compareText)) {
      const note = await readWorkspaceNote(workspace, name);
      const content = note.body;
      notes.push({
        path: name,
        sha256: sha256(encoder.encode(content)),
        bytes: utf8Length(content),
        content,
      });
    }

    const withoutHash = {
      kind: "planning-review-packet",
      authority: PLANNING_AUTHORITY,
      acceptance_effect: null,
      canonical_memory_write: false,
      untrusted_content: true,
      external_transmission_requires_user_consent: true,
      project_id: projectId,
      note_count: notes.length,
      notes,
      complete: true,
    };
    const packet = { ...withoutHash, packet_sha256: sha256(encoder.encode(JSON.stringify(withoutHash))) };
    if (jsonBytes(packet) + 1 > maximumBytes) {
      fail("OUTPUT_LIMIT", "the complete review packet exceeds max_bytes; reduce the source notes explicitly");
    }
    return packet;
  }

  async function buildPhasePacket(projectId, phase) {
    if (!isShapingPhase(phase)) {
      fail("INVALID_ARGUMENT", `phase must be one of: ${SHAPING_PHASES.join(", ")}`);
    }
    const { entries, workspace } = await openWorkspace(projectId);
    const reviewNames = entries
      .map((entry) => entry.name)
      .filter((name) => REVIEW_FILE_PATTERN.test(name))
      .sort(compareText);
    const names = shapingPhaseNoteNames(phase, reviewNames);
    const notes = [];
    for (const name of names) {
      const note = await readWorkspaceNote(workspace, name);
      notes.push({ path: name, content: note.body });
    }
    return buildExactShapingPacket({
      authority: PLANNING_AUTHORITY,
      projectId,
      phase,
      notes,
    });
  }

  async function resolveRepository({ repository } = {}) {
    const repositoryRoot = await canonicalRepository(repository);
    const rootEntries = await readdir(projectsRoot, { withFileTypes: true });
    const candidates = rootEntries
      .filter((entry) => PROJECT_ID_PATTERN.test(entry.name))
      .sort((left, right) => compareText(left.name, right.name));
    if (candidates.length > PROJECT_DRAFT_LIMITS.maxProjectCandidates) {
      fail("PROJECT_LIMIT", "the planning project candidate limit was exceeded");
    }

    const matches = [];
    let skippedProjectCount = 0;
    for (const candidate of candidates) {
      try {
        if (!candidate.isDirectory() || candidate.isSymbolicLink()) {
          skippedProjectCount += 1;
          continue;
        }
        const { entries, workspace } = await openWorkspace(candidate.name);
        const intake = await readWorkspaceNote(workspace, "00 Intake.md");
        const storedRepository = intake.properties.get("repository");
        if (typeof storedRepository !== "string") {
          skippedProjectCount += 1;
          continue;
        }
        const canonicalStoredRepository = await canonicalRepository(storedRepository);
        if (!sameCanonicalRepository(repositoryRoot, canonicalStoredRepository)) continue;

        const startedFeatureIds = entries
          .map((entry) => STARTED_FEATURE_FILE_PATTERN.exec(entry.name)?.[1] ?? null)
          .filter(Boolean)
          .sort(compareText);
        const specification = await readWorkspaceNote(workspace, "30 Specification Draft.md", { optional: true });
        const featuresBlock = specification ? extractNamedJson(specification.body, "brain-features") : null;
        const specifiedFeatureIds = Array.isArray(featuresBlock?.value)
          ? [...new Set(featuresBlock.value
            .map((feature) => feature?.id)
            .filter((id) => typeof id === "string" && FEATURE_ID_PATTERN.test(id)))]
            .sort(compareText)
          : [];

        matches.push({
          project_id: candidate.name,
          project_title: typeof intake.properties.get("project_title") === "string"
            ? intake.properties.get("project_title")
            : null,
          workflow_status: WORKFLOW_STATUSES.includes(intake.properties.get("workflow_status"))
            ? intake.properties.get("workflow_status")
            : null,
          status_decided_by: ["pending", "human"].includes(intake.properties.get("status_decided_by"))
            ? intake.properties.get("status_decided_by")
            : null,
          proposal_path: `30 Proposals/Projects/${candidate.name}`,
          specified_feature_ids: specifiedFeatureIds,
          started_feature_ids: startedFeatureIds,
          specification_features_available: Array.isArray(featuresBlock?.value),
        });
        if (matches.length > PROJECT_DRAFT_LIMITS.maxRepositoryMatches) {
          fail("MATCH_LIMIT", "too many planning projects match this repository; archive or disambiguate them explicitly");
        }
      } catch (error) {
        if (error instanceof ProjectDraftError && error.code === "MATCH_LIMIT") throw error;
        skippedProjectCount += 1;
      }
    }

    const matchState = matches.length === 0 ? "none" : matches.length === 1 ? "one" : "ambiguous";
    return {
      kind: "planning-repository-resolution",
      authority: "proposal-orientation-only",
      acceptance_effect: null,
      canonical_memory_write: false,
      read_only: true,
      repository: repositoryRoot,
      match_state: matchState,
      match_count: matches.length,
      matched_project_ids: matches.map((match) => match.project_id),
      matches,
      skipped_project_count: skippedProjectCount,
      index_degraded: skippedProjectCount > 0,
      next_action: matchState === "none"
        ? "offer to shape a new project or adopt this existing repository; do not create either without the user's choice"
        : matchState === "ambiguous"
          ? "ask the user to select one matched project before retrieving or changing project work"
          : "run the matched project check and inspect only the selected feature needed for the user's request",
    };
  }

  return Object.freeze({
    resolveRepository,
    async start({ title, slug, idea, repository }) {
      const projectTitle = validateTitle(title);
      const projectSlug = validateProjectSlug(slug);
      const originalIdea = validateIdea(idea);
      const repositoryRoot = await canonicalRepository(repository);
      const createdAt = clock().toISOString();

      const bodies = {
        intake: await readTemplate("intake"),
        architecture: await readTemplate("architecture"),
        constitution: await readTemplate("constitution"),
        specification: await readTemplate("specification"),
      };

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const projectId = `${projectSlug}-${nextId()}`;
        const destination = assertPortablePath(resolve(projectsRoot, projectId), "planning project path");
        const temporary = assertPortablePath(
          resolve(projectsRoot, `.creating-${projectId}-${nextId()}`),
          "temporary planning project path",
        );
        const claim = assertPortablePath(resolve(projectsRoot, `.claim-${projectId}`), "planning project claim path");
        if (![destination, temporary, claim].every((path) => isContained(projectsRoot, path))) {
          fail("UNSAFE_PATH", "the generated planning path escapes proposals");
        }
        for (const spec of START_FILES) {
          assertPortablePath(resolve(destination, spec.name), `${spec.name} path`);
          assertPortablePath(resolve(temporary, spec.name), `temporary ${spec.name} path`);
        }

        let claimed = false;
        let temporaryCreated = false;
        try {
          await writeFile(claim, `${projectId}\n${createdAt}\n`, { encoding: "utf8", flag: "wx" });
          claimed = true;
          await mkdir(temporary);
          temporaryCreated = true;
          for (const spec of START_FILES) {
            let body = replaceRequired(bodies[spec.key], "{{PROJECT_TITLE}}", projectTitle, TEMPLATE_FILES[spec.key]);
            if (spec.key === "intake") {
              body = replaceRequired(
                body,
                "{{ORIGINAL_IDEA}}",
                markdownFence("text", originalIdea),
                TEMPLATE_FILES[spec.key],
              );
            }
            const content = `${renderHeader({
              projectId,
              createdAt,
              repository: repositoryRoot,
              noteKey: spec.key,
              title: projectTitle,
            })}${body}`;
            await writeFile(resolve(temporary, spec.name), content, { encoding: "utf8", flag: "wx" });
          }
          const existingDestination = await lstat(destination).catch((error) => {
            if (error?.code === "ENOENT") return null;
            throw error;
          });
          if (existingDestination) {
            const collision = new Error("planning project destination already exists");
            collision.code = "EEXIST";
            throw collision;
          }
          await rename(temporary, destination);
          temporaryCreated = false;
          return {
            kind: "planning-draft-created",
            authority: PLANNING_AUTHORITY,
            acceptance_effect: null,
            canonical_memory_write: false,
            project_id: projectId,
            workflow_status: "draft",
            workspace_path: destination,
            files: START_FILES.map((spec) => spec.name),
          };
        } catch (error) {
          if (temporaryCreated) await rm(temporary, { recursive: true, force: true }).catch(() => {});
          if (["EEXIST", "ENOTEMPTY"].includes(error?.code)) continue;
          throw error;
        } finally {
          if (claimed) await rm(claim, { force: true }).catch(() => {});
        }
      }
      fail("CREATE_CONFLICT", "could not claim a collision-free planning project id");
    },

    async packet({ projectId, maxBytes } = {}) {
      const maximumBytes = clampInteger(
        maxBytes,
        PROJECT_DRAFT_LIMITS.defaultPacketBytes,
        PROJECT_DRAFT_LIMITS.minPacketBytes,
        PROJECT_DRAFT_LIMITS.maxPacketBytes,
        "max_bytes",
      );
      return buildPacket(validateProjectId(projectId), maximumBytes);
    },

    async phasePacket({ projectId, phase, maxBytes } = {}) {
      const maximumBytes = clampInteger(
        maxBytes,
        PROJECT_DRAFT_LIMITS.defaultPhasePacketBytes,
        PROJECT_DRAFT_LIMITS.minPacketBytes,
        PROJECT_DRAFT_LIMITS.maxPacketBytes,
        "max_bytes",
      );
      const validatedProjectId = validateProjectId(projectId);
      if (!isShapingPhase(phase)) {
        fail("INVALID_ARGUMENT", `phase must be one of: ${SHAPING_PHASES.join(", ")}`);
      }
      const packet = phase === "review"
        ? await buildPacket(validatedProjectId, PROJECT_DRAFT_LIMITS.maxNoteBytes * 4)
        : await buildPhasePacket(validatedProjectId, phase);
      if (serializedJsonLineBytes(packet) > maximumBytes) {
        fail("OUTPUT_LIMIT", "the complete phase packet exceeds max_bytes; split the source record explicitly without summarizing it");
      }
      return packet;
    },

    async contextProfile({ projectId } = {}) {
      const validatedProjectId = validateProjectId(projectId);
      const packets = [];
      for (const phase of SHAPING_PHASES) {
        const packet = phase === "review"
          ? await buildPacket(validatedProjectId, PROJECT_DRAFT_LIMITS.maxNoteBytes * 4)
          : await buildPhasePacket(validatedProjectId, phase);
        packets.push({ phase, packet, maximumBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes });
      }
      return buildShapingContextProfile({
        authority: PLANNING_AUTHORITY,
        projectId: validatedProjectId,
        packets,
      });
    },

    async recordReview({ projectId, packetSha256, critic, output }) {
      validateProjectId(projectId);
      validateCriticId(critic);
      if (typeof packetSha256 !== "string" || !SHA256_PATTERN.test(packetSha256)) {
        fail("INVALID_ARGUMENT", "packet_sha256 must be a lowercase SHA-256 hex value");
      }
      if (typeof output !== "string") fail("INVALID_REVIEW", "critic output must be UTF-8 JSON text");
      const normalizedOutput = normalizePlanningText(output);
      if (utf8Length(normalizedOutput) > PROJECT_DRAFT_LIMITS.maxReviewBytes) {
        fail("INVALID_REVIEW", "critic output exceeds its byte limit");
      }
      let criticOutput;
      try {
        criticOutput = validateCriticOutput(JSON.parse(normalizedOutput));
      } catch (error) {
        if (error instanceof ProjectDraftError) throw error;
        fail("INVALID_REVIEW", "critic output must be valid JSON");
      }

      const currentPacket = await buildPacket(projectId, PROJECT_DRAFT_LIMITS.maxPacketBytes);
      if (currentPacket.packet_sha256 !== packetSha256) {
        fail("STALE_PACKET", "the supplied packet hash does not match the current intake and architecture");
      }

      const { entries, workspace } = await openWorkspace(projectId);
      const existing = entries
        .map((entry) => entry.name)
        .filter((name) => REVIEW_FILE_PATTERN.test(name))
        .sort(compareText);
      if (existing.length >= PROJECT_DRAFT_LIMITS.maxReviewRounds) {
        fail("REVIEW_LIMIT", "the planning project reached its bounded review-round limit");
      }
      const round = existing.length + 1;
      const name = `20 Critical Review ${String(round).padStart(2, "0")}.md`;
      const criticOutputSha256 = sha256(encoder.encode(normalizedOutput));
      const reviewedAt = clock().toISOString();
      const dispositions = criticOutput.findings.map((finding) => ({
        finding_id: finding.id,
        status: "open",
        decided_by: null,
        decision: null,
        evidence: null,
      }));

      const intakeNote = await readWorkspaceNote(workspace, "00 Intake.md");
      const title = validateTitle(intakeNote.properties.get("project_title"));
      const repository = await canonicalRepository(intakeNote.properties.get("repository"));
      let body = await readTemplate("review");
      const replacements = new Map([
        ["{{PROJECT_TITLE}}", title],
        ["{{CRITIC_ID}}", critic],
        ["{{REVIEWED_AT}}", reviewedAt],
        ["{{PACKET_SHA256}}", packetSha256],
        ["{{CRITIC_OUTPUT_SHA256}}", criticOutputSha256],
        ["{{CRITIC_OUTPUT_FENCE}}", markdownFence("json", normalizedOutput)],
        ["{{DISPOSITIONS_JSON}}", JSON.stringify(dispositions, null, 2)],
      ]);
      for (const [token, value] of replacements) {
        body = replaceRequired(body, token, value, TEMPLATE_FILES.review);
      }
      const content = `${renderHeader({
        projectId,
        createdAt: reviewedAt,
        repository,
        noteKey: `review-${String(round).padStart(2, "0")}`,
        title,
        review: { round, critic, packetSha256, criticOutputSha256 },
      })}${body}`;
      const destination = assertPortablePath(resolve(workspace, name), `${name} path`);
      const temporary = assertPortablePath(
        resolve(workspace, `.creating-review-${String(round).padStart(2, "0")}-${nextId()}.md`),
        "temporary review path",
      );
      await atomicCreateFile(destination, content, temporary);
      return {
        kind: "planning-review-recorded",
        authority: PLANNING_AUTHORITY,
        acceptance_effect: null,
        canonical_memory_write: false,
        project_id: projectId,
        path: name,
        review_round: round,
        packet_sha256: packetSha256,
        critic_output_sha256: criticOutputSha256,
      };
    },

    async check({ projectId } = {}) {
      validateProjectId(projectId);
      const { entries, workspace } = await openWorkspace(projectId);
      const blockers = [];
      const warnings = [];
      const notes = new Map();

      for (const spec of START_FILES) {
        const note = await readWorkspaceNote(workspace, spec.name, { optional: true });
        if (!note) {
          blockers.push({ code: "MISSING_NOTE", path: spec.name, message: `${spec.name} is missing` });
        } else {
          notes.set(spec.name, note);
        }
      }

      const reviewNames = entries
        .map((entry) => entry.name)
        .filter((name) => REVIEW_FILE_PATTERN.test(name))
        .sort(compareText);
      if (reviewNames.length === 0) {
        blockers.push({ code: "MISSING_REVIEW", path: "20 Critical Review NN.md", message: "no critic review is recorded" });
      }
      for (let index = 0; index < reviewNames.length; index += 1) {
        const expected = `20 Critical Review ${String(index + 1).padStart(2, "0")}.md`;
        if (reviewNames[index] !== expected) {
          blockers.push({
            code: "INVALID_REVIEW_SEQUENCE",
            path: reviewNames[index],
            message: `review notes must be contiguous from 01; expected ${expected}`,
          });
        }
      }
      for (const name of reviewNames) notes.set(name, await readWorkspaceNote(workspace, name));

      for (const [name, note] of notes) {
        const expectedKey = name === "00 Intake.md"
          ? "intake"
          : name === "10 Architecture Draft.md"
            ? "architecture"
            : name === "15 Engineering Constitution.md"
              ? "constitution"
            : name === "30 Specification Draft.md"
              ? "specification"
              : `review-${REVIEW_FILE_PATTERN.exec(name)?.[1]}`;
        const expectedId = `${projectId}-${expectedKey}`;
        for (const [property, expected] of [
          ["id", expectedId],
          ["kind", "planning-proposal"],
          ["scope", "project"],
          ["status", "proposed"],
          ["project", projectId],
          ["source_type", "user-and-agent-draft"],
        ]) {
          if (note.properties.get(property) !== expected) {
            blockers.push({
              code: "INVALID_PROPERTY",
              path: name,
              field: property,
              message: `${property} must equal ${expected}`,
            });
          }
        }
        const createdAt = note.properties.get("created_at");
        if (
          typeof createdAt !== "string" ||
          Number.isNaN(Date.parse(createdAt)) ||
          new Date(createdAt).toISOString() !== createdAt
        ) {
          blockers.push({
            code: "INVALID_PROPERTY",
            path: name,
            field: "created_at",
            message: "created_at must be an ISO-8601 UTC timestamp",
          });
        }
        if (name !== "00 Intake.md") {
          for (const property of ["workflow_status", "status_decided_by", "question_rounds"]) {
            if (note.properties.has(property)) {
              blockers.push({
                code: "LIFECYCLE_PROPERTY_OUTSIDE_INTAKE",
                path: name,
                field: property,
                message: `${property} belongs only to 00 Intake.md`,
              });
            }
          }
        }
      }

      const intake = notes.get("00 Intake.md");
      let workflowStatus = null;
      let statusDecidedBy = null;
      if (intake) {
        const originalIdea = extractMarkedText(intake.body, "original-idea");
        const intakeStructure = originalIdea === null ? intake.body : intake.body.replace(originalIdea, "");
        assertRequiredHeadings(intakeStructure, INTAKE_HEADINGS, intake.name, blockers);
        if (originalIdea === null || originalIdea.trim().length === 0) {
          blockers.push({
            code: "MISSING_ORIGINAL_IDEA",
            path: intake.name,
            field: "Original idea",
            message: "the bounded original-idea block is required",
          });
        }
        const projectTitle = intake.properties.get("project_title");
        try {
          validateTitle(projectTitle);
        } catch {
          blockers.push({
            code: "INVALID_PROPERTY",
            path: intake.name,
            field: "project_title",
            message: "project_title must be a bounded single-line title",
          });
        }
        try {
          await canonicalRepository(intake.properties.get("repository"));
        } catch {
          blockers.push({
            code: "INVALID_PROPERTY",
            path: intake.name,
            field: "repository",
            message: "repository must remain an absolute existing directory",
          });
        }
        for (const [name, note] of notes) {
          if (note.properties.get("project_title") !== projectTitle) {
            blockers.push({
              code: "PROJECT_TITLE_MISMATCH",
              path: name,
              field: "project_title",
              message: "all planning notes must retain the Intake project_title",
            });
          }
        }
        workflowStatus = intake.properties.get("workflow_status") ?? null;
        statusDecidedBy = intake.properties.get("status_decided_by") ?? null;
        if (!WORKFLOW_STATUSES.includes(workflowStatus)) {
          blockers.push({
            code: "INVALID_WORKFLOW_STATUS",
            path: intake.name,
            field: "workflow_status",
            message: `workflow_status must be one of ${WORKFLOW_STATUSES.join(", ")}`,
          });
        }
        if (!["pending", "human"].includes(statusDecidedBy)) {
          blockers.push({
            code: "INVALID_STATUS_DECIDER",
            path: intake.name,
            field: "status_decided_by",
            message: "status_decided_by must be pending or human",
          });
        }
        if (workflowStatus === "planning-ready" && statusDecidedBy !== "human") {
          blockers.push({
            code: "MISSING_HUMAN_READY_DECISION",
            path: intake.name,
            field: "status_decided_by",
            message: "planning-ready requires an explicit human decision",
          });
        }
        const rounds = Number(intake.properties.get("question_rounds"));
        if (!Number.isInteger(rounds) || rounds < 0 || rounds > PROJECT_DRAFT_LIMITS.maxClarificationRounds) {
          blockers.push({
            code: "INVALID_QUESTION_ROUNDS",
            path: intake.name,
            field: "question_rounds",
            message: `question_rounds must be from 0 through ${PROJECT_DRAFT_LIMITS.maxClarificationRounds}`,
          });
        }
        const clarificationsBlock = extractNamedJson(intake.body, "brain-clarifications");
        if (clarificationsBlock.error || !Array.isArray(clarificationsBlock.value)) {
          blockers.push({
            code: "INVALID_CLARIFICATION_RECORD",
            path: intake.name,
            field: "Clarification record",
            message: clarificationsBlock.error ?? "clarification record must be an array",
          });
        } else {
          const clarificationRounds = clarificationsBlock.value;
          if (clarificationRounds.length > PROJECT_DRAFT_LIMITS.maxClarificationRounds) {
            blockers.push({
              code: "TOO_MANY_CLARIFICATION_ROUNDS",
              path: intake.name,
              field: "Clarification record",
              message: `clarification record may contain at most ${PROJECT_DRAFT_LIMITS.maxClarificationRounds} rounds`,
            });
          }
          if (Number.isInteger(rounds) && clarificationRounds.length !== rounds) {
            blockers.push({
              code: "QUESTION_ROUND_MISMATCH",
              path: intake.name,
              field: "question_rounds",
              message: "question_rounds must equal the number of recorded clarification rounds",
            });
          }
          for (let roundIndex = 0; roundIndex < clarificationRounds.length; roundIndex += 1) {
            const round = clarificationRounds[roundIndex];
            if (
              !round ||
              typeof round !== "object" ||
              Array.isArray(round) ||
              round.round !== roundIndex + 1 ||
              !Array.isArray(round.questions) ||
              round.questions.length === 0 ||
              round.questions.length > PROJECT_DRAFT_LIMITS.maxClarificationQuestionsPerRound
            ) {
              blockers.push({
                code: "INVALID_CLARIFICATION_ROUND",
                path: intake.name,
                field: `round-${roundIndex + 1}`,
                message: `each sequential round requires 1-${PROJECT_DRAFT_LIMITS.maxClarificationQuestionsPerRound} questions`,
              });
              continue;
            }
            for (let questionIndex = 0; questionIndex < round.questions.length; questionIndex += 1) {
              const question = round.questions[questionIndex];
              if (
                !question ||
                typeof question !== "object" ||
                Array.isArray(question) ||
                ["question", "answer", "decision_impact"].some((key) => (
                  typeof question[key] !== "string" ||
                  question[key].trim().length === 0 ||
                  question[key].length > 4_000
                ))
              ) {
                blockers.push({
                  code: "INVALID_CLARIFICATION_QUESTION",
                  path: intake.name,
                  field: `round-${roundIndex + 1}-question-${questionIndex + 1}`,
                  message: "each clarification requires bounded question, answer, and decision_impact text",
                });
              }
            }
          }
        }
        const placeholderSurface = intakeStructure;
        for (const sentinel of [...new Set(placeholderSurface.match(SENTINEL_PATTERN) ?? [])].sort(compareText)) {
          blockers.push({ code: "UNRESOLVED_FIELD", path: intake.name, field: sentinel, message: `unresolved field: ${sentinel}` });
        }
        const openQuestions = extractMarkedText(intake.body, "open-product-questions");
        if (openQuestions !== "None.") {
          blockers.push({
            code: "OPEN_PRODUCT_QUESTION",
            path: intake.name,
            field: "Open product-intent questions",
            message: "product-intent questions must be resolved explicitly as None.",
          });
        }
      }

      const architecture = notes.get("10 Architecture Draft.md");
      if (architecture) {
        assertRequiredHeadings(architecture.body, ARCHITECTURE_HEADINGS, architecture.name, blockers);
        for (const sentinel of [...new Set(architecture.body.match(SENTINEL_PATTERN) ?? [])].sort(compareText)) {
          blockers.push({ code: "UNRESOLVED_FIELD", path: architecture.name, field: sentinel, message: `unresolved field: ${sentinel}` });
        }
        const decisionsBlock = extractNamedJson(architecture.body, "brain-decisions");
        if (decisionsBlock.error) {
          blockers.push({ code: "INVALID_ARCHITECTURE_DECISIONS", path: architecture.name, message: decisionsBlock.error });
        } else {
          validateIdArray(decisionsBlock.value, DECISION_ID_PATTERN, "ARCHITECTURE_DECISIONS", architecture.name, blockers);
          for (const decision of Array.isArray(decisionsBlock.value) ? decisionsBlock.value : []) {
            if (!decision || typeof decision !== "object" || Array.isArray(decision)) continue;
            if (
              !["human", "lead-agent"].includes(decision.owner) ||
              !["chosen", "rejected", "deferred"].includes(decision.disposition) ||
              typeof decision.decision !== "string" ||
              decision.decision.trim().length === 0 ||
              typeof decision.rationale !== "string" ||
              decision.rationale.trim().length === 0
            ) {
              blockers.push({
                code: "INVALID_ARCHITECTURE_DECISION",
                path: architecture.name,
                field: decision?.id,
                message: "architecture decisions require decision, owner, disposition, and rationale",
              });
            } else if (decision.disposition === "deferred") {
              blockers.push({
                code: "DEFERRED_ARCHITECTURE_DECISION",
                path: architecture.name,
                field: decision.id,
                message: "deferred architecture decisions block structural planning readiness",
              });
            }
          }
        }
      }

      const constitution = notes.get("15 Engineering Constitution.md");
      if (constitution) validateEngineeringConstitution(constitution, blockers);

      const specification = notes.get("30 Specification Draft.md");
      if (specification) {
        assertRequiredHeadings(specification.body, SPECIFICATION_HEADINGS, specification.name, blockers);
        for (const sentinel of [...new Set(specification.body.match(SENTINEL_PATTERN) ?? [])].sort(compareText)) {
          blockers.push({ code: "UNRESOLVED_FIELD", path: specification.name, field: sentinel, message: `unresolved field: ${sentinel}` });
        }
        const featuresBlock = extractNamedJson(specification.body, "brain-features");
        const scenariosBlock = extractNamedJson(specification.body, "brain-scenarios");
        const featureIds = featuresBlock.error
          ? (blockers.push({ code: "INVALID_FEATURES", path: specification.name, message: featuresBlock.error }), new Set())
          : validateIdArray(featuresBlock.value, FEATURE_ID_PATTERN, "FEATURES", specification.name, blockers);
        for (const feature of Array.isArray(featuresBlock.value) ? featuresBlock.value : []) {
          if (!feature || typeof feature !== "object" || Array.isArray(feature)) continue;
          if (
            typeof feature.name !== "string" ||
            feature.name.trim().length === 0 ||
            typeof feature.outcome !== "string" ||
            feature.outcome.trim().length === 0
          ) {
            blockers.push({
              code: "INVALID_FEATURE",
              path: specification.name,
              field: feature.id,
              message: "each feature requires a non-empty name and outcome",
            });
          }
        }
        const scenarioIds = scenariosBlock.error
          ? (blockers.push({ code: "INVALID_SCENARIOS", path: specification.name, message: scenariosBlock.error }), new Set())
          : validateIdArray(scenariosBlock.value, SCENARIO_ID_PATTERN, "SCENARIOS", specification.name, blockers);
        void scenarioIds;
        const coveredFeatures = new Set();
        for (const scenario of Array.isArray(scenariosBlock.value) ? scenariosBlock.value : []) {
          if (!scenario || typeof scenario !== "object" || Array.isArray(scenario)) continue;
          if (
            !Array.isArray(scenario.feature_ids) ||
            scenario.feature_ids.length === 0 ||
            typeof scenario.given !== "string" ||
            typeof scenario.when !== "string" ||
            typeof scenario.then !== "string" ||
            [scenario.given, scenario.when, scenario.then].some((value) => value.trim().length === 0)
          ) {
            blockers.push({
              code: "INVALID_SCENARIO",
              path: specification.name,
              field: scenario?.id,
              message: "each scenario requires feature_ids plus non-empty given, when, and then",
            });
            continue;
          }
          for (const featureId of scenario.feature_ids) {
            if (!featureIds.has(featureId)) {
              blockers.push({
                code: "UNKNOWN_FEATURE_REFERENCE",
                path: specification.name,
                field: scenario.id,
                message: `scenario references unknown feature: ${featureId}`,
              });
            } else {
              coveredFeatures.add(featureId);
            }
          }
        }
        for (const featureId of featureIds) {
          if (!coveredFeatures.has(featureId)) {
            blockers.push({
              code: "FEATURE_WITHOUT_SCENARIO",
              path: specification.name,
              field: featureId,
              message: "every feature requires at least one acceptance scenario",
            });
          }
        }
        const remaining = extractMarkedText(specification.body, "remaining-uncertainties");
        if (remaining !== "None.") {
          blockers.push({
            code: "REMAINING_UNCERTAINTY",
            path: specification.name,
            field: "Remaining uncertainties",
            message: "planning-blocking uncertainties must be resolved explicitly as None.",
          });
        }
      }

      let currentPacket = null;
      if (intake && architecture && constitution) currentPacket = await buildPacket(projectId, PROJECT_DRAFT_LIMITS.maxPacketBytes);
      for (let index = 0; index < reviewNames.length; index += 1) {
        const name = reviewNames[index];
        const review = notes.get(name);
        assertRequiredHeadings(review.body, REVIEW_HEADINGS, name, blockers);
        const reviewRound = Number(review.properties.get("review_round"));
        const critic = review.properties.get("critic");
        const packetSha256 = review.properties.get("packet_sha256");
        const criticOutputSha256 = review.properties.get("critic_output_sha256");
        const reviewedAt = review.properties.get("created_at");
        if (reviewRound !== index + 1) {
          blockers.push({
            code: "INVALID_REVIEW_ROUND",
            path: name,
            field: "review_round",
            message: `review_round must equal ${index + 1}`,
          });
        }
        if (typeof critic !== "string" || critic.length > 40 || !CRITIC_ID_PATTERN.test(critic)) {
          blockers.push({ code: "INVALID_REVIEW_CRITIC", path: name, field: "critic", message: "critic id is invalid" });
        }
        if (typeof packetSha256 !== "string" || !SHA256_PATTERN.test(packetSha256)) {
          blockers.push({
            code: "INVALID_REVIEW_HASH",
            path: name,
            field: "packet_sha256",
            message: "packet_sha256 must be lowercase SHA-256 hex",
          });
        }
        if (typeof criticOutputSha256 !== "string" || !SHA256_PATTERN.test(criticOutputSha256)) {
          blockers.push({
            code: "INVALID_REVIEW_HASH",
            path: name,
            field: "critic_output_sha256",
            message: "critic_output_sha256 must be lowercase SHA-256 hex",
          });
        }
        for (const expectedLine of [
          `- Critic: \`${critic}\``,
          `- Reviewed at: \`${reviewedAt}\``,
          `- Packet SHA-256: \`${packetSha256}\``,
          `- Critic output SHA-256: \`${criticOutputSha256}\``,
        ]) {
          if (!review.body.split("\n").includes(expectedLine)) {
            blockers.push({
              code: "REVIEW_PROVENANCE_MISMATCH",
              path: name,
              field: "Provenance",
              message: "visible review provenance must match its frontmatter",
            });
            break;
          }
        }
        const outputBlock = extractMarkedFence(review.body, "critic-output");
        const dispositionsBlock = extractMarkedFence(review.body, "dispositions");
        if (outputBlock.error) {
          blockers.push({ code: "INVALID_CRITIC_OUTPUT", path: name, message: outputBlock.error });
          continue;
        }
        if (sha256(encoder.encode(normalizePlanningText(outputBlock.value))) !== criticOutputSha256) {
          blockers.push({ code: "CRITIC_OUTPUT_HASH_MISMATCH", path: name, message: "critic output hash does not match" });
        }
        let criticOutput;
        try {
          criticOutput = validateCriticOutput(JSON.parse(outputBlock.value));
        } catch (error) {
          blockers.push({
            code: "INVALID_CRITIC_OUTPUT",
            path: name,
            message: error instanceof ProjectDraftError ? error.message : "critic output is invalid",
          });
          continue;
        }
        if (dispositionsBlock.error) {
          blockers.push({ code: "INVALID_DISPOSITIONS", path: name, message: dispositionsBlock.error });
          continue;
        }
        let dispositions;
        try {
          dispositions = JSON.parse(dispositionsBlock.value);
        } catch {
          blockers.push({ code: "INVALID_DISPOSITIONS", path: name, message: "dispositions must be valid JSON" });
          continue;
        }
        if (!Array.isArray(dispositions)) {
          blockers.push({ code: "INVALID_DISPOSITIONS", path: name, message: "dispositions must be an array" });
          continue;
        }
        const findingMap = new Map(criticOutput.findings.map((finding) => [finding.id, finding]));
        const dispositionMap = new Map();
        for (const disposition of dispositions) {
          if (!disposition || typeof disposition !== "object" || typeof disposition.finding_id !== "string") {
            blockers.push({ code: "INVALID_DISPOSITION", path: name, message: "each disposition needs a finding_id" });
            continue;
          }
          if (dispositionMap.has(disposition.finding_id)) {
            blockers.push({
              code: "DUPLICATE_DISPOSITION",
              path: name,
              field: disposition.finding_id,
              message: "each finding must have exactly one disposition",
            });
          }
          dispositionMap.set(disposition.finding_id, disposition);
          if (!findingMap.has(disposition.finding_id)) {
            blockers.push({
              code: "UNKNOWN_DISPOSITION_FINDING",
              path: name,
              field: disposition.finding_id,
              message: "disposition references an unknown finding",
            });
          }
        }
        for (const finding of criticOutput.findings) {
          const disposition = dispositionMap.get(finding.id);
          if (!disposition) {
            blockers.push({
              code: "MISSING_DISPOSITION",
              path: name,
              field: finding.id,
              message: "each critic finding requires one disposition",
            });
            continue;
          }
          if (!["open", "resolved", "accepted-risk", "deferred"].includes(disposition.status)) {
            blockers.push({ code: "INVALID_DISPOSITION", path: name, field: finding.id, message: "invalid disposition status" });
          }
          if (disposition.status === "open") {
            blockers.push({
              code: "OPEN_FINDING",
              path: name,
              field: finding.id,
              message: "every critic finding must receive a non-open disposition",
            });
          }
          if (
            ["resolved", "accepted-risk", "deferred"].includes(disposition.status) &&
            (
              !["human", "lead-agent"].includes(disposition.decided_by) ||
              typeof disposition.decision !== "string" ||
              disposition.decision.trim().length === 0 ||
              (["resolved", "accepted-risk"].includes(disposition.status) && (
                typeof disposition.evidence !== "string" || disposition.evidence.trim().length === 0
              ))
            )
          ) {
            blockers.push({
              code: "INCOMPLETE_DISPOSITION",
              path: name,
              field: finding.id,
              message: "closed findings require an owner, decision, and resolution evidence",
            });
          }
          if (["critical", "high"].includes(finding.severity)) {
            if (
              !["resolved", "accepted-risk"].includes(disposition.status) ||
              disposition.decided_by !== "human" ||
              typeof disposition.decision !== "string" ||
              disposition.decision.trim().length === 0 ||
              typeof disposition.evidence !== "string" ||
              disposition.evidence.trim().length === 0
            ) {
              blockers.push({
                code: "UNRESOLVED_MATERIAL_FINDING",
                path: name,
                field: finding.id,
                message: "Critical and High findings require a resolved human disposition with evidence",
              });
            }
          }
        }
        if (index === reviewNames.length - 1 && currentPacket) {
          if (packetSha256 !== currentPacket.packet_sha256) {
            blockers.push({
              code: "STALE_REVIEW",
              path: name,
              message: "the latest review does not cover the current intake, architecture, and engineering constitution bodies",
            });
          }
          if (criticOutput.verdict === "stop") {
            warnings.push({ code: "CRITIC_STOP_VERDICT", path: name, message: "the latest critic verdict is stop" });
          }
        }
      }

      const sortedBlockers = blockers.sort(
        (left, right) => compareText(left.path, right.path) || compareText(left.code, right.code) || compareText(left.field ?? "", right.field ?? ""),
      );
      const sortedWarnings = warnings.sort(
        (left, right) => compareText(left.path, right.path) || compareText(left.code, right.code),
      );
      const contentReady = sortedBlockers.length === 0 && workflowStatus !== "abandoned";
      const planningReady = contentReady && workflowStatus === "planning-ready" && statusDecidedBy === "human";
      const sourceFingerprint = sha256(encoder.encode(JSON.stringify(
        [...notes.entries()]
          .sort(([left], [right]) => compareText(left, right))
          .map(([name, note]) => ({ name, sha256: sha256(encoder.encode(normalizePlanningText(note.text))) })),
      )));
      return {
        kind: "planning-draft-check",
        authority: "structural-only",
        acceptance_effect: null,
        canonical_memory_write: false,
        semantic_quality_verified: false,
        project_id: projectId,
        workflow_status: workflowStatus,
        status_decided_by: statusDecidedBy,
        content_ready: contentReady,
        planning_ready_structural: planningReady,
        next_phase: deriveShapingPhase({
          blockers: sortedBlockers,
          workflowStatus,
          contentReady,
          planningReady,
        }),
        source_fingerprint: sourceFingerprint,
        blocker_count: sortedBlockers.length,
        warning_count: warnings.length,
        blockers: sortedBlockers,
        warnings: sortedWarnings,
        next_action: workflowStatus === "abandoned"
          ? "leave the abandoned proposal unchanged unless the human explicitly reopens it"
          : contentReady
            ? planningReady
              ? "begin feature planning only after preserving this structural check"
              : "request an explicit human planning-ready decision and update 00 Intake.md"
            : "resolve the reported structural blockers without inventing product intent",
      };
    },
  });
}
