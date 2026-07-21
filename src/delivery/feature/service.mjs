import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { createProjectDraftService } from "../../planning/project-draft.mjs";
import {
  TASK_FIELDS,
  buildTaskManifest,
  canonicalTaskPayload,
  composePlanView,
  emptyImplementationPlan,
  implementationFromLegacyPlan,
  recordSha256,
  taskFromLegacyPlan,
  taskNoteName,
  taskPayloadSha256,
} from "./task-records.mjs";

export const FEATURE_WORK_AUTHORITY = "delivery-proposal-only";
export const FEATURE_WORK_LIMITS = Object.freeze({
  maxInputBytes: 128_000,
  maxNoteBytes: 512_000,
  minPacketBytes: 4_000,
  defaultPacketBytes: 96_000,
  maxPacketBytes: 192_000,
  maxPortablePathChars: 240,
  maxTextChars: 4_000,
  maxTranscriptChars: 12_000,
  maxArrayItems: 100,
  maxTasks: 20,
  maxChecks: 60,
  maxEvents: 240,
  maxReviews: 3,
  maxPlanRevisions: 50,
  maxWorkspaceEntries: 2_100,
  maxSliceEvents: 40,
  nonceTtlMs: 1_800_000,
});

export const FEATURE_STATUSES = Object.freeze([
  "proposed",
  "planned",
  "in-delivery",
  "in-review",
  "blocked",
  "escalated",
  "handoff-declared",
  "abandoned",
]);

export const SCOPE_FLAG_NAMES = Object.freeze([
  "architecture",
  "data_model",
  "dependency",
  "irreversible",
  "migration",
  "multi_component",
  "permission",
  "privacy",
  "public_interface",
  "security",
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const PROJECT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{8}$/u;
const FEATURE_ID_PATTERN = /^FEAT-[0-9]{3}$/u;
const SCENARIO_ID_PATTERN = /^AC-[0-9]{3}$/u;
const TASK_ID_PATTERN = /^TASK-[0-9]{3}$/u;
const CHECK_ID_PATTERN = /^CHECK-[0-9]{3}$/u;
const CONSTITUTION_RULE_ID_PATTERN = /^CONST-[0-9]{3}$/u;
const FINDING_ID_PATTERN = /^F-[0-9]{3}$/u;
const DECISION_ID_PATTERN = /^PDEC-[0-9]{3}$/u;
const EVENT_ID_PATTERN = /^(?:REV|CRV|ATT|VAL|REP|VOID|MIG)-[0-9]{3}$/u;
const NONCE_ID_PATTERN = /^NON-[a-f0-9]{24}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const RESERVED_WINDOWS_NAMES = /^(?:aux|clock\$|con|nul|prn|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
const TEMPLATE_FILES = Object.freeze({
  contract: "Feature Contract.md",
  task: "Feature Task.md",
  plan: "Feature Implementation Plan.md",
  execution: "Feature Execution.md",
  verification: "Feature Verification.md",
  maintenance: "Feature Maintenance.md",
  legacyDelivery: "Feature Delivery.md",
  ledger: "Project Decision Ledger.md",
});

export class FeatureWorkError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "FeatureWorkError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new FeatureWorkError(code, message);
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
  if (path.length > FEATURE_WORK_LIMITS.maxPortablePathChars) {
    fail("PATH_TOO_LONG", `${label} exceeds the portable path limit`);
  }
  return path;
}

function utf8Length(value) {
  return encoder.encode(value).length;
}

export function normalizeFeatureText(value) {
  const withoutBom = value.startsWith("\uFEFF") ? value.slice(1) : value;
  return withoutBom.replaceAll("\r\n", "\n").replaceAll("\r", "\n").normalize("NFC");
}

function normalizedValue(value) {
  if (typeof value === "string") return normalizeFeatureText(value);
  if (Array.isArray(value)) return value.map(normalizedValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort(compareText).map((key) => [normalizeFeatureText(key), normalizedValue(value[key])]),
    );
  }
  return value;
}

export function canonicalFeatureJson(value) {
  return JSON.stringify(normalizedValue(value));
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function jsonBytes(value) {
  return utf8Length(JSON.stringify(value));
}

function yamlQuote(value) {
  return JSON.stringify(String(value));
}

function validateProjectId(value) {
  if (typeof value !== "string" || !PROJECT_ID_PATTERN.test(value)) {
    fail("INVALID_PROJECT_ID", "project must be a generated planning project id");
  }
  return value;
}

function validateFeatureId(value) {
  if (typeof value !== "string" || !FEATURE_ID_PATTERN.test(value)) {
    fail("INVALID_FEATURE_ID", "feature must be a FEAT-NNN id");
  }
  return value;
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("INVALID_INPUT", `${label} must be one JSON object`);
  }
  const actual = Object.keys(value).sort(compareText);
  const wanted = [...expected].sort(compareText);
  if (actual.join("\0") !== wanted.join("\0")) {
    fail("INVALID_INPUT", `${label} must contain exactly: ${wanted.join(", ")}`);
  }
  return value;
}

function boundedText(value, label, { allowEmpty = false, maximum = FEATURE_WORK_LIMITS.maxTextChars, trim = true } = {}) {
  if (
    typeof value !== "string" ||
    (!allowEmpty && value.trim().length === 0) ||
    value.length > maximum ||
    CONTROL_PATTERN.test(value)
  ) {
    fail("INVALID_INPUT", `${label} must be bounded ${allowEmpty ? "text" : "non-empty text"}`);
  }
  const normalized = normalizeFeatureText(value);
  return trim ? normalized.trim() : normalized;
}

function textArray(value, label, { allowEmpty = true, maximumItems = FEATURE_WORK_LIMITS.maxArrayItems } = {}) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.length > maximumItems) {
    fail("INVALID_INPUT", `${label} must be a bounded${allowEmpty ? "" : " non-empty"} array`);
  }
  return value.map((item, index) => boundedText(item, `${label}[${index}]`));
}

function idArray(value, label, pattern, { allowEmpty = true } = {}) {
  const items = textArray(value, label, { allowEmpty });
  const seen = new Set();
  for (const item of items) {
    if (!pattern.test(item) || seen.has(item)) fail("INVALID_INPUT", `${label} contains an invalid or duplicate id`);
    seen.add(item);
  }
  return items;
}

function validateActor(actor, actorType) {
  const name = boundedText(actor, "actor", { maximum: 80 });
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u.test(name)) {
    fail("INVALID_INPUT", "actor must be a lowercase portable identifier");
  }
  if (!["human", "session-agent"].includes(actorType)) {
    fail("INVALID_INPUT", "actor_type must be human or session-agent");
  }
  return { actor: name, actor_type: actorType };
}

function validateRelativeCodePath(value, label) {
  const path = boundedText(value, label, { maximum: 240 });
  if (
    isAbsolute(path) ||
    path.includes("\\") ||
    /[:*?"<>|]/u.test(path) ||
    path.startsWith("/") ||
    path.endsWith("/") ||
    path.split("/").some((part) => part === "" || part === "." || part === ".." || part.endsWith(".") || part.endsWith(" ") || RESERVED_WINDOWS_NAMES.test(part)) ||
    path.split("/").includes(".git")
  ) {
    fail("INVALID_INPUT", `${label} must be a portable repository-relative path`);
  }
  return path;
}

function validateCodeAnchors(value, label = "code_anchors") {
  if (!Array.isArray(value) || value.length > FEATURE_WORK_LIMITS.maxArrayItems) {
    fail("INVALID_INPUT", `${label} must be a bounded array`);
  }
  const seen = new Set();
  return value.map((anchor, index) => {
    exactKeys(anchor, ["graph_node", "path", "symbol"], `${label}[${index}]`);
    const path = validateRelativeCodePath(anchor.path, `${label}[${index}].path`);
    const symbol = anchor.symbol === null ? null : boundedText(anchor.symbol, `${label}[${index}].symbol`, { maximum: 240 });
    const graphNode = anchor.graph_node === null
      ? null
      : boundedText(anchor.graph_node, `${label}[${index}].graph_node`, { maximum: 160 });
    const key = `${path}\0${symbol ?? ""}\0${graphNode ?? ""}`;
    if (seen.has(key)) fail("INVALID_INPUT", `${label} contains a duplicate anchor`);
    seen.add(key);
    return { path, symbol, graph_node: graphNode };
  });
}

function validateScopeFlags(value) {
  exactKeys(value, SCOPE_FLAG_NAMES, "scope_flags");
  const flags = {};
  for (const name of SCOPE_FLAG_NAMES) {
    if (typeof value[name] !== "boolean") fail("INVALID_INPUT", `scope_flags.${name} must be boolean`);
    flags[name] = value[name];
  }
  return flags;
}

function deriveRoute(preferred, flags) {
  if (!["fast", "deliberate"].includes(preferred)) {
    fail("INVALID_INPUT", "preferred_route must be fast or deliberate");
  }
  const forcingFlags = SCOPE_FLAG_NAMES.filter((name) => flags[name]);
  return {
    preferred,
    selected: forcingFlags.length > 0 ? "deliberate" : preferred,
    forced_by: forcingFlags,
    serial_only: true,
  };
}

function validateBudgets(value, route) {
  exactKeys(value, ["max_attempts_per_task", "max_repairs_per_task", "max_tasks"], "budgets");
  const ranges = {
    max_tasks: [1, FEATURE_WORK_LIMITS.maxTasks],
    max_attempts_per_task: [1, 3],
    max_repairs_per_task: [1, route === "fast" ? 2 : 3],
  };
  const result = {};
  for (const [name, [minimum, maximum]] of Object.entries(ranges)) {
    if (!Number.isInteger(value[name]) || value[name] < minimum || value[name] > maximum) {
      fail("INVALID_INPUT", `budgets.${name} must be an integer from ${minimum} through ${maximum}`);
    }
    result[name] = value[name];
  }
  return result;
}

function validateContract(value) {
  exactKeys(
    value,
    ["behavior", "compatibility", "in_scope", "interfaces", "non_goals", "risks", "rollback", "security_privacy"],
    "contract",
  );
  return {
    behavior: boundedText(value.behavior, "contract.behavior"),
    in_scope: textArray(value.in_scope, "contract.in_scope", { allowEmpty: false }),
    non_goals: textArray(value.non_goals, "contract.non_goals"),
    interfaces: textArray(value.interfaces, "contract.interfaces"),
    compatibility: textArray(value.compatibility, "contract.compatibility"),
    security_privacy: textArray(value.security_privacy, "contract.security_privacy"),
    risks: textArray(value.risks, "contract.risks"),
    rollback: boundedText(value.rollback, "contract.rollback"),
  };
}

export function validateFeatureStartInput(value) {
  exactKeys(
    value,
    [
      "assumptions",
      "budgets",
      "code_anchors",
      "contract",
      "decision_refs",
      "open_questions",
      "preferred_route",
      "scope_flags",
    ],
    "feature start input",
  );
  const scopeFlags = validateScopeFlags(value.scope_flags);
  const route = deriveRoute(value.preferred_route, scopeFlags);
  return {
    scope_flags: scopeFlags,
    route,
    budgets: validateBudgets(value.budgets, route.selected),
    contract: validateContract(value.contract),
    code_anchors: validateCodeAnchors(value.code_anchors),
    decision_refs: idArray(value.decision_refs, "decision_refs", DECISION_ID_PATTERN),
    assumptions: textArray(value.assumptions, "assumptions"),
    open_questions: textArray(value.open_questions, "open_questions"),
  };
}

function parseFrontmatter(text, label) {
  if (!text.startsWith("---\n")) fail("INVALID_NOTE", `${label} has no readable frontmatter`);
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) fail("INVALID_NOTE", `${label} has unclosed frontmatter`);
  const properties = new Map();
  for (const line of text.slice(4, end).split("\n")) {
    if (line.trim() === "" || /^\s/u.test(line)) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (!match) continue;
    if (properties.has(match[1])) fail("INVALID_NOTE", `${label} contains a duplicate property`);
    const raw = match[2].trim();
    let value = raw;
    if (raw.startsWith('"') && raw.endsWith('"')) {
      try { value = JSON.parse(raw); } catch { fail("INVALID_NOTE", `${label} contains invalid frontmatter`); }
    } else if (/^-?[0-9]+$/u.test(raw)) {
      value = Number(raw);
    } else if (raw === "null") {
      value = null;
    }
    properties.set(match[1], value);
  }
  return { body: text.slice(end + 5), frontmatterEnd: end, properties };
}

function updateFrontmatter(text, replacements, label) {
  const parsed = parseFrontmatter(text, label);
  const head = text.slice(0, parsed.frontmatterEnd);
  let updated = head;
  for (const [name, value] of Object.entries(replacements)) {
    const expression = new RegExp(`^${name}:.*$`, "gmu");
    const matches = [...updated.matchAll(expression)];
    if (matches.length !== 1) fail("INVALID_NOTE", `${label} must contain exactly one ${name} property`);
    const rendered = typeof value === "number" ? String(value) : value === null ? "null" : yamlQuote(value);
    updated = updated.replace(expression, `${name}: ${rendered}`);
  }
  return `${updated}${text.slice(parsed.frontmatterEnd)}`;
}

function addFrontmatterProperties(text, additions, label) {
  const parsed = parseFrontmatter(text, label);
  for (const name of Object.keys(additions)) if (parsed.properties.has(name)) fail("INVALID_NOTE", `${label} already contains ${name}`);
  const insertion = Object.entries(additions).map(([name, value]) => {
    const rendered = typeof value === "number" ? String(value) : value === null ? "null" : yamlQuote(value);
    return `${name}: ${rendered}`;
  }).join("\n");
  const tagIndex = text.indexOf("\ntags:\n", 4);
  if (tagIndex === -1 || tagIndex > parsed.frontmatterEnd) fail("INVALID_NOTE", `${label} has no stable frontmatter insertion point`);
  return `${text.slice(0, tagIndex)}\n${insertion}${text.slice(tagIndex)}`;
}

function extractNamedJson(body, name, label) {
  const expression = new RegExp("```json " + name + "\\n([\\s\\S]*?)\\n```", "gu");
  const matches = [...body.matchAll(expression)];
  if (matches.length !== 1) fail("INVALID_NOTE", `${label} must contain exactly one ${name} JSON block`);
  try {
    return JSON.parse(matches[0][1]);
  } catch {
    fail("INVALID_NOTE", `${label} contains invalid JSON in ${name}`);
  }
}

function replaceNamedJson(text, name, value, label) {
  const expression = new RegExp("```json " + name + "\\n[\\s\\S]*?\\n```", "gu");
  const matches = [...text.matchAll(expression)];
  if (matches.length !== 1) fail("INVALID_NOTE", `${label} must contain exactly one ${name} JSON block`);
  const replacement = `\`\`\`json ${name}\n${JSON.stringify(value, null, 2)}\n\`\`\``;
  return text.replace(expression, () => replacement);
}

function templateBody(text, label) {
  return parseFrontmatter(text, label).body;
}

function renderTemplateOnce(text, replacements, label) {
  for (const token of replacements.keys()) {
    const count = text.split(token).length - 1;
    if (count !== 1) fail("INVALID_TEMPLATE", `${label} must contain ${token} exactly once`);
  }
  return text.replace(/\{\{[A-Z0-9_]+\}\}/gu, (token) => {
    if (!replacements.has(token)) fail("INVALID_TEMPLATE", `${label} contains unsupported token ${token}`);
    return replacements.get(token);
  });
}

async function decodeBoundedFile(path, label, maximumBytes = FEATURE_WORK_LIMITS.maxNoteBytes) {
  const metadata = await lstat(path).catch((error) => {
    if (error?.code === "ENOENT") fail("FILE_NOT_AVAILABLE", `${label} is missing`);
    throw error;
  });
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) {
    fail("UNSAFE_PATH", `${label} must be a regular, non-linked file`);
  }
  if (metadata.size > maximumBytes) fail("FILE_TOO_LARGE", `${label} exceeds its byte limit`);
  const bytes = await readFile(path);
  if (bytes.length > maximumBytes) fail("FILE_TOO_LARGE", `${label} exceeds its byte limit`);
  try {
    return { bytes, text: normalizeFeatureText(decoder.decode(bytes)) };
  } catch {
    fail("INVALID_UTF8", `${label} must be valid UTF-8 text`);
  }
}

function renderHeader(lines) {
  return ["---", ...lines, "tags:", "  - brain/proposal", "  - brain/feature-delivery", "---", ""].join("\n");
}

function featureNames(featureId) {
  return {
    contract: `40 ${featureId} Contract.md`,
    legacyDelivery: `41 ${featureId} Delivery.md`,
    plan: `46 ${featureId} Implementation Plan.md`,
    execution: `43 ${featureId} Execution.md`,
    verification: `44 ${featureId} Verification.md`,
    maintenance: `45 ${featureId} Maintenance.md`,
    ledger: "35 Project Decision Ledger.md",
  };
}

function eventHead(records, initial = null) {
  return records.length === 0 ? initial : records.at(-1).record_sha256;
}

function appendChained(records, payload, initial = null) {
  const withoutHash = { ...payload, previous_sha256: eventHead(records, initial) };
  return { ...withoutHash, record_sha256: sha256(canonicalFeatureJson(withoutHash)) };
}

function validateChain(records, { count, head, label, idPrefix, blockers, initial = null }) {
  if (!Array.isArray(records)) {
    blockers.push({ code: "INVALID_CHAIN", path: label, message: `${label} must be an array` });
    return;
  }
  let previous = initial;
  const recordHashes = new Set();
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      blockers.push({ code: "INVALID_CHAIN_RECORD", path: label, message: `${label} contains a non-object record` });
      continue;
    }
    if (idPrefix && record.id !== `${idPrefix}-${String(index + 1).padStart(3, "0")}`) {
      blockers.push({ code: "INVALID_CHAIN_SEQUENCE", path: label, field: record.id, message: `${label} ids must be dense` });
    }
    const { record_sha256: recorded, ...withoutHash } = record;
    const calculated = sha256(canonicalFeatureJson(withoutHash));
    if (record.previous_sha256 !== previous || recorded !== calculated || recordHashes.has(recorded)) {
      blockers.push({ code: "BROKEN_CHAIN", path: label, field: record.id, message: `${label} hash chain is inconsistent` });
    }
    previous = recorded;
    recordHashes.add(recorded);
  }
  if (count !== records.length || head !== previous) {
    blockers.push({ code: "CHAIN_HEAD_MISMATCH", path: label, message: `${label} count or chain head does not match` });
  }
}

function denseIdBlockers(items, pattern, prefix, path, blockers) {
  const seen = new Set();
  for (let index = 0; index < items.length; index += 1) {
    const id = items[index]?.id;
    const expected = `${prefix}-${String(index + 1).padStart(3, "0")}`;
    if (typeof id !== "string" || !pattern.test(id) || id !== expected || seen.has(id)) {
      blockers.push({ code: "INVALID_ID_SEQUENCE", path, field: id, message: `${prefix} ids must be unique and dense` });
    }
    seen.add(id);
  }
  return seen;
}

function pathWithinDeclaredLayout(path, layout) {
  const exact = new Set([...(layout.reviewer_files ?? []), ...(layout.entrypoints ?? []).map((entry) => entry.path), layout.architecture_map].filter(Boolean));
  if (exact.has(path)) return true;
  return [...(layout.source_roots ?? []), ...(layout.test_roots ?? [])].some((root) => path === root || path.startsWith(`${root}/`));
}

function collectTaskProblems(tasks, { source, constitution, budgets, route }) {
  const blockers = [];
  const warnings = [];
  if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > budgets.max_tasks) {
    return { blockers: [{ code: "INVALID_TASK_SET", path: "Task notes", message: `task set must contain 1-${budgets.max_tasks} tasks` }], warnings };
  }
  const taskIds = denseIdBlockers(tasks, TASK_ID_PATTERN, "TASK", "Task notes", blockers);
  const acceptanceIds = new Set(source.acceptance_scenarios.map((scenario) => scenario.id));
  const constitutionIds = new Set(constitution.rules.map((rule) => rule.id));
  const covered = new Set();
  const dependencies = new Map();
  for (const task of tasks) {
    if (!task || typeof task !== "object" || Array.isArray(task) || Object.keys(task).sort(compareText).join("\0") !== [...TASK_FIELDS].sort(compareText).join("\0")) {
      blockers.push({ code: "INVALID_TASK", path: "Task notes", field: task?.id, message: "task has unsupported or missing fields" });
      continue;
    }
    try {
      boundedText(task.outcome, `${task.id}.outcome`);
      const taskDependencies = idArray(task.depends_on, `${task.id}.depends_on`, TASK_ID_PATTERN);
      dependencies.set(task.id, taskDependencies);
      const taskAcceptance = idArray(task.acceptance_ids, `${task.id}.acceptance_ids`, SCENARIO_ID_PATTERN);
      const ruleIds = idArray(task.constitution_rule_ids, `${task.id}.constitution_rule_ids`, CONSTITUTION_RULE_ID_PATTERN, { allowEmpty: false });
      if (taskAcceptance.length === 0 && (typeof task.enabling_reason !== "string" || task.enabling_reason.trim().length === 0)) {
        warnings.push({ code: "UNEXPLAINED_ENABLING_TASK", path: "Task notes", field: task.id, message: "a task without direct acceptance coverage should explain its enabling role" });
      }
      if (task.enabling_reason !== null) boundedText(task.enabling_reason, `${task.id}.enabling_reason`);
      const paths = textArray(task.intended_paths, `${task.id}.intended_paths`, { allowEmpty: false });
      for (const [index, path] of paths.entries()) {
        validateRelativeCodePath(path, `${task.id}.intended_paths[${index}]`);
        if (!pathWithinDeclaredLayout(path, constitution.layout)) blockers.push({ code: "PATH_OUTSIDE_CONSTITUTION", path: "Task notes", field: task.id, message: `${path} is outside the declared production repository layout` });
      }
      textArray(task.intended_symbols, `${task.id}.intended_symbols`);
      if (!['low', 'medium', 'high'].includes(task.risk)) throw new Error("invalid risk");
      if (task.risk === "high" && route.selected !== "deliberate") blockers.push({ code: "ROUTE_UNDERCLASSIFIED", path: "Task notes", field: task.id, message: "a high-risk task requires the deliberate route" });
      for (const id of taskDependencies) if (!taskIds.has(id) || id === task.id) blockers.push({ code: "INVALID_TASK_DEPENDENCY", path: "Task notes", field: task.id, message: `invalid dependency: ${id}` });
      for (const id of taskAcceptance) {
        if (!acceptanceIds.has(id)) blockers.push({ code: "UNKNOWN_ACCEPTANCE_ID", path: "Task notes", field: task.id, message: `unknown acceptance id: ${id}` });
        else covered.add(id);
      }
      for (const id of ruleIds) if (!constitutionIds.has(id)) blockers.push({ code: "UNKNOWN_CONSTITUTION_RULE", path: "Task notes", field: task.id, message: `unknown constitution rule: ${id}` });
    } catch (error) {
      blockers.push({ code: "INVALID_TASK", path: "Task notes", field: task?.id, message: error instanceof FeatureWorkError ? error.message : "task fields are invalid" });
    }
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) {
      blockers.push({ code: "TASK_DEPENDENCY_CYCLE", path: "Task notes", field: id, message: "task dependencies must be acyclic" });
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of dependencies.get(id) ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of taskIds) visit(id);
  for (const id of acceptanceIds) if (!covered.has(id)) blockers.push({ code: "AC_WITHOUT_TASK", path: "Task notes", field: id, message: "every source acceptance scenario needs task coverage" });
  return { blockers: blockers.sort((a, b) => compareText(a.code, b.code) || compareText(a.field ?? "", b.field ?? "")), warnings };
}

function collectPlanProblems(plan, { source, budgets, route, constitution = null }) {
  const blockers = [];
  const warnings = [];
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return { blockers: [{ code: "INVALID_TASK_PLAN", path: "Task plan", message: "task plan must be one object" }], warnings };
  }
  const keys = Object.keys(plan).sort(compareText);
  const expected = ["checks", "recorded_at", "recorded_by", "recorded_by_type", "revision", "tasks"].sort(compareText);
  if (keys.join("\0") !== expected.join("\0")) {
    blockers.push({ code: "INVALID_TASK_PLAN", path: "Task plan", message: "task plan has unsupported fields" });
    return { blockers, warnings };
  }
  if (!Number.isSafeInteger(plan.revision) || plan.revision < 0 || plan.revision > FEATURE_WORK_LIMITS.maxPlanRevisions) {
    blockers.push({ code: "INVALID_PLAN_REVISION", path: "Task plan", message: "plan revision must be a bounded non-negative integer" });
  }
  if (!Array.isArray(plan.tasks) || !Array.isArray(plan.checks)) {
    blockers.push({ code: "INVALID_TASK_PLAN", path: "Task plan", message: "tasks and checks must be arrays" });
    return { blockers, warnings };
  }
  if (plan.revision === 0 && (plan.tasks.length !== 0 || plan.checks.length !== 0)) {
    blockers.push({ code: "INVALID_PLAN_REVISION", path: "Task plan", message: "revision zero must be empty" });
  }
  if (plan.revision > 0) {
    try {
      validateActor(plan.recorded_by, plan.recorded_by_type);
      if (typeof plan.recorded_at !== "string" || new Date(plan.recorded_at).toISOString() !== plan.recorded_at) {
        throw new Error("invalid recorded_at");
      }
    } catch {
      blockers.push({ code: "INVALID_PLAN_PROVENANCE", path: "Task plan", message: "a non-empty revision needs bounded actor and timestamp provenance" });
    }
  }
  if (plan.tasks.length === 0) blockers.push({ code: "EMPTY_TASK_PLAN", path: "Task plan", message: "at least one task is required" });
  if (plan.checks.length === 0) blockers.push({ code: "EMPTY_CHECK_PLAN", path: "Task plan", message: "at least one predeclared check is required" });
  if (plan.tasks.length > budgets.max_tasks) blockers.push({ code: "TASK_BUDGET_EXCEEDED", path: "Task plan", message: "task count exceeds its approved count budget" });
  if (plan.checks.length > FEATURE_WORK_LIMITS.maxChecks) blockers.push({ code: "CHECK_BUDGET_EXCEEDED", path: "Task plan", message: "check count exceeds the structural limit" });

  const taskIds = denseIdBlockers(plan.tasks, TASK_ID_PATTERN, "TASK", "Task plan", blockers);
  const checkIds = denseIdBlockers(plan.checks, CHECK_ID_PATTERN, "CHECK", "Task plan", blockers);
  const sourceAcIds = new Set(source.acceptance_scenarios.map((scenario) => scenario.id));
  const taskCovered = new Set();
  const checkCovered = new Set();
  const referencedChecks = new Set();
  const dependencyMap = new Map();

  for (const task of plan.tasks) {
    const taskKeys = task && typeof task === "object" && !Array.isArray(task) ? Object.keys(task).sort(compareText) : [];
    const wanted = ["acceptance_ids", "check_ids", "constitution_rule_ids", "depends_on", "enabling_reason", "id", "intended_paths", "intended_symbols", "outcome", "risk", "steps"].sort(compareText);
    if (taskKeys.join("\0") !== wanted.join("\0")) {
      blockers.push({ code: "INVALID_TASK", path: "Task plan", field: task?.id, message: "task has unsupported or missing fields" });
      continue;
    }
    try {
      boundedText(task.outcome, `${task.id}.outcome`);
      const dependencies = idArray(task.depends_on, `${task.id}.depends_on`, TASK_ID_PATTERN);
      dependencyMap.set(task.id, dependencies);
      const acceptanceIds = idArray(task.acceptance_ids, `${task.id}.acceptance_ids`, SCENARIO_ID_PATTERN);
      const constitutionRuleIds = idArray(task.constitution_rule_ids, `${task.id}.constitution_rule_ids`, CONSTITUTION_RULE_ID_PATTERN, { allowEmpty: false });
      if (acceptanceIds.length === 0 && (typeof task.enabling_reason !== "string" || task.enabling_reason.trim().length === 0)) {
        warnings.push({ code: "UNEXPLAINED_ENABLING_TASK", path: "Task plan", field: task.id, message: "a task without direct acceptance coverage should explain why it enables delivery" });
      }
      if (task.enabling_reason !== null) boundedText(task.enabling_reason, `${task.id}.enabling_reason`);
      const paths = textArray(task.intended_paths, `${task.id}.intended_paths`);
      paths.forEach((path, index) => {
        validateRelativeCodePath(path, `${task.id}.intended_paths[${index}]`);
        if (constitution && !pathWithinDeclaredLayout(path, constitution.layout)) blockers.push({ code: "PATH_OUTSIDE_CONSTITUTION", path: "Implementation plan", field: task.id, message: `${path} is outside the declared production repository layout` });
      });
      textArray(task.intended_symbols, `${task.id}.intended_symbols`);
      textArray(task.steps, `${task.id}.steps`, { allowEmpty: false });
      const taskCheckIds = idArray(task.check_ids, `${task.id}.check_ids`, CHECK_ID_PATTERN, { allowEmpty: false });
      if (!["low", "medium", "high"].includes(task.risk)) throw new Error("invalid risk");
      if (task.risk === "high" && route.selected !== "deliberate") {
        blockers.push({ code: "ROUTE_UNDERCLASSIFIED", path: "Task plan", field: task.id, message: "a high-risk task requires the deliberate route" });
      }
      for (const id of dependencies) {
        if (!taskIds.has(id) || id === task.id) blockers.push({ code: "INVALID_TASK_DEPENDENCY", path: "Task plan", field: task.id, message: `invalid dependency: ${id}` });
      }
      for (const id of acceptanceIds) {
        if (!sourceAcIds.has(id)) blockers.push({ code: "UNKNOWN_ACCEPTANCE_ID", path: "Task plan", field: task.id, message: `unknown acceptance id: ${id}` });
        else taskCovered.add(id);
      }
      if (constitution) {
        const knownRules = new Set(constitution.rules.map((rule) => rule.id));
        for (const id of constitutionRuleIds) if (!knownRules.has(id)) blockers.push({ code: "UNKNOWN_CONSTITUTION_RULE", path: "Implementation plan", field: task.id, message: `unknown constitution rule: ${id}` });
      }
      for (const id of taskCheckIds) {
        if (!checkIds.has(id)) blockers.push({ code: "UNKNOWN_CHECK_ID", path: "Task plan", field: task.id, message: `unknown check id: ${id}` });
        referencedChecks.add(id);
      }
    } catch (error) {
      if (error instanceof FeatureWorkError) {
        blockers.push({ code: "INVALID_TASK", path: "Task plan", field: task.id, message: error.message });
      } else {
        blockers.push({ code: "INVALID_TASK", path: "Task plan", field: task.id, message: "task fields are invalid" });
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) {
      blockers.push({ code: "TASK_DEPENDENCY_CYCLE", path: "Task plan", field: id, message: "task dependencies must be acyclic" });
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of dependencyMap.get(id) ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of taskIds) visit(id);

  const taskOrder = plan.tasks.map((task) => task.id);
  const positions = new Map(taskOrder.map((id, index) => [id, index]));
  for (const task of plan.tasks) {
    for (const dependency of task.depends_on ?? []) {
      if ((positions.get(dependency) ?? Number.POSITIVE_INFINITY) >= (positions.get(task.id) ?? -1)) {
        blockers.push({ code: "PLAN_ORDER_VIOLATES_DEPENDENCY", path: "Implementation plan", field: task.id, message: `${dependency} must appear before ${task.id}` });
      }
    }
  }

  for (const check of plan.checks) {
    const checkKeys = check && typeof check === "object" && !Array.isArray(check) ? Object.keys(check).sort(compareText) : [];
    const wanted = ["acceptance_ids", "command", "expected", "id", "kind", "scope"].sort(compareText);
    if (checkKeys.join("\0") !== wanted.join("\0")) {
      blockers.push({ code: "INVALID_CHECK", path: "Task plan", field: check?.id, message: "check has unsupported or missing fields" });
      continue;
    }
    try {
      if (!["build", "inspection", "lint", "maintainability", "other", "security", "structure", "test", "typecheck"].includes(check.kind)) {
        throw new Error("invalid kind");
      }
      boundedText(check.command, `${check.id}.command`);
      boundedText(check.scope, `${check.id}.scope`);
      boundedText(check.expected, `${check.id}.expected`);
      const acceptanceIds = idArray(check.acceptance_ids, `${check.id}.acceptance_ids`, SCENARIO_ID_PATTERN);
      for (const id of acceptanceIds) {
        if (!sourceAcIds.has(id)) blockers.push({ code: "UNKNOWN_ACCEPTANCE_ID", path: "Task plan", field: check.id, message: `unknown acceptance id: ${id}` });
        else checkCovered.add(id);
      }
      if (!referencedChecks.has(check.id)) blockers.push({ code: "UNREFERENCED_CHECK", path: "Task plan", field: check.id, message: "every check must be assigned to a task" });
    } catch (error) {
      blockers.push({ code: "INVALID_CHECK", path: "Task plan", field: check.id, message: error instanceof FeatureWorkError ? error.message : "check fields are invalid" });
    }
  }
  if (!plan.checks.some((check) => check?.kind === "structure")) blockers.push({ code: "MISSING_STRUCTURE_CHECK", path: "Implementation plan", message: "every feature plan requires a production repository structure check" });
  if (!plan.checks.some((check) => check?.kind === "maintainability")) blockers.push({ code: "MISSING_MAINTAINABILITY_CHECK", path: "Implementation plan", message: "every feature plan requires a maintainability/reviewer-readability check" });
  for (const id of sourceAcIds) {
    if (!taskCovered.has(id)) blockers.push({ code: "AC_WITHOUT_TASK", path: "Task plan", field: id, message: "every source acceptance scenario needs task coverage" });
    if (!checkCovered.has(id)) blockers.push({ code: "AC_WITHOUT_CHECK", path: "Task plan", field: id, message: "every source acceptance scenario needs predeclared check coverage" });
  }
  for (const task of plan.tasks) {
    if (!task || !Array.isArray(task.acceptance_ids) || !Array.isArray(task.check_ids)) continue;
    const assignedAcceptance = new Set(
      plan.checks
        .filter((check) => task.check_ids.includes(check?.id) && Array.isArray(check.acceptance_ids))
        .flatMap((check) => check.acceptance_ids),
    );
    for (const acceptanceId of task.acceptance_ids) {
      if (sourceAcIds.has(acceptanceId) && !assignedAcceptance.has(acceptanceId)) {
        blockers.push({ code: "TASK_AC_WITHOUT_ASSIGNED_CHECK", path: "Task plan", field: task.id, message: `${acceptanceId} is not covered by a check assigned to this task` });
      }
    }
  }
  return {
    blockers: blockers.sort((a, b) => compareText(a.code, b.code) || compareText(a.field ?? "", b.field ?? "")),
    warnings: warnings.sort((a, b) => compareText(a.code, b.code) || compareText(a.field ?? "", b.field ?? "")),
  };
}

function contractPlanHash(contractText, plan) {
  const body = parseFrontmatter(contractText, "feature contract").body;
  const boundary = body.indexOf("\n## Feature transitions\n");
  if (boundary === -1) fail("INVALID_NOTE", "feature contract is missing the transition boundary");
  return sha256(`${normalizeFeatureText(body.slice(0, boundary))}\n${canonicalFeatureJson(plan)}\n`);
}

function validateMaintenance(value) {
  exactKeys(value, ["boundaries", "code_anchors", "decision_refs", "extension_points", "follow_ups", "invariants", "known_limits", "known_risks", "next_maintainer_entrypoints", "not_verified", "owner", "regression_commands", "rollback"], "maintenance");
  return {
    owner: boundedText(value.owner, "maintenance.owner", { maximum: 80 }),
    boundaries: textArray(value.boundaries, "maintenance.boundaries", { allowEmpty: false }),
    extension_points: textArray(value.extension_points, "maintenance.extension_points", { allowEmpty: false }),
    invariants: textArray(value.invariants, "maintenance.invariants", { allowEmpty: false }),
    known_limits: textArray(value.known_limits, "maintenance.known_limits"),
    known_risks: textArray(value.known_risks, "maintenance.known_risks"),
    follow_ups: textArray(value.follow_ups, "maintenance.follow_ups"),
    code_anchors: validateCodeAnchors(value.code_anchors, "maintenance.code_anchors"),
    decision_refs: idArray(value.decision_refs, "maintenance.decision_refs", DECISION_ID_PATTERN),
    regression_commands: textArray(value.regression_commands, "maintenance.regression_commands", { allowEmpty: false }),
    next_maintainer_entrypoints: textArray(value.next_maintainer_entrypoints, "maintenance.next_maintainer_entrypoints", { allowEmpty: false }),
    rollback: boundedText(value.rollback, "maintenance.rollback"),
    not_verified: textArray(value.not_verified, "maintenance.not_verified", { allowEmpty: false }),
  };
}

function validateSourceSnapshot(value, featureId) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("INVALID_SOURCE_SNAPSHOT", "stored feature source must be one object");
  }
  const keys = Object.keys(value).sort(compareText);
  if (keys.join("\0") !== ["acceptance_scenarios", "feature"].sort(compareText).join("\0")) {
    fail("INVALID_SOURCE_SNAPSHOT", "stored feature source has unsupported fields");
  }
  if (
    !value.feature ||
    typeof value.feature !== "object" ||
    Array.isArray(value.feature) ||
    value.feature.id !== featureId ||
    typeof value.feature.name !== "string" ||
    value.feature.name.trim().length === 0 ||
    typeof value.feature.outcome !== "string" ||
    value.feature.outcome.trim().length === 0
  ) {
    fail("INVALID_SOURCE_SNAPSHOT", "stored feature identity, name, or outcome is invalid");
  }
  if (!Array.isArray(value.acceptance_scenarios) || value.acceptance_scenarios.length === 0) {
    fail("INVALID_SOURCE_SNAPSHOT", "stored feature source needs acceptance scenarios");
  }
  const seen = new Set();
  for (const scenario of value.acceptance_scenarios) {
    if (
      !scenario ||
      typeof scenario !== "object" ||
      Array.isArray(scenario) ||
      !SCENARIO_ID_PATTERN.test(scenario.id ?? "") ||
      seen.has(scenario.id) ||
      !Array.isArray(scenario.feature_ids) ||
      !scenario.feature_ids.includes(featureId) ||
      [scenario.given, scenario.when, scenario.then].some((text) => typeof text !== "string" || text.trim().length === 0)
    ) {
      fail("INVALID_SOURCE_SNAPSHOT", "stored acceptance scenarios are invalid");
    }
    seen.add(scenario.id);
  }
  return value;
}

function validateConstitutionSnapshot(value) {
  exactKeys(value, ["layout", "rules", "source_path"], "constitution snapshot");
  if (value.source_path !== "15 Engineering Constitution.md") fail("INVALID_CONSTITUTION_SNAPSHOT", "constitution source path is invalid");
  if (!value.layout || typeof value.layout !== "object" || Array.isArray(value.layout) || value.layout.version !== 1) {
    fail("INVALID_CONSTITUTION_SNAPSHOT", "constitution layout is invalid");
  }
  if (!Array.isArray(value.rules) || value.rules.length === 0) fail("INVALID_CONSTITUTION_SNAPSHOT", "constitution rules are missing");
  const seen = new Set();
  for (let index = 0; index < value.rules.length; index += 1) {
    const rule = value.rules[index];
    const expected = `CONST-${String(index + 1).padStart(3, "0")}`;
    if (!rule || typeof rule !== "object" || Array.isArray(rule) || rule.id !== expected || seen.has(rule.id) || typeof rule.requirement !== "string" || rule.requirement.trim().length === 0) {
      fail("INVALID_CONSTITUTION_SNAPSHOT", "constitution rules must retain dense IDs and exact requirements");
    }
    seen.add(rule.id);
  }
  return value;
}

function outputEnvelope(kind, projectId, featureId, values = {}) {
  return {
    kind,
    authority: FEATURE_WORK_AUTHORITY,
    acceptance_effect: null,
    canonical_memory_write: false,
    reported_observations_only: true,
    project_id: projectId,
    ...(featureId ? { feature_id: featureId } : {}),
    ...values,
  };
}

export async function createFeatureWorkService({ vaultRoot, clock = () => new Date(), nonceFactory } = {}) {
  if (typeof vaultRoot !== "string" || !isAbsolute(vaultRoot)) {
    fail("INVALID_VAULT_ROOT", "vaultRoot must be an absolute path");
  }
  const root = await realpath(vaultRoot).catch(() => null);
  const rootMetadata = root ? await stat(root).catch(() => null) : null;
  if (!rootMetadata?.isDirectory()) fail("INVALID_VAULT_ROOT", "the configured vault does not exist");
  for (const marker of ["Home.md", "00 System/Memory Contract.md"]) {
    const markerPath = resolve(root, ...marker.split("/"));
    const canonical = await realpath(markerPath).catch(() => null);
    const metadata = canonical ? await lstat(markerPath).catch(() => null) : null;
    if (!canonical || !isContained(root, canonical) || !metadata?.isFile() || metadata.isSymbolicLink()) {
      fail("INVALID_VAULT_ROOT", "the configured directory is not a brain vault");
    }
  }
  const projectsRoot = await realpath(resolve(root, "30 Proposals", "Projects")).catch(() => null);
  if (!projectsRoot || !isContained(root, projectsRoot)) fail("INVALID_VAULT_ROOT", "planning project root is unavailable");
  const planning = await createProjectDraftService({ vaultRoot: root, clock });

  const nextNonce = () => {
    const value = nonceFactory ? nonceFactory() : randomBytes(12).toString("hex");
    if (typeof value !== "string" || !/^[a-f0-9]{24}$/u.test(value)) {
      fail("INVALID_ID_SOURCE", "the nonce source must return 24 lowercase hexadecimal characters");
    }
    return `NON-${value}`;
  };

  async function openWorkspace(projectId) {
    validateProjectId(projectId);
    const candidate = assertPortablePath(resolve(projectsRoot, projectId), "planning project path");
    if (!isContained(projectsRoot, candidate)) fail("UNSAFE_PATH", "planning project path escapes proposals");
    const metadata = await lstat(candidate).catch((error) => {
      if (error?.code === "ENOENT") fail("PROJECT_NOT_FOUND", "the planning project does not exist");
      throw error;
    });
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) fail("UNSAFE_PATH", "planning project must be a regular directory");
    const workspace = await realpath(candidate);
    if (!isContained(projectsRoot, workspace)) fail("UNSAFE_PATH", "planning project escapes proposals");
    const entries = await readdir(workspace, { withFileTypes: true });
    if (entries.length > FEATURE_WORK_LIMITS.maxWorkspaceEntries) fail("WORKSPACE_ENTRY_LIMIT", "planning project contains too many entries");
    for (const entry of entries) {
      const entryMetadata = await lstat(resolve(workspace, entry.name));
      if (entry.isSymbolicLink() || entry.isDirectory() || !entry.isFile() || entryMetadata.isSymbolicLink() || entryMetadata.nlink !== 1) {
        fail("UNSAFE_PATH", "planning projects must remain flat and contain regular files only");
      }
    }
    return workspace;
  }

  async function readWorkspacePayload(workspace, name, { optional = false } = {}) {
    const path = assertPortablePath(resolve(workspace, name), `${name} path`);
    if (!isContained(workspace, path)) fail("UNSAFE_PATH", `${name} escapes the planning project`);
    const exists = await lstat(path).catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    if (!exists) {
      if (optional) return null;
      fail("FILE_NOT_AVAILABLE", `${name} is missing`);
    }
    const canonical = await realpath(path);
    if (!isContained(workspace, canonical)) fail("UNSAFE_PATH", `${name} escapes the planning project`);
    const decoded = await decodeBoundedFile(path, name);
    return { name, path, ...decoded };
  }

  async function readWorkspaceFile(workspace, name, options = {}) {
    const decoded = await readWorkspacePayload(workspace, name, options);
    if (decoded === null) return null;
    return { ...decoded, ...parseFrontmatter(decoded.text, name) };
  }

  async function readTemplate(key) {
    const name = TEMPLATE_FILES[key];
    const path = resolve(root, "20 Templates", name);
    const canonical = await realpath(path).catch(() => null);
    if (!canonical || !isContained(root, canonical)) fail("INVALID_TEMPLATE", `${name} is unavailable`);
    return templateBody((await decodeBoundedFile(path, name)).text, name);
  }

  async function sourceFor(workspace, featureId) {
    const specification = await readWorkspaceFile(workspace, "30 Specification Draft.md");
    const features = extractNamedJson(specification.body, "brain-features", specification.name);
    const scenarios = extractNamedJson(specification.body, "brain-scenarios", specification.name);
    const feature = Array.isArray(features) ? features.find((item) => item?.id === featureId) : null;
    if (!feature) fail("UNKNOWN_FEATURE", `${featureId} is not present in the project specification`);
    const acceptanceScenarios = Array.isArray(scenarios)
      ? scenarios.filter((item) => Array.isArray(item?.feature_ids) && item.feature_ids.includes(featureId)).sort((a, b) => compareText(a.id, b.id))
      : [];
    if (acceptanceScenarios.length === 0 || acceptanceScenarios.some((item) => !SCENARIO_ID_PATTERN.test(item?.id ?? ""))) {
      fail("FEATURE_WITHOUT_ACCEPTANCE", `${featureId} has no valid acceptance scenario`);
    }
    const snapshot = normalizedValue({ feature, acceptance_scenarios: acceptanceScenarios });
    return {
      snapshot,
      sliceSha256: sha256(canonicalFeatureJson(snapshot)),
      specificationSha256: sha256(normalizeFeatureText(specification.body)),
      featureName: boundedText(feature.name, `${featureId}.name`, { maximum: 160 }),
    };
  }

  async function constitutionFor(workspace) {
    const note = await readWorkspaceFile(workspace, "15 Engineering Constitution.md");
    const snapshot = normalizedValue({
      source_path: "15 Engineering Constitution.md",
      layout: extractNamedJson(note.body, "brain-repository-layout", note.name),
      rules: extractNamedJson(note.body, "brain-constitution-rules", note.name),
    });
    validateConstitutionSnapshot(snapshot);
    return {
      snapshot,
      sourceSha256: sha256(normalizeFeatureText(note.body)),
      snapshotSha256: sha256(canonicalFeatureJson(snapshot)),
    };
  }

  async function requirePlanningReady(projectId) {
    const result = await planning.check({ projectId });
    if (!result.planning_ready_structural) {
      fail("PROJECT_NOT_PLANNING_READY", "the parent project must remain structurally planning-ready");
    }
    return result;
  }

  async function loadFeature(projectId, featureId) {
    validateProjectId(projectId);
    validateFeatureId(featureId);
    const workspace = await openWorkspace(projectId);
    const names = featureNames(featureId);
    const contract = await readWorkspaceFile(workspace, names.contract);
    if (contract.properties.get("record_layout_version") !== 2) {
      const legacy = await readWorkspaceFile(workspace, names.legacyDelivery, { optional: true });
      if (legacy) fail("LEGACY_LAYOUT", `${featureId} uses the legacy combined Delivery note; run migrate before continuing`);
      fail("INVALID_NOTE", "feature contract record_layout_version must equal 2");
    }
    const planNote = await readWorkspaceFile(workspace, names.plan);
    const execution = await readWorkspaceFile(workspace, names.execution);
    const verification = await readWorkspaceFile(workspace, names.verification);
    const maintenanceNote = await readWorkspaceFile(workspace, names.maintenance);
    const ledger = await readWorkspaceFile(workspace, names.ledger);
    const migratedFromSha256 = contract.properties.get("migrated_from_sha256");
    if (migratedFromSha256 !== undefined) {
      if (!SHA256_PATTERN.test(migratedFromSha256 ?? "")) fail("INVALID_MIGRATION_LINEAGE", "migrated_from_sha256 is invalid");
      const retainedLegacy = await readWorkspaceFile(workspace, names.legacyDelivery);
      if (sha256(retainedLegacy.bytes) !== migratedFromSha256) fail("LEGACY_MIGRATION_TAMPER", "retained legacy Delivery bytes differ from the committed migration lineage hash");
    }
    if (contract.properties.get("project") !== projectId || contract.properties.get("feature") !== featureId) {
      fail("INVALID_NOTE", "feature contract identity does not match its workspace");
    }
    for (const note of [planNote, execution, verification, maintenanceNote]) {
      if (note.properties.get("project") !== projectId || note.properties.get("feature") !== featureId) {
        fail("INVALID_NOTE", `${note.name} identity does not match its workspace`);
      }
    }
    if (ledger.properties.get("project") !== projectId) {
      fail("INVALID_NOTE", "project decision ledger identity does not match its workspace");
    }
    const storedSource = extractNamedJson(contract.body, "brain-feature-source", contract.name);
    validateSourceSnapshot(storedSource, featureId);
    const constitution = extractNamedJson(contract.body, "brain-feature-constitution", contract.name);
    validateConstitutionSnapshot(constitution);
    const taskManifest = extractNamedJson(contract.body, "brain-feature-task-manifest", contract.name);
    const evidenceAnchor = extractNamedJson(contract.body, "brain-feature-evidence-anchor", contract.name);
    const taskPattern = new RegExp(`^42 ${featureId} (TASK-[0-9]{3})\\.md$`, "u");
    const taskNames = (await readdir(workspace, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && taskPattern.test(entry.name))
      .map((entry) => entry.name)
      .sort(compareText);
    const taskNotes = [];
    const tasks = [];
    for (const name of taskNames) {
      const note = await readWorkspaceFile(workspace, name);
      const task = extractNamedJson(note.body, "brain-feature-task", note.name);
      if (note.properties.get("project") !== projectId || note.properties.get("feature") !== featureId || note.properties.get("task") !== task.id) {
        fail("INVALID_NOTE", `${name} identity does not match its task payload`);
      }
      if (note.properties.get("task_payload_sha256") !== taskPayloadSha256(task)) fail("TASK_HASH_MISMATCH", `${name} task payload differs from frontmatter`);
      for (const link of [
        "- Specification: [[30 Specification Draft]]",
        "- Engineering constitution: [[15 Engineering Constitution]]",
        `- Feature contract: [[40 ${featureId} Contract]]`,
        `- Implementation plan: [[46 ${featureId} Implementation Plan]]`,
      ]) {
        if (!note.body.split("\n").includes(link)) fail("MISSING_TASK_BACKLINK", `${name} is missing an exact governed backlink`);
      }
      taskNotes.push(note);
      tasks.push(task);
    }
    const calculatedManifest = buildTaskManifest(featureId, tasks);
    if (canonicalFeatureJson(calculatedManifest) !== canonicalFeatureJson(taskManifest)) {
      fail("TASK_MANIFEST_MISMATCH", "task note enumeration, count, or canonical payload hashes differ from the Contract manifest");
    }
    if (contract.properties.get("task_count") !== taskManifest.count || contract.properties.get("tasks_set_sha256") !== taskManifest.tasks_set_sha256) {
      fail("TASK_MANIFEST_MISMATCH", "task manifest frontmatter does not match its canonical payload");
    }
    const implementationPlan = extractNamedJson(planNote.body, "brain-implementation-plan", planNote.name);
    const plan = composePlanView(tasks, implementationPlan);
    const executionEvents = extractNamedJson(execution.body, "brain-execution-events", execution.name);
    const verificationEvents = extractNamedJson(verification.body, "brain-verification-events", verification.name);
    const events = [...executionEvents, ...verificationEvents].sort((left, right) => (left?.sequence ?? 0) - (right?.sequence ?? 0));
    return {
      workspace,
      names,
      contract,
      planNote,
      execution,
      verification,
      maintenanceNote,
      delivery: execution,
      ledger,
      taskNotes,
      tasks,
      taskManifest,
      constitution,
      evidenceAnchor,
      source: storedSource,
      scope: extractNamedJson(contract.body, "brain-feature-scope", contract.name),
      route: extractNamedJson(contract.body, "brain-feature-route", contract.name),
      budgets: extractNamedJson(contract.body, "brain-feature-budgets", contract.name),
      contractDetails: extractNamedJson(contract.body, "brain-feature-contract", contract.name),
      codeAnchors: extractNamedJson(contract.body, "brain-feature-code-anchors", contract.name),
      decisionRefs: extractNamedJson(contract.body, "brain-feature-decision-refs", contract.name),
      assumptions: extractNamedJson(contract.body, "brain-feature-assumptions", contract.name),
      openQuestions: extractNamedJson(contract.body, "brain-feature-open-questions", contract.name),
      transitions: extractNamedJson(contract.body, "brain-feature-transitions", contract.name),
      maintenance: extractNamedJson(maintenanceNote.body, "brain-feature-maintenance", maintenanceNote.name),
      implementationPlan,
      plan,
      nonces: extractNamedJson(execution.body, "brain-issued-nonces", execution.name),
      executionEvents,
      verificationEvents,
      events,
      decisions: extractNamedJson(ledger.body, "brain-project-decisions", ledger.name),
    };
  }

  async function rewrite(path, original, updated, label) {
    if (utf8Length(updated) > FEATURE_WORK_LIMITS.maxNoteBytes) fail("FILE_TOO_LARGE", `${label} exceeds its byte limit`);
    const current = (await decodeBoundedFile(path, label)).text;
    if (sha256(current) !== sha256(original)) fail("EDIT_CONFLICT", `${label} changed during the helper operation`);
    const temporary = assertPortablePath(`${path}.rewrite-${randomBytes(4).toString("hex")}`, "temporary rewrite path");
    if (!isContained(dirname(path), temporary)) fail("UNSAFE_PATH", "temporary rewrite path escaped the workspace");
    try {
      await writeFile(temporary, updated, { encoding: "utf8", flag: "wx" });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function rewriteMany(changes) {
    for (const change of changes) {
      if (utf8Length(change.updated) > FEATURE_WORK_LIMITS.maxNoteBytes) fail("FILE_TOO_LARGE", `${change.label} exceeds its byte limit`);
      const current = (await decodeBoundedFile(change.path, change.label)).text;
      if (sha256(current) !== sha256(change.original)) fail("EDIT_CONFLICT", `${change.label} changed during the helper operation`);
    }
    const staged = [];
    try {
      for (const change of changes) {
        const temporary = assertPortablePath(`${change.path}.rewrite-${randomBytes(4).toString("hex")}`, "temporary rewrite path");
        if (!isContained(dirname(change.path), temporary)) fail("UNSAFE_PATH", "temporary rewrite path escaped the workspace");
        await writeFile(temporary, change.updated, { encoding: "utf8", flag: "wx" });
        staged.push({ ...change, temporary });
      }
      for (const change of staged) await rename(change.temporary, change.path);
    } finally {
      for (const change of staged) await rm(change.temporary, { force: true }).catch(() => {});
    }
  }

  async function withFeatureLock(workspace, featureId, operation) {
    const lock = assertPortablePath(resolve(workspace, `.feature-work-${featureId}.lock`), "feature lock path");
    if (!isContained(workspace, lock)) fail("UNSAFE_PATH", "feature lock escapes the workspace");
    try {
      await writeFile(lock, `${process.pid}\n${clock().toISOString()}\n`, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (error?.code === "EEXIST") fail("FEATURE_LOCKED", "another feature helper operation is active or left a lock requiring inspection");
      throw error;
    }
    try {
      return await operation();
    } finally {
      await rm(lock, { force: true }).catch(() => {});
    }
  }

  function currentStatus(data) {
    const status = data.contract.properties.get("feature_status");
    if (!FEATURE_STATUSES.includes(status)) fail("INVALID_NOTE", "feature_status is invalid");
    return status;
  }

  function validateLoadedGovernance(data) {
    const scope = validateScopeFlags(data.scope);
    const route = deriveRoute(data.route?.preferred, scope);
    if (canonicalFeatureJson(route) !== canonicalFeatureJson(data.route)) {
      fail("ROUTE_MISMATCH", "stored route does not match the current scope flags");
    }
    const budgets = validateBudgets(data.budgets, route.selected);
    validateContract(data.contractDetails);
    validateCodeAnchors(data.codeAnchors);
    idArray(data.decisionRefs, "decision_refs", DECISION_ID_PATTERN);
    textArray(data.assumptions, "assumptions");
    textArray(data.openQuestions, "open_questions");
    const knownDecisions = new Set(data.decisions.map((decision) => decision?.id));
    if (data.decisionRefs.some((id) => !knownDecisions.has(id))) {
      fail("UNKNOWN_DECISION_REF", "feature contract references a missing project decision");
    }
    return { scope, route, budgets };
  }

  function currentPlanHash(data) {
    return contractPlanHash(data.contract.text, data.plan);
  }

  function planBindingSnapshot(plan, purpose, bindingId) {
    if (purpose === "attempt") {
      const task = plan.tasks.find((item) => item.id === bindingId);
      return task ? { purpose, task } : null;
    }
    if (purpose === "validation") {
      const check = plan.checks.find((item) => item.id === bindingId);
      if (!check) return null;
      const taskIds = plan.tasks.filter((task) => task.check_ids.includes(bindingId)).map((task) => task.id).sort(compareText);
      return { purpose, check, task_ids: taskIds };
    }
    return null;
  }

  function nonceBindingSha256(data, purpose, bindingId) {
    if (["attempt", "validation"].includes(purpose)) {
      const snapshot = planBindingSnapshot(data.plan, purpose, bindingId);
      if (!snapshot) fail("INVALID_NONCE", "nonce binding is absent from the current plan");
      return sha256(canonicalFeatureJson(snapshot));
    }
    if (purpose === "repair") {
      const sourceEvent = data.events.find((event) => event.id === bindingId);
      if (!sourceEvent) fail("INVALID_NONCE", "repair source event is unavailable");
      return sha256(canonicalFeatureJson({ purpose, source_event_id: bindingId, source_record_sha256: sourceEvent.record_sha256 }));
    }
    if (purpose === "completion-review") {
      return sha256(canonicalFeatureJson({
        purpose,
        contract_sha256: sha256(normalizeFeatureText(data.contract.body.split("\n## Feature transitions\n")[0])),
        tasks_set_sha256: data.taskManifest.tasks_set_sha256,
        plan_sha256: currentPlanHash(data),
        evidence_head: data.evidenceAnchor.event_head,
      }));
    }
    return sha256(canonicalFeatureJson({ purpose: "review", plan_sha256: currentPlanHash(data) }));
  }

  function expectedStoredNonceBinding(data, nonce) {
    if (["attempt", "validation"].includes(nonce.purpose)) {
      const snapshot = planBindingSnapshot(data.plan, nonce.purpose, nonce.binding_id);
      return snapshot ? sha256(canonicalFeatureJson(snapshot)) : null;
    }
    if (nonce.purpose === "repair") {
      const sourceEvent = data.events.find((event) => event.id === nonce.binding_id);
      return sourceEvent
        ? sha256(canonicalFeatureJson({ purpose: "repair", source_event_id: nonce.binding_id, source_record_sha256: sourceEvent.record_sha256 }))
        : null;
    }
    if (nonce.purpose === "completion-review") {
      return sha256(canonicalFeatureJson({
        purpose: nonce.purpose,
        contract_sha256: nonce.contract_sha256,
        tasks_set_sha256: nonce.tasks_set_sha256,
        plan_sha256: nonce.plan_sha256,
        evidence_head: nonce.evidence_head,
      }));
    }
    if (nonce.purpose === "review") {
      return sha256(canonicalFeatureJson({ purpose: "review", plan_sha256: nonce.plan_sha256 }));
    }
    return null;
  }

  function activeNonces(data) {
    const consumed = new Set(data.events.map((event) => event.helper_nonce));
    return data.nonces.filter((nonce) => !consumed.has(nonce.id));
  }

  function assertCoreIntegrity(data) {
    const blockers = [];
    validateChain(data.transitions, {
      count: data.contract.properties.get("transition_count"),
      head: data.contract.properties.get("transition_chain_head"),
      label: data.contract.name,
      idPrefix: "TRN",
      blockers,
    });
    validateChain(data.nonces, {
      count: data.execution.properties.get("issued_nonce_count"),
      head: data.execution.properties.get("nonce_chain_head"),
      label: `${data.execution.name} nonces`,
      blockers,
    });
    validateChain(data.events, {
      count: data.contract.properties.get("evidence_event_count"),
      head: data.contract.properties.get("evidence_chain_head"),
      initial: data.evidenceAnchor.genesis_sha256,
      label: `${data.contract.name} feature-wide evidence`,
      blockers,
    });
    validateChain(data.decisions, {
      count: data.ledger.properties.get("decision_count"),
      head: data.ledger.properties.get("decision_chain_head"),
      label: data.ledger.name,
      idPrefix: "PDEC",
      blockers,
    });
    if (blockers.length > 0) fail("RECORD_INTEGRITY", "feature records failed hash-chain or count integrity");
    const status = currentStatus(data);
    if (status !== (data.transitions.at(-1)?.to ?? "proposed")) {
      blockers.push({ code: "STATUS_TRANSITION_MISMATCH", path: data.contract.name, message: "feature status differs from its transition chain" });
    }
    if (!data.plan || typeof data.plan !== "object" || Array.isArray(data.plan) || data.planNote.properties.get("plan_revision") !== data.plan.revision) {
      blockers.push({ code: "PLAN_REVISION_MISMATCH", path: data.planNote.name, message: "plan revision differs from frontmatter" });
    }
    if (
      data.evidenceAnchor?.version !== 1 ||
      data.evidenceAnchor?.event_count !== data.events.length ||
      data.evidenceAnchor?.event_head !== eventHead(data.events, data.evidenceAnchor?.genesis_sha256) ||
      data.contract.properties.get("evidence_event_count") !== data.evidenceAnchor?.event_count ||
      data.contract.properties.get("evidence_chain_head") !== data.evidenceAnchor?.event_head
    ) {
      blockers.push({ code: "EVIDENCE_ANCHOR_MISMATCH", path: data.contract.name, message: "evidence anchor, count, or authoritative head is inconsistent" });
    }
    for (const event of data.executionEvents) {
      if (event?.record_file !== data.execution.name) blockers.push({ code: "EVENT_RECORD_FILE_MISMATCH", path: data.execution.name, field: event?.id, message: "execution event declares the wrong record file" });
    }
    for (const event of data.verificationEvents) {
      if (event?.record_file !== data.verification.name) blockers.push({ code: "EVENT_RECORD_FILE_MISMATCH", path: data.verification.name, field: event?.id, message: "verification event declares the wrong record file" });
    }
    const issued = new Map(data.nonces.map((nonce) => [nonce.id, nonce]));
    const used = new Set();
    for (const nonce of data.nonces) {
      if (!SHA256_PATTERN.test(nonce?.binding_sha256 ?? "") || expectedStoredNonceBinding(data, nonce) !== nonce.binding_sha256) {
        blockers.push({ code: "NONCE_BINDING_MISMATCH", path: data.delivery.name, field: nonce?.id, message: "nonce binding differs from its plan or source event" });
      }
    }
    for (const event of data.events) {
      if (event.kind === "migration") continue;
      const nonce = issued.get(event.helper_nonce);
      if (
        !nonce ||
        used.has(event.helper_nonce) ||
        (event.kind === "void" ? event.voided_purpose !== nonce.purpose : event.kind !== nonce.purpose)
      ) {
        blockers.push({ code: "INVALID_EVENT_NONCE", path: data.delivery.name, field: event.id, message: "event nonce is missing, reused, or mismatched" });
      }
      used.add(event.helper_nonce);
    }
    if (data.nonces.filter((nonce) => !used.has(nonce.id)).length > 1) {
      blockers.push({ code: "PARALLEL_NONCES", path: data.delivery.name, message: "serial workflow has multiple active nonces" });
    }
    if (blockers.length > 0) fail("RECORD_INTEGRITY", "feature records failed hash-chain, count, status, revision, or nonce integrity");
  }

  function latestPlannedTransition(data) {
    return [...data.transitions].reverse().find((transition) => transition.to === "planned");
  }

  function assertApprovedPlan(data) {
    const planned = latestPlannedTransition(data);
    if (!planned || planned.plan_sha256 !== currentPlanHash(data)) {
      fail("PLAN_NOT_APPROVED", "the current task plan has no matching planned transition");
    }
  }

  function latestAttempt(events, taskId, planHash = null) {
    return [...events].reverse().find((event) => event.kind === "attempt" && event.task_id === taskId && (planHash === null || event.plan_sha256 === planHash));
  }

  function latestValidation(events, checkId, planHash = null) {
    return [...events].reverse().find((event) => event.kind === "validation" && event.check_id === checkId && (planHash === null || event.plan_sha256 === planHash));
  }

  function hasUnresolvedRepairFailure(data, task, planHash) {
    return data.events.some((event) => {
      if (event.kind !== "repair" || event.task_id !== task.id || event.plan_sha256 !== planHash || event.reported_status === "completed") return false;
      const laterAttempt = data.events.some((candidate) => candidate.sequence > event.sequence && candidate.plan_sha256 === planHash && candidate.kind === "attempt" && candidate.task_id === task.id && candidate.reported_status === "completed");
      const laterChecks = task.check_ids.every((checkId) => data.events.some((candidate) => candidate.sequence > event.sequence && candidate.plan_sha256 === planHash && candidate.kind === "validation" && candidate.check_id === checkId && candidate.reported_result === "pass"));
      return !laterAttempt && !laterChecks;
    });
  }

  function ensureNoActiveNonce(data) {
    if (activeNonces(data).length > 0) fail("ACTIVE_NONCE", "serial-only delivery allows only one issued action at a time");
  }

  async function assertCurrentSource(projectId, featureId, data) {
    if (sha256(canonicalFeatureJson(data.source)) !== data.contract.properties.get("source_slice_sha256")) {
      fail("STORED_SOURCE_DRIFT", "the stored source snapshot does not match its recorded hash");
    }
    const current = await sourceFor(data.workspace, featureId);
    if (current.sliceSha256 !== data.contract.properties.get("source_slice_sha256")) {
      fail("SOURCE_DRIFT", "the extracted feature and acceptance slice changed; a human must refresh it explicitly");
    }
    if (sha256(canonicalFeatureJson(data.constitution)) !== data.contract.properties.get("constitution_snapshot_sha256")) {
      fail("STORED_CONSTITUTION_DRIFT", "the frozen constitution snapshot differs from its recorded hash");
    }
    const currentConstitution = await constitutionFor(data.workspace);
    if (currentConstitution.snapshotSha256 !== data.contract.properties.get("constitution_snapshot_sha256")) {
      fail("CONSTITUTION_DRIFT", "the engineering constitution changed; explicitly re-scope the feature before continuing");
    }
    await requirePlanningReady(projectId);
    return current;
  }

  async function buildReviewPacket(projectId, featureId, nonceId, maximumBytes) {
    const data = await loadFeature(projectId, featureId);
    assertCoreIntegrity(data);
    await assertCurrentSource(projectId, featureId, data);
    const governance = validateLoadedGovernance(data);
    const planProblems = collectPlanProblems(data.plan, { source: data.source, budgets: governance.budgets, route: governance.route, constitution: data.constitution });
    if (planProblems.blockers.length > 0) fail("PLAN_NOT_READY", "the task plan has structural blockers");
    const nonce = data.nonces.find((item) => item.id === nonceId);
    if (!nonce || !["review", "completion-review"].includes(nonce.purpose) || activeNonces(data).length !== 1 || activeNonces(data)[0].id !== nonceId) {
      fail("INVALID_NONCE", "packet requires the one active plan-review or completion-review nonce");
    }
    const planHash = currentPlanHash(data);
    if (nonce.plan_sha256 !== planHash) fail("STALE_NONCE", "the review nonce does not match the current plan surface");
    if (nonce.purpose === "completion-review" && nonce.evidence_head !== data.evidenceAnchor.event_head) fail("STALE_NONCE", "completion-review evidence changed after nonce issuance");
    const body = data.contract.body;
    const boundary = body.indexOf("\n## Feature transitions\n");
    if (boundary === -1) fail("INVALID_NOTE", "feature contract is missing the transition boundary");
    if (nonce.binding_sha256 !== expectedStoredNonceBinding(data, nonce)) fail("STALE_NONCE", "the review nonce binding is no longer current");
    const referencedRuleIds = new Set(data.tasks.flatMap((task) => task.constitution_rule_ids));
    const withoutHash = outputEnvelope(nonce.purpose === "review" ? "feature-plan-review-packet" : "feature-completion-review-packet", projectId, featureId, {
      untrusted_content: true,
      external_transmission_requires_user_consent: true,
      selector_version: 1,
      helper_nonce: nonceId,
      review_phase: nonce.purpose === "review" ? "plan" : "completion",
      source_slice_sha256: data.contract.properties.get("source_slice_sha256"),
      constitution_snapshot_sha256: data.contract.properties.get("constitution_snapshot_sha256"),
      tasks_set_sha256: data.taskManifest.tasks_set_sha256,
      plan_sha256: planHash,
      route: governance.route,
      contract_plan_surface: normalizeFeatureText(body.slice(0, boundary)),
      exact_source: data.source,
      exact_constitution_rules: data.constitution.rules.filter((rule) => referencedRuleIds.has(rule.id)),
      exact_tasks: data.tasks,
      implementation_plan: data.implementationPlan,
      evidence_head: data.evidenceAnchor.event_head,
      evidence: nonce.purpose === "completion-review"
        ? data.events
        : data.events.filter((event) => event.kind === "review"),
      complete: true,
    });
    const packet = { ...withoutHash, packet_sha256: sha256(canonicalFeatureJson(withoutHash)) };
    if (jsonBytes(packet) + 1 > maximumBytes) fail("OUTPUT_LIMIT", "the exact review packet exceeds max_bytes; decompose the task set instead of truncating or summarizing it");
    return packet;
  }

  function nextTypeId(events, kind) {
    const prefix = { review: "REV", "completion-review": "CRV", attempt: "ATT", validation: "VAL", repair: "REP", void: "VOID", migration: "MIG" }[kind];
    const count = events.filter((event) => event.kind === kind).length + 1;
    return `${prefix}-${String(count).padStart(3, "0")}`;
  }

  function appendDeliveryEvent(data, payload) {
    if (data.events.length >= FEATURE_WORK_LIMITS.maxEvents) fail("EVENT_LIMIT", "feature delivery reached its event limit");
    const recordFile = ["attempt", "migration", "repair", "void"].includes(payload.kind)
      ? data.execution.name
      : data.verification.name;
    const event = appendChained(data.events, {
      id: nextTypeId(data.events, payload.kind),
      sequence: data.events.length + 1,
      record_file: recordFile,
      ...payload,
    }, data.evidenceAnchor.genesis_sha256);
    return [...data.events, event];
  }

  function partitionEvents(data, events) {
    return {
      executionEvents: events.filter((event) => event.record_file === data.execution.name),
      verificationEvents: events.filter((event) => event.record_file === data.verification.name),
    };
  }

  function evidenceAnchorFor(data, events) {
    return {
      ...data.evidenceAnchor,
      event_count: events.length,
      event_head: eventHead(events, data.evidenceAnchor.genesis_sha256),
    };
  }

  function updatePlanText(data, implementationPlan) {
    let text = replaceNamedJson(data.planNote.text, "brain-implementation-plan", implementationPlan, data.planNote.name);
    return updateFrontmatter(text, {
      plan_revision: implementationPlan.revision,
    }, data.planNote.name);
  }

  function updateExecutionText(data, { nonces = data.nonces, events = data.executionEvents } = {}) {
    let text = data.execution.text;
    text = replaceNamedJson(text, "brain-issued-nonces", nonces, data.execution.name);
    text = replaceNamedJson(text, "brain-execution-events", events, data.execution.name);
    return updateFrontmatter(text, {
      issued_nonce_count: nonces.length,
      nonce_chain_head: eventHead(nonces),
      execution_event_count: events.length,
    }, data.execution.name);
  }

  function updateVerificationText(data, events) {
    let text = replaceNamedJson(data.verification.text, "brain-verification-events", events, data.verification.name);
    return updateFrontmatter(text, { verification_event_count: events.length }, data.verification.name);
  }

  function updateMaintenanceText(data, maintenance) {
    return replaceNamedJson(data.maintenanceNote.text, "brain-feature-maintenance", maintenance, data.maintenanceNote.name);
  }

  function updateContractText(data, {
    status = currentStatus(data),
    transitions = data.transitions,
    source = data.source,
    sourceHashes,
    constitution = data.constitution,
    constitutionHashes,
    taskManifest = data.taskManifest,
    evidenceAnchor = data.evidenceAnchor,
  } = {}) {
    let text = data.contract.text;
    text = replaceNamedJson(text, "brain-feature-source", source, data.contract.name);
    text = replaceNamedJson(text, "brain-feature-constitution", constitution, data.contract.name);
    text = replaceNamedJson(text, "brain-feature-task-manifest", taskManifest, data.contract.name);
    text = replaceNamedJson(text, "brain-feature-transitions", transitions, data.contract.name);
    text = replaceNamedJson(text, "brain-feature-evidence-anchor", evidenceAnchor, data.contract.name);
    return updateFrontmatter(text, {
      feature_status: status,
      source_slice_sha256: sourceHashes?.sliceSha256 ?? data.contract.properties.get("source_slice_sha256"),
      source_spec_sha256: sourceHashes?.specificationSha256 ?? data.contract.properties.get("source_spec_sha256"),
      constitution_snapshot_sha256: constitutionHashes?.snapshotSha256 ?? data.contract.properties.get("constitution_snapshot_sha256"),
      constitution_source_sha256: constitutionHashes?.sourceSha256 ?? data.contract.properties.get("constitution_source_sha256"),
      task_count: taskManifest.count,
      tasks_set_sha256: taskManifest.tasks_set_sha256,
      evidence_event_count: evidenceAnchor.event_count,
      evidence_chain_head: evidenceAnchor.event_head,
      transition_count: transitions.length,
      transition_chain_head: eventHead(transitions),
    }, data.contract.name);
  }

  return Object.freeze({
    async start({ projectId, featureId, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      const settings = validateFeatureStartInput(input);
      await requirePlanningReady(projectId);
      const workspace = await openWorkspace(projectId);
      const source = await sourceFor(workspace, featureId);
      const constitution = await constitutionFor(workspace);
      const names = featureNames(featureId);
      const existingContract = await readWorkspaceFile(workspace, names.contract, { optional: true });
      const existingRecords = await Promise.all([
        names.legacyDelivery,
        names.plan,
        names.execution,
        names.verification,
        names.maintenance,
      ].map((name) => readWorkspaceFile(workspace, name, { optional: true })));
      if (existingContract || existingRecords.some(Boolean)) fail("CREATE_CONFLICT", "feature contract or feature phase record already exists");
      const createdAt = clock().toISOString();
      const taskManifest = buildTaskManifest(featureId, []);
      const genesisSha256 = sha256(canonicalFeatureJson({
        kind: "feature-evidence-genesis",
        feature_id: featureId,
        source_slice_sha256: source.sliceSha256,
        constitution_snapshot_sha256: constitution.snapshotSha256,
        created_at: createdAt,
      }));
      const evidenceAnchor = { version: 1, genesis_sha256: genesisSha256, event_count: 0, event_head: genesisSha256 };
      let contractBody = await readTemplate("contract");
      const contractReplacements = new Map([
        ["{{FEATURE_ID}}", featureId],
        ["{{FEATURE_NAME}}", source.featureName],
        ["{{SOURCE_JSON}}", JSON.stringify(source.snapshot, null, 2)],
        ["{{CONSTITUTION_JSON}}", JSON.stringify(constitution.snapshot, null, 2)],
        ["{{TASK_MANIFEST_JSON}}", JSON.stringify(taskManifest, null, 2)],
        ["{{SCOPE_JSON}}", JSON.stringify(settings.scope_flags, null, 2)],
        ["{{ROUTE_JSON}}", JSON.stringify(settings.route, null, 2)],
        ["{{BUDGETS_JSON}}", JSON.stringify(settings.budgets, null, 2)],
        ["{{CONTRACT_JSON}}", JSON.stringify(settings.contract, null, 2)],
        ["{{CODE_ANCHORS_JSON}}", JSON.stringify(settings.code_anchors, null, 2)],
        ["{{DECISION_REFS_JSON}}", JSON.stringify(settings.decision_refs, null, 2)],
        ["{{ASSUMPTIONS_JSON}}", JSON.stringify(settings.assumptions, null, 2)],
        ["{{OPEN_QUESTIONS_JSON}}", JSON.stringify(settings.open_questions, null, 2)],
        ["{{TRANSITIONS_JSON}}", "[]"],
        ["{{EVIDENCE_ANCHOR_JSON}}", JSON.stringify(evidenceAnchor, null, 2)],
      ]);
      contractBody = renderTemplateOnce(contractBody, contractReplacements, TEMPLATE_FILES.contract);
      let planBody = await readTemplate("plan");
      planBody = renderTemplateOnce(planBody, new Map([
        ["{{FEATURE_ID}}", featureId],
        ["{{CONTRACT_NOTE}}", `40 ${featureId} Contract`],
        ["{{PLAN_JSON}}", JSON.stringify(emptyImplementationPlan(), null, 2)],
      ]), TEMPLATE_FILES.plan);
      let executionBody = await readTemplate("execution");
      executionBody = renderTemplateOnce(executionBody, new Map([
        ["{{FEATURE_ID}}", featureId],
        ["{{NONCES_JSON}}", "[]"],
        ["{{EVENTS_JSON}}", "[]"],
      ]), TEMPLATE_FILES.execution);
      let verificationBody = await readTemplate("verification");
      verificationBody = renderTemplateOnce(verificationBody, new Map([
        ["{{FEATURE_ID}}", featureId],
        ["{{EVENTS_JSON}}", "[]"],
      ]), TEMPLATE_FILES.verification);
      let maintenanceBody = await readTemplate("maintenance");
      maintenanceBody = renderTemplateOnce(maintenanceBody, new Map([
        ["{{FEATURE_ID}}", featureId],
        ["{{MAINTENANCE_JSON}}", "null"],
      ]), TEMPLATE_FILES.maintenance);
      const contractText = `${renderHeader([
        `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-contract`)}`,
        "kind: planning-proposal",
        "scope: feature",
        `project: ${yamlQuote(projectId)}`,
        `feature: ${yamlQuote(featureId)}`,
        "record_layout_version: 2",
        "feature_status: proposed",
        `status_decided_by: ${yamlQuote("helper-initialization")}`,
        `created_at: ${yamlQuote(createdAt)}`,
        `source_slice_sha256: ${source.sliceSha256}`,
        `source_spec_sha256: ${source.specificationSha256}`,
        `constitution_snapshot_sha256: ${constitution.snapshotSha256}`,
        `constitution_source_sha256: ${constitution.sourceSha256}`,
        "task_count: 0",
        `tasks_set_sha256: ${taskManifest.tasks_set_sha256}`,
        "evidence_event_count: 0",
        `evidence_chain_head: ${genesisSha256}`,
        "transition_count: 0",
        "transition_chain_head: null",
      ])}${contractBody}`;
      const planText = `${renderHeader([
        `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-implementation-plan`)}`,
        "kind: planning-proposal",
        "scope: feature",
        `project: ${yamlQuote(projectId)}`,
        `feature: ${yamlQuote(featureId)}`,
        `created_at: ${yamlQuote(createdAt)}`,
        "plan_revision: 0",
      ])}${planBody}`;
      const executionText = `${renderHeader([
        `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-execution`)}`,
        "kind: planning-proposal",
        "scope: feature",
        `project: ${yamlQuote(projectId)}`,
        `feature: ${yamlQuote(featureId)}`,
        `created_at: ${yamlQuote(createdAt)}`,
        "issued_nonce_count: 0",
        "nonce_chain_head: null",
        "execution_event_count: 0",
      ])}${executionBody}`;
      const verificationText = `${renderHeader([
        `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-verification`)}`,
        "kind: planning-proposal",
        "scope: feature",
        `project: ${yamlQuote(projectId)}`,
        `feature: ${yamlQuote(featureId)}`,
        `created_at: ${yamlQuote(createdAt)}`,
        "verification_event_count: 0",
      ])}${verificationBody}`;
      const maintenanceText = `${renderHeader([
        `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-maintenance`)}`,
        "kind: planning-proposal",
        "scope: feature",
        `project: ${yamlQuote(projectId)}`,
        `feature: ${yamlQuote(featureId)}`,
        `created_at: ${yamlQuote(createdAt)}`,
      ])}${maintenanceBody}`;

      return withFeatureLock(workspace, featureId, async () => {
        const created = [];
        try {
          let ledger = await readWorkspaceFile(workspace, names.ledger, { optional: true });
          if (!ledger) {
            let ledgerBody = await readTemplate("ledger");
            ledgerBody = renderTemplateOnce(ledgerBody, new Map([
              ["{{PROJECT_ID}}", projectId],
              ["{{DECISIONS_JSON}}", "[]"],
            ]), TEMPLATE_FILES.ledger);
            const ledgerText = `${renderHeader([
              `id: ${yamlQuote(`${projectId}-decision-ledger`)}`,
              "kind: planning-proposal",
              "scope: project",
              `project: ${yamlQuote(projectId)}`,
              `created_at: ${yamlQuote(createdAt)}`,
              "decision_count: 0",
              "decision_chain_head: null",
            ])}${ledgerBody}`;
            try {
              await writeFile(resolve(workspace, names.ledger), ledgerText, { encoding: "utf8", flag: "wx" });
              created.push(names.ledger);
            } catch (error) {
              if (error?.code !== "EEXIST") throw error;
              ledger = await readWorkspaceFile(workspace, names.ledger);
            }
          }
          ledger = ledger ?? await readWorkspaceFile(workspace, names.ledger);
          if (ledger.properties.get("project") !== projectId) fail("INVALID_NOTE", "project decision ledger identity does not match its workspace");
          const existingDecisions = extractNamedJson(ledger.body, "brain-project-decisions", ledger.name);
          const ledgerBlockers = [];
          validateChain(existingDecisions, {
            count: ledger.properties.get("decision_count"),
            head: ledger.properties.get("decision_chain_head"),
            label: ledger.name,
            idPrefix: "PDEC",
            blockers: ledgerBlockers,
          });
          if (ledgerBlockers.length > 0) fail("RECORD_INTEGRITY", "project decision ledger failed hash-chain or count integrity");
          for (const [name, text] of [
            [names.plan, planText],
            [names.execution, executionText],
            [names.verification, verificationText],
            [names.maintenance, maintenanceText],
            [names.contract, contractText],
          ]) {
            await writeFile(resolve(workspace, name), text, { encoding: "utf8", flag: "wx" });
            created.push(name);
          }
          return outputEnvelope("feature-workspace-created", projectId, featureId, {
            feature_status: "proposed",
            route: settings.route.selected,
            source_slice_sha256: source.sliceSha256,
            files: [names.ledger, names.contract, names.plan, names.execution, names.verification, names.maintenance],
          });
        } catch (error) {
          for (const name of created.filter((name) => name !== names.ledger).reverse()) {
            await rm(resolve(workspace, name), { force: true }).catch(() => {});
          }
          throw error;
        }
      });
    },

    async migrateLegacy({ projectId, featureId, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      exactKeys(input, ["actor", "actor_type", "confirmation", "task_constitution_rules"], "legacy migration input");
      const actor = validateActor(input.actor, input.actor_type);
      if (actor.actor_type !== "human" || input.confirmation !== "migrate-feature-record-layout") fail("HUMAN_GATE", "legacy record migration requires the human confirmation token");
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const names = featureNames(featureId);
        const contract = await readWorkspaceFile(workspace, names.contract);
        if (contract.properties.get("record_layout_version") === 2) {
          const checked = await loadFeature(projectId, featureId);
          assertCoreIntegrity(checked);
          return outputEnvelope("feature-layout-migrated", projectId, featureId, { migrated: false, already_current: true, legacy_retained: names.legacyDelivery });
        }
        const legacy = await readWorkspaceFile(workspace, names.legacyDelivery);
        if (contract.properties.get("project") !== projectId || contract.properties.get("feature") !== featureId || legacy.properties.get("project") !== projectId || legacy.properties.get("feature") !== featureId) fail("INVALID_NOTE", "legacy feature identity is invalid");
        const status = contract.properties.get("feature_status");
        if (!["proposed", "blocked"].includes(status)) fail("MIGRATION_STATE_UNSAFE", "only proposed or blocked legacy features may migrate automatically; completed or in-flight history stays immutable until a dedicated audited migration is available");
        const transitions = extractNamedJson(contract.body, "brain-feature-transitions", contract.name);
        const legacyPlan = extractNamedJson(legacy.body, "brain-task-plan", legacy.name);
        const nonces = extractNamedJson(legacy.body, "brain-issued-nonces", legacy.name);
        const events = extractNamedJson(legacy.body, "brain-delivery-events", legacy.name);
        const integrity = [];
        validateChain(transitions, {
          count: contract.properties.get("transition_count"),
          head: contract.properties.get("transition_chain_head"),
          label: contract.name,
          idPrefix: "TRN",
          blockers: integrity,
        });
        validateChain(nonces, {
          count: legacy.properties.get("issued_nonce_count"),
          head: legacy.properties.get("nonce_chain_head"),
          label: `${legacy.name} nonces`,
          blockers: integrity,
        });
        validateChain(events, {
          count: legacy.properties.get("delivery_event_count"),
          head: legacy.properties.get("delivery_chain_head"),
          label: `${legacy.name} events`,
          blockers: integrity,
        });
        if (integrity.length > 0 || nonces.length > 0 || events.length > 0) fail("MIGRATION_STATE_UNSAFE", "legacy migration requires intact records with no issued nonces or delivery events; history is never reserialized or silently weakened");
        const source = await sourceFor(workspace, featureId);
        const constitution = await constitutionFor(workspace);
        const mappings = input.task_constitution_rules;
        if (!Array.isArray(mappings) || mappings.length !== legacyPlan.tasks.length) fail("INVALID_MIGRATION", "task_constitution_rules must map every legacy task exactly once");
        const mappingByTask = new Map();
        for (const [index, mapping] of mappings.entries()) {
          exactKeys(mapping, ["constitution_rule_ids", "task_id"], `task_constitution_rules[${index}]`);
          if (!TASK_ID_PATTERN.test(mapping.task_id ?? "") || mappingByTask.has(mapping.task_id)) fail("INVALID_MIGRATION", "task_constitution_rules contains an invalid or duplicate task id");
          mappingByTask.set(mapping.task_id, idArray(mapping.constitution_rule_ids, `${mapping.task_id}.constitution_rule_ids`, CONSTITUTION_RULE_ID_PATTERN, { allowEmpty: false }));
        }
        const tasks = legacyPlan.tasks.map((task) => ({ ...taskFromLegacyPlan(task), constitution_rule_ids: mappingByTask.get(task.id) ?? [] }));
        const governance = {
          budgets: validateBudgets(extractNamedJson(contract.body, "brain-feature-budgets", contract.name), deriveRoute(extractNamedJson(contract.body, "brain-feature-route", contract.name).preferred, validateScopeFlags(extractNamedJson(contract.body, "brain-feature-scope", contract.name))).selected),
          route: deriveRoute(extractNamedJson(contract.body, "brain-feature-route", contract.name).preferred, validateScopeFlags(extractNamedJson(contract.body, "brain-feature-scope", contract.name))),
        };
        if (tasks.length > 0) {
          const taskProblems = collectTaskProblems(tasks, { source: source.snapshot, constitution: constitution.snapshot, budgets: governance.budgets, route: governance.route });
          if (taskProblems.blockers.length > 0) fail("INVALID_MIGRATION", taskProblems.blockers[0].message);
        }
        const taskManifest = buildTaskManifest(featureId, tasks);
        const implementationPlan = implementationFromLegacyPlan(legacyPlan);
        const combinedPlan = composePlanView(tasks, implementationPlan);
        const createdAt = contract.properties.get("created_at");
        if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) fail("INVALID_NOTE", "legacy contract created_at is invalid");

        let contractText = contract.text;
        const scopeMarker = "\n## Scope classification\n";
        if (contractText.split(scopeMarker).length !== 2) fail("INVALID_NOTE", "legacy contract scope boundary is ambiguous");
        const governanceBlocks = `\n## Frozen engineering constitution\n\nTasks resolve exact CONST-NNN clauses from this frozen snapshot.\n\n\`\`\`json brain-feature-constitution\n${JSON.stringify(constitution.snapshot, null, 2)}\n\`\`\`\n\n## Task manifest\n\n\`\`\`json brain-feature-task-manifest\n${JSON.stringify(taskManifest, null, 2)}\n\`\`\`\n`;
        contractText = contractText.replace(scopeMarker, `${governanceBlocks}${scopeMarker}`);
        contractText = `${contractText.trimEnd()}\n\n## Evidence anchor\n\n\`\`\`json brain-feature-evidence-anchor\n{}\n\`\`\`\n`;
        contractText = addFrontmatterProperties(contractText, {
          record_layout_version: 2,
          constitution_snapshot_sha256: constitution.snapshotSha256,
          constitution_source_sha256: constitution.sourceSha256,
          task_count: taskManifest.count,
          tasks_set_sha256: taskManifest.tasks_set_sha256,
          evidence_event_count: 1,
          evidence_chain_head: null,
          migrated_from_sha256: sha256(legacy.bytes),
        }, contract.name);
        const legacyPlanSha256 = contractPlanHash(contract.text, legacyPlan);
        const migratedPlanSha256 = contractPlanHash(contractText, combinedPlan);
        const genesisSha256 = sha256(canonicalFeatureJson({
          kind: "feature-evidence-genesis",
          feature_id: featureId,
          source_slice_sha256: source.sliceSha256,
          constitution_snapshot_sha256: constitution.snapshotSha256,
          created_at: createdAt,
        }));
        const migrationEvent = appendChained([], {
          id: "MIG-001",
          sequence: 1,
          record_file: names.execution,
          kind: "migration",
          helper_nonce: null,
          plan_sha256: migratedPlanSha256,
          recorded_at: createdAt,
          actor: actor.actor,
          actor_type: actor.actor_type,
          legacy_delivery_sha256: sha256(legacy.bytes),
          legacy_plan_sha256: legacyPlanSha256,
          migrated_plan_sha256: migratedPlanSha256,
          task_mapping: taskManifest.tasks,
          confirmation: input.confirmation,
          self_reported: true,
        }, genesisSha256);
        const evidenceAnchor = { version: 1, genesis_sha256: genesisSha256, event_count: 1, event_head: migrationEvent.record_sha256 };
        contractText = replaceNamedJson(contractText, "brain-feature-evidence-anchor", evidenceAnchor, contract.name);
        contractText = updateFrontmatter(contractText, { evidence_chain_head: evidenceAnchor.event_head }, contract.name);

        let planBody = await readTemplate("plan");
        planBody = renderTemplateOnce(planBody, new Map([
          ["{{FEATURE_ID}}", featureId],
          ["{{CONTRACT_NOTE}}", `40 ${featureId} Contract`],
          ["{{PLAN_JSON}}", JSON.stringify(implementationPlan, null, 2)],
        ]), TEMPLATE_FILES.plan);
        const planText = `${renderHeader([
          `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-implementation-plan`)}`,
          "kind: planning-proposal",
          "scope: feature",
          `project: ${yamlQuote(projectId)}`,
          `feature: ${yamlQuote(featureId)}`,
          `created_at: ${yamlQuote(createdAt)}`,
          `plan_revision: ${implementationPlan.revision}`,
        ])}${planBody}`;
        let executionBody = await readTemplate("execution");
        executionBody = renderTemplateOnce(executionBody, new Map([
          ["{{FEATURE_ID}}", featureId],
          ["{{NONCES_JSON}}", "[]"],
          ["{{EVENTS_JSON}}", JSON.stringify([migrationEvent], null, 2)],
        ]), TEMPLATE_FILES.execution);
        const executionText = `${renderHeader([
          `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-execution`)}`,
          "kind: planning-proposal",
          "scope: feature",
          `project: ${yamlQuote(projectId)}`,
          `feature: ${yamlQuote(featureId)}`,
          `created_at: ${yamlQuote(createdAt)}`,
          "issued_nonce_count: 0",
          "nonce_chain_head: null",
          "execution_event_count: 1",
        ])}${executionBody}`;
        let verificationBody = await readTemplate("verification");
        verificationBody = renderTemplateOnce(verificationBody, new Map([["{{FEATURE_ID}}", featureId], ["{{EVENTS_JSON}}", "[]"]]), TEMPLATE_FILES.verification);
        const verificationText = `${renderHeader([
          `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-verification`)}`,
          "kind: planning-proposal",
          "scope: feature",
          `project: ${yamlQuote(projectId)}`,
          `feature: ${yamlQuote(featureId)}`,
          `created_at: ${yamlQuote(createdAt)}`,
          "verification_event_count: 0",
        ])}${verificationBody}`;
        let maintenanceBody = await readTemplate("maintenance");
        const legacyMaintenance = extractNamedJson(contract.body, "brain-feature-maintenance", contract.name);
        maintenanceBody = renderTemplateOnce(maintenanceBody, new Map([["{{FEATURE_ID}}", featureId], ["{{MAINTENANCE_JSON}}", JSON.stringify(legacyMaintenance, null, 2)]]), TEMPLATE_FILES.maintenance);
        const maintenanceText = `${renderHeader([
          `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-maintenance`)}`,
          "kind: planning-proposal",
          "scope: feature",
          `project: ${yamlQuote(projectId)}`,
          `feature: ${yamlQuote(featureId)}`,
          `created_at: ${yamlQuote(createdAt)}`,
        ])}${maintenanceBody}`;

        const targets = new Map([
          [names.plan, planText],
          [names.execution, executionText],
          [names.verification, verificationText],
          [names.maintenance, maintenanceText],
        ]);
        for (const task of tasks) {
          let body = await readTemplate("task");
          body = renderTemplateOnce(body, new Map([["{{FEATURE_ID}}", featureId], ["{{TASK_ID}}", task.id], ["{{CONTRACT_NOTE}}", `40 ${featureId} Contract`], ["{{PLAN_NOTE}}", `46 ${featureId} Implementation Plan`], ["{{TASK_JSON}}", JSON.stringify(task, null, 2)]]), TEMPLATE_FILES.task);
          targets.set(taskNoteName(featureId, task.id), `${renderHeader([
            `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-${task.id.toLowerCase()}`)}`,
            "kind: planning-proposal",
            "scope: task",
            `project: ${yamlQuote(projectId)}`,
            `feature: ${yamlQuote(featureId)}`,
            `task: ${yamlQuote(task.id)}`,
            `created_at: ${yamlQuote(createdAt)}`,
            `recorded_by: ${yamlQuote(actor.actor)}`,
            `recorded_by_type: ${yamlQuote(actor.actor_type)}`,
            `task_payload_sha256: ${taskPayloadSha256(task)}`,
          ])}${body}`);
        }
        for (const [name, expected] of targets) {
          const existing = await readWorkspacePayload(workspace, name, { optional: true });
          if (existing && existing.text !== expected) fail("MIGRATION_COLLISION", `${name} already exists with foreign or partial content`);
        }
        const created = [];
        try {
          for (const [name, expected] of targets) {
            if (await readWorkspacePayload(workspace, name, { optional: true })) continue;
            await writeFile(resolve(workspace, name), expected, { encoding: "utf8", flag: "wx" });
            created.push(name);
          }
          await rewrite(contract.path, contract.text, contractText, contract.name);
        } catch (error) {
          for (const name of created.reverse()) await rm(resolve(workspace, name), { force: true }).catch(() => {});
          throw error;
        }
        const migrated = await loadFeature(projectId, featureId);
        assertCoreIntegrity(migrated);
        return outputEnvelope("feature-layout-migrated", projectId, featureId, {
          migrated: true,
          already_current: false,
          legacy_retained: names.legacyDelivery,
          legacy_delivery_sha256: sha256(legacy.bytes),
          task_count: tasks.length,
          plan_revision: implementationPlan.revision,
        });
      });
    },

    async setTasks({ projectId, featureId, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      exactKeys(input, ["actor", "actor_type", "tasks"], "task-set input");
      const actor = validateActor(input.actor, input.actor_type);
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const data = await loadFeature(projectId, featureId);
        assertCoreIntegrity(data);
        await assertCurrentSource(projectId, featureId, data);
        const governance = validateLoadedGovernance(data);
        if (!["proposed", "blocked"].includes(currentStatus(data))) fail("INVALID_TRANSITION", "tasks can be recorded only while proposed or blocked");
        ensureNoActiveNonce(data);
        if (data.taskManifest.count !== 0 || data.tasks.length !== 0) fail("TASKS_ALREADY_RECORDED", "full task notes are immutable once recorded; abandon and replace the feature to change their meaning");
        if (data.implementationPlan.revision !== 0 || data.events.some((event) => event.kind !== "migration") || data.nonces.length !== 0) fail("TASK_PHASE_CLOSED", "tasks must be recorded before implementation planning or non-migration evidence");
        const tasks = input.tasks.map((task) => canonicalTaskPayload(task));
        const problems = collectTaskProblems(tasks, {
          source: data.source,
          constitution: data.constitution,
          budgets: governance.budgets,
          route: governance.route,
        });
        if (problems.blockers.length > 0) fail("INVALID_TASK_SET", problems.blockers[0].message);
        const manifest = buildTaskManifest(featureId, tasks);
        const created = [];
        try {
          for (const task of tasks) {
            const name = taskNoteName(featureId, task.id);
            let body = await readTemplate("task");
            body = renderTemplateOnce(body, new Map([
              ["{{FEATURE_ID}}", featureId],
              ["{{TASK_ID}}", task.id],
              ["{{CONTRACT_NOTE}}", `40 ${featureId} Contract`],
              ["{{PLAN_NOTE}}", `46 ${featureId} Implementation Plan`],
              ["{{TASK_JSON}}", JSON.stringify(task, null, 2)],
            ]), TEMPLATE_FILES.task);
            const content = `${renderHeader([
              `id: ${yamlQuote(`${projectId}-${featureId.toLowerCase()}-${task.id.toLowerCase()}`)}`,
              "kind: planning-proposal",
              "scope: task",
              `project: ${yamlQuote(projectId)}`,
              `feature: ${yamlQuote(featureId)}`,
              `task: ${yamlQuote(task.id)}`,
              `created_at: ${yamlQuote(clock().toISOString())}`,
              `recorded_by: ${yamlQuote(actor.actor)}`,
              `recorded_by_type: ${yamlQuote(actor.actor_type)}`,
              `task_payload_sha256: ${taskPayloadSha256(task)}`,
            ])}${body}`;
            await writeFile(resolve(workspace, name), content, { encoding: "utf8", flag: "wx" });
            created.push(name);
          }
          const updatedContract = updateContractText(data, { taskManifest: manifest });
          await rewrite(data.contract.path, data.contract.text, updatedContract, data.contract.name);
        } catch (error) {
          for (const name of created.reverse()) await rm(resolve(workspace, name), { force: true }).catch(() => {});
          throw error;
        }
        return outputEnvelope("feature-tasks-recorded", projectId, featureId, {
          task_count: manifest.count,
          tasks_set_sha256: manifest.tasks_set_sha256,
          task_files: manifest.tasks.map((task) => task.note),
          warning_count: problems.warnings.length,
          warnings: problems.warnings,
        });
      });
    },

    async setPlan({ projectId, featureId, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      exactKeys(input, ["actor", "actor_type", "checks", "task_execution", "task_order"], "implementation plan input");
      const actor = validateActor(input.actor, input.actor_type);
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const data = await loadFeature(projectId, featureId);
        assertCoreIntegrity(data);
        await assertCurrentSource(projectId, featureId, data);
        const governance = validateLoadedGovernance(data);
        const status = currentStatus(data);
        if (!["proposed", "blocked"].includes(status)) fail("INVALID_TRANSITION", "the implementation plan can be revised only while proposed or blocked");
        ensureNoActiveNonce(data);
        if (data.tasks.length === 0) fail("TASKS_REQUIRED", "record full task notes before the implementation plan");
        const taskOrder = idArray(input.task_order, "task_order", TASK_ID_PATTERN, { allowEmpty: false });
        const expectedTaskIds = data.tasks.map((task) => task.id).sort(compareText);
        if ([...taskOrder].sort(compareText).join("\0") !== expectedTaskIds.join("\0")) fail("INVALID_TASK_ORDER", "task_order must contain every task exactly once");
        if (!Array.isArray(input.task_execution) || input.task_execution.length !== data.tasks.length) fail("INVALID_TASK_EXECUTION", "task_execution must contain one exact entry per task");
        const executionIds = new Set();
        const taskExecution = input.task_execution.map((entry, index) => {
          exactKeys(entry, ["check_ids", "steps", "task_id"], `task_execution[${index}]`);
          if (!TASK_ID_PATTERN.test(entry.task_id ?? "") || !expectedTaskIds.includes(entry.task_id) || executionIds.has(entry.task_id)) fail("INVALID_TASK_EXECUTION", "task_execution task IDs must be unique current task IDs");
          executionIds.add(entry.task_id);
          return {
            task_id: entry.task_id,
            steps: textArray(entry.steps, `${entry.task_id}.steps`, { allowEmpty: false }),
            check_ids: idArray(entry.check_ids, `${entry.task_id}.check_ids`, CHECK_ID_PATTERN, { allowEmpty: false }),
          };
        });
        if (taskExecution.map((entry) => entry.task_id).join("\0") !== taskOrder.join("\0")) fail("INVALID_TASK_EXECUTION", "task_execution must use the same topological order as task_order");
        const implementationPlan = {
          revision: data.implementationPlan.revision + 1,
          recorded_at: clock().toISOString(),
          recorded_by: actor.actor,
          recorded_by_type: actor.actor_type,
          task_order: taskOrder,
          task_execution: taskExecution,
          checks: input.checks,
        };
        const plan = composePlanView(data.tasks, implementationPlan);
        const problems = collectPlanProblems(plan, {
          source: data.source,
          budgets: governance.budgets,
          route: governance.route,
          constitution: data.constitution,
        });
        if (problems.blockers.length > 0) fail("INVALID_IMPLEMENTATION_PLAN", problems.blockers[0].message);
        for (const nonce of data.nonces.filter((item) => ["attempt", "validation"].includes(item.purpose))) {
          const snapshot = planBindingSnapshot(plan, nonce.purpose, nonce.binding_id);
          if (!snapshot || sha256(canonicalFeatureJson(snapshot)) !== nonce.binding_sha256) {
            fail("HISTORICAL_REFERENCE", "a revised implementation plan cannot remove or redefine a task/check already bound to evidence");
          }
        }
        const updated = updatePlanText(data, implementationPlan);
        await rewrite(data.planNote.path, data.planNote.text, updated, data.planNote.name);
        return outputEnvelope("feature-plan-recorded", projectId, featureId, {
          plan_revision: implementationPlan.revision,
          plan_sha256: contractPlanHash(data.contract.text, plan),
          warning_count: problems.warnings.length,
          warnings: problems.warnings,
        });
      });
    },

    async issue({ projectId, featureId, purpose, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      if (!["attempt", "completion-review", "repair", "review", "validation"].includes(purpose)) fail("INVALID_INPUT", "purpose is invalid");
      exactKeys(input, ["actor", "actor_type", "binding_id"], "nonce input");
      const actor = validateActor(input.actor, input.actor_type);
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const data = await loadFeature(projectId, featureId);
        assertCoreIntegrity(data);
        await assertCurrentSource(projectId, featureId, data);
        const governance = validateLoadedGovernance(data);
        ensureNoActiveNonce(data);
        if (data.events.length >= FEATURE_WORK_LIMITS.maxEvents) fail("EVENT_LIMIT", "feature delivery reached its event limit");
        const status = currentStatus(data);
        const planProblems = collectPlanProblems(data.plan, { source: data.source, budgets: governance.budgets, route: governance.route, constitution: data.constitution });
        if (planProblems.blockers.length > 0) fail("PLAN_NOT_READY", "the task plan has structural blockers");
        const actionPlanHash = currentPlanHash(data);
        if (purpose === "review") {
          if (!["proposed", "blocked"].includes(status) || input.binding_id !== null) {
            fail("INVALID_NONCE", "review nonce requires proposed or blocked status and a null binding_id");
          }
          if (data.events.filter((event) => event.kind === "review").length >= FEATURE_WORK_LIMITS.maxReviews) {
            fail("REVIEW_LIMIT", "feature reached its bounded plan-review limit");
          }
        } else if (purpose === "completion-review") {
          if (status !== "in-review" || input.binding_id !== null) fail("INVALID_NONCE", "completion-review requires in-review status and a null binding_id");
          if (data.events.filter((event) => event.kind === "completion-review").length >= FEATURE_WORK_LIMITS.maxReviews) fail("REVIEW_LIMIT", "feature reached its bounded completion-review limit");
          if (data.plan.tasks.some((task) => latestAttempt(data.events, task.id, actionPlanHash)?.reported_status !== "completed")) fail("DELIVERY_RECORD_INCOMPLETE", "every task needs a completed attempt report before completion review");
          if (data.plan.checks.some((check) => latestValidation(data.events, check.id, actionPlanHash)?.reported_result !== "pass")) fail("VALIDATION_RECORD_INCOMPLETE", "every check needs a passing validation report before completion review");
        } else {
          if (status !== "in-delivery") fail("INVALID_TRANSITION", "delivery actions require in-delivery status");
          assertApprovedPlan(data);
          if (purpose === "attempt") {
            if (!TASK_ID_PATTERN.test(input.binding_id ?? "")) fail("INVALID_NONCE", "attempt binding_id must be a task id");
            const task = data.plan.tasks.find((item) => item.id === input.binding_id);
            if (!task) fail("INVALID_NONCE", "attempt task is not present in the current plan");
            for (const dependency of task.depends_on) {
              if (latestAttempt(data.events, dependency, actionPlanHash)?.reported_status !== "completed") {
                fail("DEPENDENCY_NOT_REPORTED_COMPLETE", `task dependency ${dependency} has no completed attempt report`);
              }
            }
            const count = data.events.filter((event) => event.kind === "attempt" && event.task_id === task.id).length;
            if (count >= governance.budgets.max_attempts_per_task) fail("ATTEMPT_CAP", "task reached its bounded attempt count");
          } else if (purpose === "validation") {
            if (!CHECK_ID_PATTERN.test(input.binding_id ?? "")) fail("INVALID_NONCE", "validation binding_id must be a check id");
            if (!data.plan.checks.some((item) => item.id === input.binding_id)) fail("INVALID_NONCE", "validation check is not present in the current plan");
            const tasks = data.plan.tasks.filter((task) => task.check_ids.includes(input.binding_id));
            if (tasks.some((task) => latestAttempt(data.events, task.id, actionPlanHash)?.reported_status !== "completed")) {
              fail("TASK_NOT_REPORTED_COMPLETE", "all tasks assigned to a check need completed attempt reports first");
            }
          } else {
            if (!EVENT_ID_PATTERN.test(input.binding_id ?? "")) fail("INVALID_NONCE", "repair binding_id must be a failed event id");
            const sourceEvent = data.events.find((event) => event.id === input.binding_id);
            const failed = sourceEvent?.kind === "attempt"
              ? ["blocked", "failed"].includes(sourceEvent.reported_status)
              : sourceEvent?.kind === "validation" && ["blocked", "fail"].includes(sourceEvent.reported_result);
            if (!failed) fail("INVALID_NONCE", "repair must bind to a failed or blocked attempt or validation report");
            if (sourceEvent.plan_sha256 !== actionPlanHash) fail("STALE_FAILURE", "repair source does not belong to the current approved plan surface");
            const sourceIndex = data.events.indexOf(sourceEvent);
            const later = data.events.slice(sourceIndex + 1);
            const superseded = sourceEvent.kind === "attempt"
              ? later.some((event) => event.kind === "attempt" && event.task_id === sourceEvent.task_id && event.reported_status === "completed")
              : later.some((event) => event.kind === "validation" && event.check_id === sourceEvent.check_id && event.reported_result === "pass");
            const latestSourceRepair = [...later].reverse().find((event) => event.kind === "repair" && event.source_event_id === sourceEvent.id);
            if (superseded || latestSourceRepair?.reported_status === "completed") {
              fail("FAILURE_SUPERSEDED", "the bound failure already has a later success or completed repair report");
            }
            const candidateTaskIds = sourceEvent.kind === "attempt" ? [sourceEvent.task_id] : sourceEvent.task_ids;
            if (!Array.isArray(candidateTaskIds) || candidateTaskIds.length === 0) fail("INVALID_NONCE", "repair source has no task binding");
            const allAtCap = candidateTaskIds.every((taskId) => data.events.filter((event) => event.kind === "repair" && event.task_id === taskId).length >= governance.budgets.max_repairs_per_task);
            if (allAtCap) fail("REPAIR_CAP", "every task bound to the failure reached its repair count");
          }
        }
        let nonceId = null;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const candidate = nextNonce();
          if (!data.nonces.some((item) => item.id === candidate)) {
            nonceId = candidate;
            break;
          }
        }
        if (!nonceId) fail("NONCE_COLLISION", "could not create a collision-free action nonce");
        const issuedAt = clock();
        const completionBinding = purpose === "completion-review" ? {
          contract_sha256: sha256(normalizeFeatureText(data.contract.body.split("\n## Feature transitions\n")[0])),
          tasks_set_sha256: data.taskManifest.tasks_set_sha256,
          evidence_head: data.evidenceAnchor.event_head,
        } : {};
        const nonce = appendChained(data.nonces, {
          id: nonceId,
          purpose,
          binding_id: input.binding_id,
          binding_sha256: nonceBindingSha256(data, purpose, input.binding_id),
          plan_sha256: actionPlanHash,
          issued_at: issuedAt.toISOString(),
          expires_at: new Date(issuedAt.getTime() + FEATURE_WORK_LIMITS.nonceTtlMs).toISOString(),
          issued_by: actor.actor,
          issued_by_type: actor.actor_type,
          ...completionBinding,
        });
        const nonces = [...data.nonces, nonce];
        const updated = updateExecutionText(data, { nonces });
        await rewrite(data.execution.path, data.execution.text, updated, data.execution.name);
        return outputEnvelope("feature-action-issued", projectId, featureId, {
          purpose,
          binding_id: input.binding_id,
          helper_nonce: nonce.id,
          plan_sha256: nonce.plan_sha256,
        });
      });
    },

    async packet({ projectId, featureId, nonce, maxBytes = FEATURE_WORK_LIMITS.defaultPacketBytes }) {
      if (!Number.isInteger(maxBytes) || maxBytes < FEATURE_WORK_LIMITS.minPacketBytes || maxBytes > FEATURE_WORK_LIMITS.maxPacketBytes) {
        fail("INVALID_INPUT", "max_bytes is outside the bounded packet range");
      }
      if (!NONCE_ID_PATTERN.test(nonce ?? "")) fail("INVALID_NONCE", "nonce must be a helper-issued id");
      return buildReviewPacket(validateProjectId(projectId), validateFeatureId(featureId), nonce, maxBytes);
    },

    async voidNonce({ projectId, featureId, nonce, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      if (!NONCE_ID_PATTERN.test(nonce ?? "")) fail("INVALID_NONCE", "nonce must be a helper-issued id");
      exactKeys(input, ["actor", "actor_type", "confirmation", "reason"], "void input");
      const actor = validateActor(input.actor, input.actor_type);
      if (input.confirmation !== "void-issued-action") fail("INVALID_INPUT", "voiding an action requires its confirmation token");
      const reason = boundedText(input.reason, "reason");
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const data = await loadFeature(projectId, featureId);
        assertCoreIntegrity(data);
        const active = activeNonces(data);
        const issued = data.nonces.find((item) => item.id === nonce);
        if (!issued || active.length !== 1 || active[0].id !== nonce) fail("INVALID_NONCE", "void requires the one active nonce");
        if (issued.issued_by !== actor.actor || issued.issued_by_type !== actor.actor_type) fail("NONCE_ACTOR_MISMATCH", "only the nonce-bound actor may void the issued action");
        const events = appendDeliveryEvent(data, {
          kind: "void",
          helper_nonce: nonce,
          plan_sha256: issued.plan_sha256,
          recorded_at: clock().toISOString(),
          actor: actor.actor,
          actor_type: actor.actor_type,
          voided_purpose: issued.purpose,
          binding_id: issued.binding_id,
          reason,
          confirmation: input.confirmation,
          self_reported: true,
        });
        const { executionEvents } = partitionEvents(data, events);
        const anchor = evidenceAnchorFor(data, events);
        const updatedExecution = updateExecutionText(data, { events: executionEvents });
        const updatedContract = updateContractText(data, { evidenceAnchor: anchor });
        await rewriteMany([
          { path: data.execution.path, original: data.execution.text, updated: updatedExecution, label: data.execution.name },
          { path: data.contract.path, original: data.contract.text, updated: updatedContract, label: data.contract.name },
        ]);
        return outputEnvelope("feature-action-voided", projectId, featureId, {
          event_id: events.at(-1).id,
          helper_nonce: nonce,
          voided_purpose: issued.purpose,
        });
      });
    },

    async record({ projectId, featureId, nonce, kind, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      if (!["attempt", "completion-review", "repair", "review", "validation"].includes(kind)) fail("INVALID_INPUT", "record kind is invalid");
      if (!NONCE_ID_PATTERN.test(nonce ?? "")) fail("INVALID_NONCE", "nonce must be a helper-issued id");
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const data = await loadFeature(projectId, featureId);
        assertCoreIntegrity(data);
        await assertCurrentSource(projectId, featureId, data);
        const governance = validateLoadedGovernance(data);
        const active = activeNonces(data);
        const issued = data.nonces.find((item) => item.id === nonce);
        if (!issued || active.length !== 1 || active[0].id !== nonce || issued.purpose !== kind) {
          fail("INVALID_NONCE", "record requires the one active nonce with the same purpose");
        }
        if (clock().getTime() > Date.parse(issued.expires_at)) fail("EXPIRED_NONCE", "the issued action expired before result recording; void it and issue a fresh action");
        const planHash = currentPlanHash(data);
        if (issued.plan_sha256 !== planHash) fail("STALE_NONCE", "the plan changed after this nonce was issued");
        if (input?.actor !== issued.issued_by || input?.actor_type !== issued.issued_by_type) {
          fail("NONCE_ACTOR_MISMATCH", "record actor must match the actor bound to the issued nonce");
        }
        let payload;
        if (["review", "completion-review"].includes(kind)) {
          if (kind === "completion-review" && currentStatus(data) !== "in-review") fail("INVALID_TRANSITION", "completion review records require in-review status");
          exactKeys(input, ["actor", "actor_type", "critic", "dispositions", "findings", "packet_sha256", "summary", "verdict"], "review record");
          const actor = validateActor(input.actor, input.actor_type);
          const packet = await buildReviewPacket(projectId, featureId, nonce, FEATURE_WORK_LIMITS.maxPacketBytes);
          if (input.packet_sha256 !== packet.packet_sha256) fail("STALE_PACKET", "review packet hash does not match the active packet");
          const critic = boundedText(input.critic, "critic", { maximum: 80 });
          if (!["go", "revise", "stop"].includes(input.verdict)) fail("INVALID_REVIEW", "review verdict is invalid");
          const summary = boundedText(input.summary, "review.summary");
          if (!Array.isArray(input.findings) || input.findings.length > 30) fail("INVALID_REVIEW", "review findings must be bounded");
          const findings = input.findings.map((finding, index) => {
            exactKeys(finding, ["finding", "id", "required_change", "severity"], `findings[${index}]`);
            const expectedId = `F-${String(index + 1).padStart(3, "0")}`;
            if (finding.id !== expectedId || !FINDING_ID_PATTERN.test(finding.id)) fail("INVALID_REVIEW", "finding ids must be dense F-NNN values");
            if (!["critical", "high", "low", "medium"].includes(finding.severity)) fail("INVALID_REVIEW", "finding severity is invalid");
            return {
              id: finding.id,
              severity: finding.severity,
              finding: boundedText(finding.finding, `${finding.id}.finding`),
              required_change: boundedText(finding.required_change, `${finding.id}.required_change`),
            };
          });
          if (!Array.isArray(input.dispositions) || input.dispositions.length !== findings.length) {
            fail("INVALID_REVIEW", "every finding requires one disposition");
          }
          const dispositions = input.dispositions.map((disposition, index) => {
            exactKeys(disposition, ["decided_by", "decision", "evidence", "finding_id", "status"], `dispositions[${index}]`);
            const finding = findings[index];
            if (disposition.finding_id !== finding.id || !["accepted-risk", "resolved"].includes(disposition.status)) {
              fail("INVALID_REVIEW", "dispositions must close findings in matching order");
            }
            if (!["human", "session-agent"].includes(disposition.decided_by)) fail("INVALID_REVIEW", "disposition authority is invalid");
            if (["critical", "high"].includes(finding.severity) && disposition.decided_by !== "human") {
              fail("HUMAN_GATE", "Critical and High findings require a human disposition");
            }
            return {
              finding_id: disposition.finding_id,
              status: disposition.status,
              decided_by: disposition.decided_by,
              decision: boundedText(disposition.decision, `${finding.id}.decision`),
              evidence: boundedText(disposition.evidence, `${finding.id}.evidence`),
            };
          });
          payload = {
            kind,
            helper_nonce: nonce,
            plan_sha256: planHash,
            recorded_at: clock().toISOString(),
            recorded_by: actor.actor,
            recorded_by_type: actor.actor_type,
            critic,
            packet_sha256: packet.packet_sha256,
            review_phase: kind === "review" ? "plan" : "completion",
            reviewed_evidence_head: kind === "completion-review" ? issued.evidence_head : null,
            verdict: input.verdict,
            summary,
            findings,
            dispositions,
          };
        } else {
          if (currentStatus(data) !== "in-delivery") fail("INVALID_TRANSITION", "delivery records require in-delivery status");
          assertApprovedPlan(data);
          if (kind === "attempt") {
            exactKeys(input, ["actor", "actor_type", "changed_paths", "repo_commit", "reported_status", "summary", "task_id", "token_usage", "transcript_tail", "wall_time_ms"], "attempt record");
            const actor = validateActor(input.actor, input.actor_type);
            if (input.task_id !== issued.binding_id || !TASK_ID_PATTERN.test(input.task_id)) fail("INVALID_RECORD", "attempt task does not match its nonce");
            if (!["blocked", "completed", "failed"].includes(input.reported_status)) fail("INVALID_RECORD", "reported_status is invalid");
            if (!COMMIT_PATTERN.test(input.repo_commit ?? "")) fail("INVALID_RECORD", "repo_commit must be a full lowercase Git object id");
            const changedPaths = textArray(input.changed_paths, "changed_paths", { allowEmpty: false }).map((path, index) => validateRelativeCodePath(path, `changed_paths[${index}]`));
            const boundTask = data.plan.tasks.find((task) => task.id === input.task_id);
            if (changedPaths.some((path) => !pathWithinDeclaredLayout(path, data.constitution.layout) || !boundTask.intended_paths.some((intended) => path === intended || path.startsWith(`${intended}/`)))) {
              fail("OUT_OF_SCOPE_CHANGE", "changed_paths must stay within both the task's intended paths and the frozen repository layout; expand scope through a human-governed replacement instead");
            }
            if (input.token_usage !== null && (!Number.isSafeInteger(input.token_usage) || input.token_usage < 0)) fail("INVALID_RECORD", "token_usage must be a non-negative safe integer or null");
            if (input.wall_time_ms !== null && (!Number.isSafeInteger(input.wall_time_ms) || input.wall_time_ms < 0)) fail("INVALID_RECORD", "wall_time_ms must be a non-negative safe integer or null");
            const attemptIndex = data.events.filter((event) => event.kind === "attempt" && event.task_id === input.task_id).length + 1;
            if (attemptIndex > governance.budgets.max_attempts_per_task) fail("ATTEMPT_CAP", "task reached its bounded attempt count");
            payload = {
              kind,
              helper_nonce: nonce,
              plan_sha256: planHash,
              recorded_at: clock().toISOString(),
              actor: actor.actor,
              actor_type: actor.actor_type,
              task_id: input.task_id,
              attempt_index: attemptIndex,
              reported_status: input.reported_status,
              repo_commit: input.repo_commit,
              transcript_tail: boundedText(input.transcript_tail, "transcript_tail", { maximum: FEATURE_WORK_LIMITS.maxTranscriptChars, trim: false }),
              changed_paths: changedPaths,
              summary: boundedText(input.summary, "summary"),
              token_usage: input.token_usage,
              wall_time_ms: input.wall_time_ms,
              self_reported: true,
            };
          } else if (kind === "validation") {
            exactKeys(input, ["actor", "actor_type", "check_id", "evidence_ref", "repo_commit", "reported_exit", "reported_result", "task_ids", "transcript_tail"], "validation record");
            const actor = validateActor(input.actor, input.actor_type);
            if (input.check_id !== issued.binding_id || !CHECK_ID_PATTERN.test(input.check_id)) fail("INVALID_RECORD", "validation check does not match its nonce");
            if (!data.plan.checks.some((check) => check.id === input.check_id)) fail("INVALID_RECORD", "validation check is not in the plan");
            const expectedTasks = data.plan.tasks.filter((task) => task.check_ids.includes(input.check_id)).map((task) => task.id).sort(compareText);
            const taskIds = idArray(input.task_ids, "task_ids", TASK_ID_PATTERN, { allowEmpty: false }).sort(compareText);
            if (taskIds.join("\0") !== expectedTasks.join("\0")) fail("INVALID_RECORD", "validation task_ids must match the plan's check assignment");
            if (input.reported_exit !== null && !Number.isSafeInteger(input.reported_exit)) fail("INVALID_RECORD", "reported_exit must be a safe integer or null");
            if (!["blocked", "fail", "pass"].includes(input.reported_result)) fail("INVALID_RECORD", "reported_result is invalid");
            if (!COMMIT_PATTERN.test(input.repo_commit ?? "")) fail("INVALID_RECORD", "repo_commit must be a full lowercase Git object id");
            payload = {
              kind,
              helper_nonce: nonce,
              plan_sha256: planHash,
              recorded_at: clock().toISOString(),
              actor: actor.actor,
              actor_type: actor.actor_type,
              check_id: input.check_id,
              task_ids: taskIds,
              reported_exit: input.reported_exit,
              reported_result: input.reported_result,
              repo_commit: input.repo_commit,
              transcript_tail: boundedText(input.transcript_tail, "transcript_tail", { maximum: FEATURE_WORK_LIMITS.maxTranscriptChars, trim: false }),
              evidence_ref: boundedText(input.evidence_ref, "evidence_ref"),
              self_reported: true,
            };
          } else {
            exactKeys(input, ["action", "actor", "actor_type", "failure_digest", "repo_commit", "reported_status", "source_event_id", "task_id", "transcript_tail"], "repair record");
            const actor = validateActor(input.actor, input.actor_type);
            if (input.source_event_id !== issued.binding_id || !EVENT_ID_PATTERN.test(input.source_event_id)) fail("INVALID_RECORD", "repair source event does not match its nonce");
            const sourceEvent = data.events.find((event) => event.id === input.source_event_id);
            const failed = sourceEvent?.kind === "attempt"
              ? ["blocked", "failed"].includes(sourceEvent.reported_status)
              : sourceEvent?.kind === "validation" && ["blocked", "fail"].includes(sourceEvent.reported_result);
            if (!failed) fail("INVALID_RECORD", "repair source is not a failed or blocked report");
            const allowedTaskIds = sourceEvent.kind === "attempt" ? [sourceEvent.task_id] : sourceEvent.task_ids;
            if (!Array.isArray(allowedTaskIds) || !allowedTaskIds.includes(input.task_id) || !TASK_ID_PATTERN.test(input.task_id)) fail("INVALID_RECORD", "repair task is not bound to the source failure");
            if (!["blocked", "completed", "failed"].includes(input.reported_status)) fail("INVALID_RECORD", "repair reported_status is invalid");
            if (!COMMIT_PATTERN.test(input.repo_commit ?? "")) fail("INVALID_RECORD", "repo_commit must be a full lowercase Git object id");
            const failureDigest = boundedText(input.failure_digest, "failure_digest");
            const fingerprint = sha256(canonicalFeatureJson({ task_id: input.task_id, source_kind: sourceEvent.kind, check_id: sourceEvent.check_id ?? null, failure_digest: failureDigest.toLowerCase().replace(/\s+/gu, " ") }));
            if (data.events.some((event) => event.kind === "repair" && event.failure_fingerprint === fingerprint)) fail("REPEATED_REPAIR", "the same normalized failure already has a repair record");
            const repairIndex = data.events.filter((event) => event.kind === "repair" && event.task_id === input.task_id).length + 1;
            if (repairIndex > governance.budgets.max_repairs_per_task) fail("REPAIR_CAP", "task reached its bounded repair count");
            payload = {
              kind,
              helper_nonce: nonce,
              plan_sha256: planHash,
              recorded_at: clock().toISOString(),
              actor: actor.actor,
              actor_type: actor.actor_type,
              source_event_id: input.source_event_id,
              task_id: input.task_id,
              repair_index: repairIndex,
              failure_digest: failureDigest,
              failure_fingerprint: fingerprint,
              action: boundedText(input.action, "action"),
              reported_status: input.reported_status,
              repo_commit: input.repo_commit,
              transcript_tail: boundedText(input.transcript_tail, "transcript_tail", { maximum: FEATURE_WORK_LIMITS.maxTranscriptChars, trim: false }),
              self_reported: true,
            };
          }
        }
        const events = appendDeliveryEvent(data, payload);
        const { executionEvents, verificationEvents } = partitionEvents(data, events);
        const anchor = evidenceAnchorFor(data, events);
        const phase = ["review", "completion-review", "validation"].includes(kind)
          ? { path: data.verification.path, original: data.verification.text, updated: updateVerificationText(data, verificationEvents), label: data.verification.name }
          : { path: data.execution.path, original: data.execution.text, updated: updateExecutionText(data, { events: executionEvents }), label: data.execution.name };
        const updatedContract = updateContractText(data, { evidenceAnchor: anchor });
        await rewriteMany([
          phase,
          { path: data.contract.path, original: data.contract.text, updated: updatedContract, label: data.contract.name },
        ]);
        return outputEnvelope("feature-event-recorded", projectId, featureId, {
          event_id: events.at(-1).id,
          event_kind: kind,
          helper_nonce: nonce,
          delivery_event_count: events.length,
        });
      });
    },

    async transition({ projectId, featureId, to, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      if (!FEATURE_STATUSES.includes(to)) fail("INVALID_TRANSITION", "target feature status is invalid");
      exactKeys(input, ["actor", "actor_type", "confirmation", "maintenance", "reason"], "transition input");
      const actor = validateActor(input.actor, input.actor_type);
      const reason = boundedText(input.reason, "reason");
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const data = await loadFeature(projectId, featureId);
        assertCoreIntegrity(data);
        await assertCurrentSource(projectId, featureId, data);
        const governance = validateLoadedGovernance(data);
        ensureNoActiveNonce(data);
        const from = currentStatus(data);
        const allowed = new Map([
          ["proposed", new Set(["planned", "abandoned"])],
          ["planned", new Set(["in-delivery", "abandoned"])],
          ["in-delivery", new Set(["blocked", "in-review", "abandoned"])],
          ["in-review", new Set(["blocked", "escalated", "handoff-declared", "abandoned"])],
          ["blocked", new Set(["planned", "in-delivery", "escalated", "abandoned"])],
          ["escalated", new Set()],
          ["handoff-declared", new Set()],
          ["abandoned", new Set()],
        ]);
        if (!allowed.get(from).has(to)) fail("INVALID_TRANSITION", `${from} cannot transition to ${to}`);
        const planHash = currentPlanHash(data);
        let maintenance = data.maintenance;
        let confirmation = input.confirmation;
        if (to === "planned") {
          const problems = collectPlanProblems(data.plan, { source: data.source, budgets: governance.budgets, route: governance.route, constitution: data.constitution });
          if (problems.blockers.length > 0) fail("PLAN_NOT_READY", "task plan has structural blockers");
          if (data.openQuestions.length > 0) fail("OPEN_FEATURE_QUESTION", "open feature questions must be resolved before plan approval");
          if (governance.route.selected === "deliberate") {
            if (actor.actor_type !== "human" || confirmation !== "approve-deliberate-plan") fail("HUMAN_GATE", "deliberate plan approval requires the human confirmation token");
            const review = [...data.events].reverse().find((event) => event.kind === "review" && event.plan_sha256 === planHash);
            if (!review || review.verdict === "stop" || review.dispositions.length !== review.findings.length) {
              fail("REVIEW_GATE", "deliberate planning requires a current closed critical review without a stop verdict");
            }
          } else if (confirmation !== null) {
            fail("INVALID_INPUT", "fast plan approval uses a null confirmation field");
          }
        } else if (to === "in-delivery") {
          assertApprovedPlan(data);
          if (confirmation !== null || input.maintenance !== null) fail("INVALID_INPUT", "in-delivery transition has no confirmation or maintenance payload");
        } else if (to === "blocked") {
          assertApprovedPlan(data);
          if (confirmation !== null || input.maintenance !== null) fail("INVALID_INPUT", "blocked transition has no confirmation or maintenance payload");
        } else if (to === "in-review") {
          assertApprovedPlan(data);
          if (confirmation !== null || input.maintenance !== null) fail("INVALID_INPUT", "in-review transition has no confirmation or maintenance payload");
          if (data.plan.tasks.some((task) => latestAttempt(data.events, task.id, planHash)?.reported_status !== "completed")) fail("DELIVERY_RECORD_INCOMPLETE", "every task needs a latest completed attempt report before completion review");
          if (data.plan.checks.some((check) => latestValidation(data.events, check.id, planHash)?.reported_result !== "pass")) fail("VALIDATION_RECORD_INCOMPLETE", "every check needs a latest passing validation report before completion review");
          if (data.plan.tasks.some((task) => hasUnresolvedRepairFailure(data, task, planHash))) fail("REPAIR_RECORD_INCOMPLETE", "failed or blocked repair evidence must be superseded before completion review");
        } else if (to === "handoff-declared") {
          if (actor.actor_type !== "human" || confirmation !== "declare-maintenance-handoff") fail("HUMAN_GATE", "maintenance handoff requires the human confirmation token");
          assertApprovedPlan(data);
          if (data.plan.tasks.some((task) => latestAttempt(data.events, task.id, planHash)?.reported_status !== "completed")) {
            fail("DELIVERY_RECORD_INCOMPLETE", "every task needs a latest completed attempt report");
          }
          if (data.plan.checks.some((check) => latestValidation(data.events, check.id, planHash)?.reported_result !== "pass")) {
            fail("VALIDATION_RECORD_INCOMPLETE", "every check needs a latest passing validation report");
          }
          const completionReview = [...data.events].reverse().find((event) => event.kind === "completion-review" && event.plan_sha256 === planHash);
          if (!completionReview || completionReview.verdict === "stop" || completionReview.reviewed_evidence_head !== completionReview.previous_sha256 || completionReview.dispositions.length !== completionReview.findings.length) {
            fail("COMPLETION_REVIEW_GATE", "handoff requires a current closed non-stop completion review bound to the tested evidence head");
          }
          maintenance = validateMaintenance(input.maintenance);
          const knownDecisions = new Set(data.decisions.map((decision) => decision.id));
          if (maintenance.decision_refs.some((id) => !knownDecisions.has(id))) fail("UNKNOWN_DECISION_REF", "maintenance references a missing project decision");
          if (data.plan.tasks.some((task) => hasUnresolvedRepairFailure(data, task, planHash))) fail("REPAIR_RECORD_INCOMPLETE", "a task has a failed or blocked repair without later successful delivery evidence");
        } else if (to === "escalated") {
          if (actor.actor_type !== "human" || confirmation !== "escalate-feature" || input.maintenance !== null) fail("HUMAN_GATE", "escalation requires the human confirmation token");
        } else if (to === "abandoned") {
          if (actor.actor_type !== "human" || confirmation !== "abandon-feature" || input.maintenance !== null) {
            fail("HUMAN_GATE", "abandoning a feature requires the human confirmation token");
          }
        }
        if (to !== "handoff-declared" && to !== "abandoned" && input.maintenance !== null) {
          fail("INVALID_INPUT", "maintenance is allowed only for a handoff declaration");
        }
        const transition = appendChained(data.transitions, {
          id: `TRN-${String(data.transitions.length + 1).padStart(3, "0")}`,
          from,
          to,
          actor: actor.actor,
          actor_type: actor.actor_type,
          reason,
          confirmation,
          plan_sha256: ["planned", "in-delivery", "in-review", "blocked", "escalated", "handoff-declared"].includes(to) ? planHash : null,
          maintenance_sha256: to === "handoff-declared" ? sha256(canonicalFeatureJson(maintenance)) : null,
          recorded_at: clock().toISOString(),
        });
        const transitions = [...data.transitions, transition];
        const updated = updateContractText(data, { status: to, transitions });
        const withOwner = updateFrontmatter(updated, { status_decided_by: actor.actor_type }, data.contract.name);
        if (to === "handoff-declared") {
          const maintenanceText = updateMaintenanceText(data, maintenance);
          await rewriteMany([
            { path: data.maintenanceNote.path, original: data.maintenanceNote.text, updated: maintenanceText, label: data.maintenanceNote.name },
            { path: data.contract.path, original: data.contract.text, updated: withOwner, label: data.contract.name },
          ]);
        } else {
          await rewrite(data.contract.path, data.contract.text, withOwner, data.contract.name);
        }
        return outputEnvelope("feature-status-recorded", projectId, featureId, {
          feature_status: to,
          transition_id: transition.id,
          plan_sha256: transition.plan_sha256,
        });
      });
    },

    async refreshSource({ projectId, featureId, input }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      exactKeys(input, ["actor", "actor_type", "confirmation", "reason"], "source refresh input");
      const actor = validateActor(input.actor, input.actor_type);
      if (actor.actor_type !== "human" || input.confirmation !== "refresh-feature-source") {
        fail("HUMAN_GATE", "source refresh requires the human confirmation token");
      }
      const reason = boundedText(input.reason, "reason");
      const workspace = await openWorkspace(projectId);
      return withFeatureLock(workspace, featureId, async () => {
        const data = await loadFeature(projectId, featureId);
        assertCoreIntegrity(data);
        await requirePlanningReady(projectId);
        const from = currentStatus(data);
        if (!["proposed", "blocked"].includes(from)) fail("INVALID_TRANSITION", "source refresh requires proposed or blocked status");
        ensureNoActiveNonce(data);
        if (data.taskManifest.count > 0) fail("TASKS_ALREADY_RECORDED", "a source change after immutable task recording requires abandoning and replacing the feature proposal");
        const source = await sourceFor(workspace, featureId);
        if (source.sliceSha256 === data.contract.properties.get("source_slice_sha256")) fail("NO_SOURCE_DRIFT", "the governed feature slice has not changed");
        const transition = appendChained(data.transitions, {
          id: `TRN-${String(data.transitions.length + 1).padStart(3, "0")}`,
          kind: "source-refresh",
          from,
          to: "proposed",
          actor: actor.actor,
          actor_type: actor.actor_type,
          reason,
          confirmation: input.confirmation,
          plan_sha256: null,
          maintenance_sha256: null,
          recorded_at: clock().toISOString(),
        });
        const transitions = [...data.transitions, transition];
        let updated = updateContractText(data, {
          status: "proposed",
          transitions,
          source: source.snapshot,
          sourceHashes: source,
        });
        updated = updateFrontmatter(updated, { status_decided_by: "human" }, data.contract.name);
        await rewrite(data.contract.path, data.contract.text, updated, data.contract.name);
        return outputEnvelope("feature-source-refreshed", projectId, featureId, {
          feature_status: "proposed",
          source_slice_sha256: source.sliceSha256,
          transition_id: transition.id,
        });
      });
    },

    async recordDecision({ projectId, input }) {
      validateProjectId(projectId);
      exactKeys(input, ["actor", "actor_type", "alternatives", "canonical_adr", "decision", "evidence", "feature_id", "rationale", "scope", "status", "task_id"], "decision input");
      const actor = validateActor(input.actor, input.actor_type);
      if (!["architecture", "local", "migration", "product", "project", "security"].includes(input.scope)) fail("INVALID_INPUT", "decision scope is invalid");
      if (["architecture", "migration", "product", "security"].includes(input.scope) && actor.actor_type !== "human") {
        fail("HUMAN_GATE", "material project decisions require a human recorder");
      }
      if (!["chosen", "rejected", "superseded"].includes(input.status)) fail("INVALID_INPUT", "decision status is invalid");
      if (input.feature_id !== null && !FEATURE_ID_PATTERN.test(input.feature_id)) fail("INVALID_INPUT", "feature_id must be null or FEAT-NNN");
      if (input.task_id !== null && !TASK_ID_PATTERN.test(input.task_id)) fail("INVALID_INPUT", "task_id must be null or TASK-NNN");
      const canonicalAdr = input.canonical_adr === null ? null : boundedText(input.canonical_adr, "canonical_adr", { maximum: 160 });
      const workspace = await openWorkspace(projectId);
      const ledgerName = featureNames("FEAT-001").ledger;
      const ledger = await readWorkspaceFile(workspace, ledgerName);
      const decisions = extractNamedJson(ledger.body, "brain-project-decisions", ledger.name);
      if (!Array.isArray(decisions)) fail("INVALID_NOTE", "project decisions must be an array");
      const lockPath = resolve(workspace, ".project-decision-ledger.lock");
      try {
        await writeFile(lockPath, `${process.pid}\n${clock().toISOString()}\n`, { encoding: "utf8", flag: "wx" });
      } catch (error) {
        if (error?.code === "EEXIST") fail("LEDGER_LOCKED", "another project decision operation is active or left a lock requiring inspection");
        throw error;
      }
      try {
        const currentLedger = await readWorkspaceFile(workspace, ledgerName);
        if (currentLedger.properties.get("project") !== projectId) fail("INVALID_NOTE", "project decision ledger identity does not match its workspace");
        const currentDecisions = extractNamedJson(currentLedger.body, "brain-project-decisions", currentLedger.name);
        const ledgerBlockers = [];
        validateChain(currentDecisions, {
          count: currentLedger.properties.get("decision_count"),
          head: currentLedger.properties.get("decision_chain_head"),
          label: currentLedger.name,
          idPrefix: "PDEC",
          blockers: ledgerBlockers,
        });
        if (ledgerBlockers.length > 0) fail("RECORD_INTEGRITY", "project decision ledger failed hash-chain or count integrity");
        if (currentDecisions.length >= FEATURE_WORK_LIMITS.maxEvents) fail("DECISION_LIMIT", "project decision ledger reached its bounded record limit");
        const decision = appendChained(currentDecisions, {
          id: `PDEC-${String(currentDecisions.length + 1).padStart(3, "0")}`,
          scope: input.scope,
          feature_id: input.feature_id,
          task_id: input.task_id,
          status: input.status,
          decision: boundedText(input.decision, "decision"),
          rationale: boundedText(input.rationale, "rationale"),
          alternatives: textArray(input.alternatives, "alternatives"),
          evidence: boundedText(input.evidence, "evidence"),
          canonical_adr: canonicalAdr,
          actor: actor.actor,
          actor_type: actor.actor_type,
          recorded_at: clock().toISOString(),
        });
        const next = [...currentDecisions, decision];
        let updated = replaceNamedJson(currentLedger.text, "brain-project-decisions", next, currentLedger.name);
        updated = updateFrontmatter(updated, { decision_count: next.length, decision_chain_head: eventHead(next) }, currentLedger.name);
        await rewrite(currentLedger.path, currentLedger.text, updated, currentLedger.name);
        return outputEnvelope("project-decision-recorded", projectId, null, { decision_id: decision.id, decision_count: next.length });
      } finally {
        await rm(lockPath, { force: true }).catch(() => {});
      }
    },

    async check({ projectId, featureId }) {
      validateProjectId(projectId);
      validateFeatureId(featureId);
      const blockers = [];
      const warnings = [];
      let data;
      try {
        data = await loadFeature(projectId, featureId);
      } catch (error) {
        if (!(error instanceof FeatureWorkError)) throw error;
        blockers.push({ code: error.code, path: featureId, message: error.message });
        return outputEnvelope("feature-work-check", projectId, featureId, {
          feature_status: null,
          semantic_quality_verified: false,
          plan_ready_structural: false,
          delivery_record_complete: false,
          validation_record_complete: false,
          all_validations_reported_passing: false,
          maintenance_handoff_complete: false,
          handoff_declared_structural: false,
          blocker_count: blockers.length,
          warning_count: 0,
          blockers,
          warnings,
          next_action: "restore the required proposal records",
        });
      }
      const transitions = Array.isArray(data.transitions) ? data.transitions : [];
      const nonces = Array.isArray(data.nonces) ? data.nonces : [];
      const events = Array.isArray(data.events) ? data.events : [];
      const decisions = Array.isArray(data.decisions) ? data.decisions : [];
      const decisionRefs = Array.isArray(data.decisionRefs) ? data.decisionRefs : [];
      const openQuestions = Array.isArray(data.openQuestions) ? data.openQuestions : [];
      const plan = data.plan && typeof data.plan === "object" && Array.isArray(data.plan.tasks) && Array.isArray(data.plan.checks)
        ? data.plan
        : { revision: null, recorded_at: null, recorded_by: null, recorded_by_type: null, tasks: [], checks: [] };
      const safeData = { ...data, transitions, nonces, events, decisions, decisionRefs, openQuestions, plan };
      let planningCheck;
      try {
        planningCheck = await planning.check({ projectId });
        if (!planningCheck.planning_ready_structural) blockers.push({ code: "PROJECT_NOT_PLANNING_READY", path: "00 Intake.md", message: "parent project is not structurally planning-ready" });
      } catch (error) {
        blockers.push({ code: "SOURCE_PROJECT_INVALID", path: "Project", message: "parent project structural check could not be read" });
      }
      let currentSource;
      try {
        currentSource = await sourceFor(data.workspace, featureId);
        if (sha256(canonicalFeatureJson(data.source)) !== data.contract.properties.get("source_slice_sha256")) {
          blockers.push({ code: "STORED_SOURCE_DRIFT", path: data.contract.name, message: "stored feature source does not match its recorded hash" });
        }
        if (currentSource.sliceSha256 !== data.contract.properties.get("source_slice_sha256")) {
          blockers.push({ code: "SOURCE_DRIFT", path: data.contract.name, message: "feature source slice changed and needs explicit human refresh" });
        } else if (currentSource.specificationSha256 !== data.contract.properties.get("source_spec_sha256")) {
          warnings.push({ code: "SPECIFICATION_CHANGED_OUTSIDE_SLICE", path: "30 Specification Draft.md", message: "whole specification changed while this feature slice stayed stable" });
        }
      } catch {
        blockers.push({ code: "SOURCE_UNAVAILABLE", path: "30 Specification Draft.md", message: "current feature source slice cannot be extracted" });
      }
      try {
        const currentConstitution = await constitutionFor(data.workspace);
        if (sha256(canonicalFeatureJson(data.constitution)) !== data.contract.properties.get("constitution_snapshot_sha256")) blockers.push({ code: "STORED_CONSTITUTION_DRIFT", path: data.contract.name, message: "frozen constitution differs from its recorded hash" });
        if (currentConstitution.snapshotSha256 !== data.contract.properties.get("constitution_snapshot_sha256")) blockers.push({ code: "CONSTITUTION_DRIFT", path: "15 Engineering Constitution.md", message: "the live engineering constitution changed after feature freezing" });
      } catch {
        blockers.push({ code: "CONSTITUTION_UNAVAILABLE", path: "15 Engineering Constitution.md", message: "current engineering constitution cannot be extracted" });
      }

      let scope;
      let route;
      let budgets;
      let contractDetails;
      try {
        scope = validateScopeFlags(data.scope);
        route = deriveRoute(data.route.preferred, scope);
        if (canonicalFeatureJson(route) !== canonicalFeatureJson(data.route)) blockers.push({ code: "ROUTE_MISMATCH", path: data.contract.name, message: "stored route does not match its scope flags" });
        budgets = validateBudgets(data.budgets, route.selected);
        contractDetails = validateContract(data.contractDetails);
        void contractDetails;
        validateCodeAnchors(data.codeAnchors);
        idArray(data.decisionRefs, "decision_refs", DECISION_ID_PATTERN);
        textArray(data.assumptions, "assumptions");
        textArray(data.openQuestions, "open_questions");
        if (openQuestions.length > 0) blockers.push({ code: "OPEN_FEATURE_QUESTION", path: data.contract.name, message: "open feature questions block plan approval" });
        if (Array.isArray(data.codeAnchors) && data.codeAnchors.length === 0) warnings.push({ code: "NO_CODE_ANCHOR", path: data.contract.name, message: "no format-only code anchor is recorded yet" });
      } catch (error) {
        blockers.push({ code: "INVALID_FEATURE_CONTRACT", path: data.contract.name, message: error.message });
        route = { preferred: "deliberate", selected: "deliberate", forced_by: [], serial_only: true };
        budgets = { max_tasks: 1, max_attempts_per_task: 1, max_repairs_per_task: 1 };
      }
      const planProblems = collectPlanProblems(data.plan, { source: data.source, budgets, route, constitution: data.constitution });
      blockers.push(...planProblems.blockers);
      warnings.push(...planProblems.warnings);

      validateChain(data.transitions, {
        count: data.contract.properties.get("transition_count"),
        head: data.contract.properties.get("transition_chain_head"),
        label: data.contract.name,
        idPrefix: "TRN",
        blockers,
      });
      let derivedStatus = "proposed";
      const legalTargets = new Map([
        ["proposed", new Set(["planned", "abandoned"])],
        ["planned", new Set(["in-delivery", "abandoned"])],
        ["in-delivery", new Set(["blocked", "in-review", "abandoned"])],
        ["in-review", new Set(["blocked", "escalated", "handoff-declared", "abandoned"])],
        ["blocked", new Set(["planned", "in-delivery", "escalated", "abandoned"])],
        ["escalated", new Set()],
        ["handoff-declared", new Set()],
        ["abandoned", new Set()],
      ]);
      for (const transition of transitions) {
        if (!transition || typeof transition !== "object" || Array.isArray(transition)) continue;
        const sourceRefresh = transition.kind === "source-refresh";
        const legal = sourceRefresh
          ? ["proposed", "blocked"].includes(derivedStatus) && transition.to === "proposed"
          : legalTargets.get(derivedStatus)?.has(transition.to);
        if (transition.from !== derivedStatus || !legal) {
          blockers.push({ code: "ILLEGAL_TRANSITION_CHAIN", path: data.contract.name, field: transition.id, message: "transition is not legal from the preceding status" });
        }
        if (!["human", "session-agent"].includes(transition.actor_type) || typeof transition.actor !== "string") {
          blockers.push({ code: "INVALID_TRANSITION_ACTOR", path: data.contract.name, field: transition.id, message: "transition actor provenance is invalid" });
        }
        if (sourceRefresh && (transition.actor_type !== "human" || transition.confirmation !== "refresh-feature-source")) {
          blockers.push({ code: "MISSING_REFRESH_HUMAN_GATE", path: data.contract.name, field: transition.id, message: "source refresh transition lacks its human gate" });
        }
        if (transition.to === "planned" && route.selected === "deliberate" && (transition.actor_type !== "human" || transition.confirmation !== "approve-deliberate-plan")) {
          blockers.push({ code: "MISSING_PLAN_HUMAN_GATE", path: data.contract.name, field: transition.id, message: "deliberate planned transition lacks its human gate" });
        }
        if (transition.to === "planned" && route.selected === "fast" && transition.confirmation !== null) {
          blockers.push({ code: "INVALID_FAST_CONFIRMATION", path: data.contract.name, field: transition.id, message: "fast planned transition must not carry a human-gate token" });
        }
        if (transition.to === "handoff-declared" && (transition.actor_type !== "human" || transition.confirmation !== "declare-maintenance-handoff")) {
          blockers.push({ code: "MISSING_HANDOFF_HUMAN_GATE", path: data.contract.name, field: transition.id, message: "handoff transition lacks its human gate" });
        }
        if (transition.to === "escalated" && (transition.actor_type !== "human" || transition.confirmation !== "escalate-feature")) blockers.push({ code: "MISSING_ESCALATION_HUMAN_GATE", path: data.contract.name, field: transition.id, message: "escalation transition lacks its human gate" });
        if (transition.to === "abandoned" && (transition.actor_type !== "human" || transition.confirmation !== "abandon-feature")) {
          blockers.push({ code: "MISSING_ABANDON_HUMAN_GATE", path: data.contract.name, field: transition.id, message: "abandon transition lacks its human gate" });
        }
        if (["planned", "in-delivery", "in-review", "blocked", "escalated", "handoff-declared"].includes(transition.to) && !SHA256_PATTERN.test(transition.plan_sha256 ?? "")) {
          blockers.push({ code: "INVALID_TRANSITION_PLAN_HASH", path: data.contract.name, field: transition.id, message: "transition plan hash is invalid" });
        }
        derivedStatus = transition.to;
      }
      validateChain(data.nonces, {
        count: data.execution.properties.get("issued_nonce_count"),
        head: data.execution.properties.get("nonce_chain_head"),
        label: `${data.execution.name} nonces`,
        blockers,
      });
      validateChain(data.events, {
        count: data.contract.properties.get("evidence_event_count"),
        head: data.contract.properties.get("evidence_chain_head"),
        initial: data.evidenceAnchor.genesis_sha256,
        label: `${data.contract.name} feature-wide evidence`,
        blockers,
      });
      if (data.evidenceAnchor?.version !== 1 || data.evidenceAnchor?.event_count !== events.length || data.evidenceAnchor?.event_head !== eventHead(events, data.evidenceAnchor?.genesis_sha256) || data.contract.properties.get("evidence_event_count") !== data.evidenceAnchor?.event_count || data.contract.properties.get("evidence_chain_head") !== data.evidenceAnchor?.event_head) {
        blockers.push({ code: "EVIDENCE_ANCHOR_MISMATCH", path: data.contract.name, message: "feature-wide evidence anchor, count, or head is inconsistent" });
      }
      validateChain(data.decisions, {
        count: data.ledger.properties.get("decision_count"),
        head: data.ledger.properties.get("decision_chain_head"),
        label: data.ledger.name,
        idPrefix: "PDEC",
        blockers,
      });
      const decisionIds = new Set(decisions.map((decision) => decision?.id));
      for (const id of decisionRefs) if (!decisionIds.has(id)) blockers.push({ code: "UNKNOWN_DECISION_REF", path: data.contract.name, field: id, message: "feature references a missing project decision" });

      const nonceIds = new Set();
      for (const nonce of nonces) {
        if (!nonce || typeof nonce !== "object" || Array.isArray(nonce)) {
          blockers.push({ code: "INVALID_NONCE_RECORD", path: data.delivery.name, message: "nonce record must be one object" });
          continue;
        }
        if (!NONCE_ID_PATTERN.test(nonce.id ?? "") || nonceIds.has(nonce.id)) blockers.push({ code: "INVALID_NONCE_SEQUENCE", path: data.delivery.name, field: nonce.id, message: "nonce ids must be valid and unique" });
        if (!["attempt", "completion-review", "repair", "review", "validation"].includes(nonce?.purpose) || !SHA256_PATTERN.test(nonce?.plan_sha256 ?? "") || !["human", "session-agent"].includes(nonce?.issued_by_type)) {
          blockers.push({ code: "INVALID_NONCE_RECORD", path: data.delivery.name, field: nonce?.id, message: "nonce purpose, plan hash, or actor provenance is invalid" });
        }
        try {
          validateActor(nonce.issued_by, nonce.issued_by_type);
          if (
            typeof nonce.issued_at !== "string" ||
            typeof nonce.expires_at !== "string" ||
            new Date(nonce.issued_at).toISOString() !== nonce.issued_at ||
            new Date(nonce.expires_at).toISOString() !== nonce.expires_at ||
            Date.parse(nonce.expires_at) - Date.parse(nonce.issued_at) !== FEATURE_WORK_LIMITS.nonceTtlMs
          ) throw new Error("invalid nonce lifetime");
        } catch {
          blockers.push({ code: "INVALID_NONCE_PROVENANCE", path: data.delivery.name, field: nonce.id, message: "nonce actor or timestamp provenance is invalid" });
        }
        const bindingShapeValid = ["review", "completion-review"].includes(nonce.purpose)
          ? nonce.binding_id === null
          : nonce.purpose === "attempt"
            ? TASK_ID_PATTERN.test(nonce.binding_id ?? "")
            : nonce.purpose === "validation"
              ? CHECK_ID_PATTERN.test(nonce.binding_id ?? "")
              : EVENT_ID_PATTERN.test(nonce.binding_id ?? "");
        if (!bindingShapeValid) blockers.push({ code: "INVALID_NONCE_BINDING", path: data.delivery.name, field: nonce.id, message: "nonce binding id does not match its purpose" });
        if (!SHA256_PATTERN.test(nonce?.binding_sha256 ?? "") || expectedStoredNonceBinding(safeData, nonce) !== nonce.binding_sha256) {
          blockers.push({ code: "NONCE_BINDING_MISMATCH", path: data.delivery.name, field: nonce?.id, message: "nonce binding differs from its plan or source event" });
        }
        nonceIds.add(nonce?.id);
      }
      const usedNonces = new Set();
      for (const event of data.executionEvents) if (event?.record_file !== data.execution.name) blockers.push({ code: "EVENT_RECORD_FILE_MISMATCH", path: data.execution.name, field: event?.id, message: "execution record contains an event assigned to another phase" });
      for (const event of data.verificationEvents) if (event?.record_file !== data.verification.name) blockers.push({ code: "EVENT_RECORD_FILE_MISMATCH", path: data.verification.name, field: event?.id, message: "verification record contains an event assigned to another phase" });
      const typeCounts = { review: 0, "completion-review": 0, attempt: 0, validation: 0, repair: 0, void: 0, migration: 0 };
      const attemptCounts = new Map();
      const repairCounts = new Map();
      const repairFingerprints = new Set();
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (!event || typeof event !== "object" || Array.isArray(event)) {
          blockers.push({ code: "INVALID_EVENT_RECORD", path: data.delivery.name, message: "delivery event must be one object" });
          continue;
        }
        const expectedRecordFile = ["attempt", "migration", "repair", "void"].includes(event.kind) ? data.execution.name : data.verification.name;
        if (event.record_file !== expectedRecordFile) blockers.push({ code: "EVENT_RECORD_FILE_MISMATCH", path: expectedRecordFile, field: event.id, message: "event is stored in or declares the wrong phase record" });
        if (event.sequence !== index + 1 || !EVENT_ID_PATTERN.test(event.id ?? "")) blockers.push({ code: "INVALID_EVENT_SEQUENCE", path: data.delivery.name, field: event?.id, message: "delivery event sequence is invalid" });
        if (!Object.hasOwn(typeCounts, event.kind)) blockers.push({ code: "INVALID_EVENT_KIND", path: data.delivery.name, field: event?.id, message: "delivery event kind is invalid" });
        else {
          typeCounts[event.kind] += 1;
          const expected = `${{ review: "REV", "completion-review": "CRV", attempt: "ATT", validation: "VAL", repair: "REP", void: "VOID", migration: "MIG" }[event.kind]}-${String(typeCounts[event.kind]).padStart(3, "0")}`;
          if (event.id !== expected) blockers.push({ code: "INVALID_EVENT_ID", path: data.delivery.name, field: event.id, message: "event ids must be dense per kind" });
        }
        const issued = nonces.find((nonce) => nonce.id === event.helper_nonce);
        const nonceRequired = event.kind !== "migration";
        if (nonceRequired && (!issued || (event.kind !== "void" && issued.purpose !== event.kind) || (event.kind === "void" && event.voided_purpose !== issued?.purpose) || usedNonces.has(event.helper_nonce))) blockers.push({ code: "INVALID_EVENT_NONCE", path: data.delivery.name, field: event.id, message: "event nonce is missing, reused, or mismatched" });
        if (issued && (event.plan_sha256 !== issued.plan_sha256 || (event.actor ?? event.recorded_by) !== issued.issued_by || (event.actor_type ?? event.recorded_by_type) !== issued.issued_by_type)) {
          blockers.push({ code: "EVENT_NONCE_BINDING_MISMATCH", path: data.delivery.name, field: event.id, message: "event plan or actor does not match its nonce" });
        }
        if (issued && event.kind !== "void" && (Date.parse(event.recorded_at) < Date.parse(issued.issued_at) || Date.parse(event.recorded_at) > Date.parse(issued.expires_at))) blockers.push({ code: "EVENT_OUTSIDE_NONCE_LIFETIME", path: data.delivery.name, field: event.id, message: "event was not recorded within its nonce's issuance window" });
        if (nonceRequired) usedNonces.add(event.helper_nonce);
        if (event.kind === "attempt") {
          const count = (attemptCounts.get(event.task_id) ?? 0) + 1;
          attemptCounts.set(event.task_id, count);
          const task = plan.tasks.find((item) => item.id === event.task_id);
          const changedPathsValid = Array.isArray(event.changed_paths) && event.changed_paths.length > 0 && event.changed_paths.every((path) => (
            pathWithinDeclaredLayout(path, data.constitution.layout) && task?.intended_paths.some((intended) => path === intended || path.startsWith(`${intended}/`))
          ));
          if (
            event.attempt_index !== count ||
            !task ||
            !changedPathsValid ||
            !["blocked", "completed", "failed"].includes(event.reported_status) ||
            !COMMIT_PATTERN.test(event.repo_commit ?? "") ||
            typeof event.transcript_tail !== "string" ||
            event.transcript_tail.trim().length === 0 ||
            event.transcript_tail.length > FEATURE_WORK_LIMITS.maxTranscriptChars ||
            (event.token_usage !== null && (!Number.isSafeInteger(event.token_usage) || event.token_usage < 0)) ||
            (event.wall_time_ms !== null && (!Number.isSafeInteger(event.wall_time_ms) || event.wall_time_ms < 0)) ||
            event.self_reported !== true
          ) blockers.push({ code: "INVALID_ATTEMPT_RECORD", path: data.delivery.name, field: event.id, message: "attempt report is incomplete or inconsistent" });
        }
        if (event.kind === "validation") {
          const expectedTaskIds = plan.tasks.filter((task) => task.check_ids.includes(event.check_id)).map((task) => task.id).sort(compareText);
          if (
            !plan.checks.some((check) => check.id === event.check_id) ||
            !Array.isArray(event.task_ids) ||
            [...event.task_ids].sort(compareText).join("\0") !== expectedTaskIds.join("\0") ||
            !["blocked", "fail", "pass"].includes(event.reported_result) ||
            (event.reported_exit !== null && !Number.isSafeInteger(event.reported_exit)) ||
            !COMMIT_PATTERN.test(event.repo_commit ?? "") ||
            typeof event.transcript_tail !== "string" ||
            event.transcript_tail.trim().length === 0 ||
            event.transcript_tail.length > FEATURE_WORK_LIMITS.maxTranscriptChars ||
            event.self_reported !== true
          ) blockers.push({ code: "INVALID_VALIDATION_RECORD", path: data.delivery.name, field: event.id, message: "validation report is incomplete or inconsistent" });
        }
        if (event.kind === "repair") {
          const count = (repairCounts.get(event.task_id) ?? 0) + 1;
          repairCounts.set(event.task_id, count);
          if (repairFingerprints.has(event.failure_fingerprint)) blockers.push({ code: "REPEATED_REPAIR", path: data.delivery.name, field: event.id, message: "repair fingerprint is repeated" });
          repairFingerprints.add(event.failure_fingerprint);
          const sourceEvent = events.slice(0, index).find((candidate) => candidate.id === event.source_event_id);
          const sourceFailed = sourceEvent?.kind === "attempt"
            ? ["blocked", "failed"].includes(sourceEvent.reported_status)
            : sourceEvent?.kind === "validation" && ["blocked", "fail"].includes(sourceEvent.reported_result);
          const sourceTaskIds = sourceEvent?.kind === "attempt" ? [sourceEvent.task_id] : sourceEvent?.task_ids;
          const expectedFingerprint = sourceEvent
            ? sha256(canonicalFeatureJson({ task_id: event.task_id, source_kind: sourceEvent.kind, check_id: sourceEvent.check_id ?? null, failure_digest: String(event.failure_digest ?? "").toLowerCase().replace(/\s+/gu, " ") }))
            : null;
          if (
            event.repair_index !== count ||
            !sourceEvent ||
            !sourceFailed ||
            !Array.isArray(sourceTaskIds) ||
            !sourceTaskIds.includes(event.task_id) ||
            expectedFingerprint !== event.failure_fingerprint ||
            !["blocked", "completed", "failed"].includes(event.reported_status) ||
            !COMMIT_PATTERN.test(event.repo_commit ?? "") ||
            typeof event.transcript_tail !== "string" ||
            event.transcript_tail.trim().length === 0 ||
            event.transcript_tail.length > FEATURE_WORK_LIMITS.maxTranscriptChars ||
            event.self_reported !== true
          ) blockers.push({ code: "INVALID_REPAIR_RECORD", path: data.delivery.name, field: event.id, message: "repair report is incomplete or inconsistent" });
        }
        if (["review", "completion-review"].includes(event.kind)) {
          const reviewShapeValid = ["go", "revise", "stop"].includes(event.verdict) && Array.isArray(event.findings) && Array.isArray(event.dispositions) && event.findings.length === event.dispositions.length && SHA256_PATTERN.test(event.packet_sha256 ?? "");
          if (!reviewShapeValid) {
            blockers.push({ code: "INVALID_REVIEW_RECORD", path: data.delivery.name, field: event.id, message: "review record is incomplete or inconsistent" });
          } else {
            for (let findingIndex = 0; findingIndex < event.findings.length; findingIndex += 1) {
              const finding = event.findings[findingIndex];
              const disposition = event.dispositions[findingIndex];
              const expectedFindingId = `F-${String(findingIndex + 1).padStart(3, "0")}`;
              if (
                finding?.id !== expectedFindingId ||
                !["critical", "high", "low", "medium"].includes(finding?.severity) ||
                disposition?.finding_id !== finding?.id ||
                !["accepted-risk", "resolved"].includes(disposition?.status) ||
                !["human", "session-agent"].includes(disposition?.decided_by) ||
                (["critical", "high"].includes(finding?.severity) && disposition?.decided_by !== "human")
              ) blockers.push({ code: "INVALID_REVIEW_DISPOSITION", path: data.delivery.name, field: event.id, message: "review finding or disposition authority is invalid" });
            }
          }
          if (event.kind === "completion-review" && (event.review_phase !== "completion" || event.reviewed_evidence_head !== event.previous_sha256)) blockers.push({ code: "INVALID_COMPLETION_REVIEW_BINDING", path: data.verification.name, field: event.id, message: "completion review must bind the immediately preceding tested evidence head" });
        }
        if (event.kind === "void" && (event.confirmation !== "void-issued-action" || event.self_reported !== true || typeof event.reason !== "string" || event.reason.length === 0)) {
          blockers.push({ code: "INVALID_VOID_RECORD", path: data.delivery.name, field: event.id, message: "void record is incomplete or inconsistent" });
        }
        if (event.kind === "migration" && (index !== 0 || event.id !== "MIG-001" || event.helper_nonce !== null || event.confirmation !== "migrate-feature-record-layout" || !SHA256_PATTERN.test(event.legacy_delivery_sha256 ?? "") || !SHA256_PATTERN.test(event.legacy_plan_sha256 ?? "") || !SHA256_PATTERN.test(event.migrated_plan_sha256 ?? "") || event.self_reported !== true)) {
          blockers.push({ code: "INVALID_MIGRATION_RECORD", path: data.execution.name, field: event.id, message: "migration must be the single first evidence event with complete lineage hashes" });
        }
      }
      if (events.filter((event) => event?.kind === "migration").length > 1) blockers.push({ code: "MULTIPLE_MIGRATIONS", path: data.execution.name, message: "a feature may contain at most one record-layout migration event" });
      if (route.selected === "deliberate") {
        for (const transition of transitions.filter((item) => item?.to === "planned")) {
          const review = events.find((event) => event?.kind === "review" && event.plan_sha256 === transition.plan_sha256);
          if (!review || review.verdict === "stop") blockers.push({ code: "MISSING_CURRENT_PLAN_REVIEW", path: data.delivery.name, field: transition.id, message: "deliberate planned transition lacks a matching non-stop review" });
        }
      }
      for (const [taskId, count] of attemptCounts) if (count > budgets.max_attempts_per_task) blockers.push({ code: "ATTEMPT_CAP_EXCEEDED", path: data.delivery.name, field: taskId, message: "attempt count exceeds its budget" });
      for (const [taskId, count] of repairCounts) if (count > budgets.max_repairs_per_task) blockers.push({ code: "REPAIR_CAP_EXCEEDED", path: data.delivery.name, field: taskId, message: "repair count exceeds its route cap" });
      const unused = nonces.filter((nonce) => !usedNonces.has(nonce.id));
      if (unused.length > 1) blockers.push({ code: "PARALLEL_NONCES", path: data.delivery.name, message: "serial-only workflow cannot have multiple active nonces" });
      else if (unused.length === 1) warnings.push({ code: "ACTIVE_NONCE", path: data.delivery.name, field: unused[0].id, message: "one serial action is currently issued" });

      let status = null;
      try { status = currentStatus(data); } catch (error) { blockers.push({ code: "INVALID_FEATURE_STATUS", path: data.contract.name, message: error.message }); }
      if (data.planNote.properties.get("plan_revision") !== plan.revision) {
        blockers.push({ code: "PLAN_REVISION_MISMATCH", path: data.planNote.name, message: "plan revision frontmatter does not match the implementation plan" });
      }
      const finalTransition = transitions.at(-1);
      const expectedStatus = finalTransition?.to ?? "proposed";
      if (status !== expectedStatus) blockers.push({ code: "STATUS_TRANSITION_MISMATCH", path: data.contract.name, message: "feature_status does not match the transition chain" });
      if (status !== derivedStatus) blockers.push({ code: "DERIVED_STATUS_MISMATCH", path: data.contract.name, message: "derived transition status does not match feature_status" });
      const expectedStatusOwner = finalTransition?.actor_type ?? "helper-initialization";
      if (data.contract.properties.get("status_decided_by") !== expectedStatusOwner) blockers.push({ code: "STATUS_OWNER_MISMATCH", path: data.contract.name, message: "status_decided_by does not match the latest transition" });
      let planHash = null;
      try { planHash = currentPlanHash(safeData); } catch (error) { blockers.push({ code: "INVALID_PLAN_SURFACE", path: data.contract.name, message: error.message }); }
      if (["planned", "in-delivery", "in-review", "escalated", "handoff-declared"].includes(status)) {
        const planned = latestPlannedTransition(safeData);
        if (!planned || planned.plan_sha256 !== planHash) blockers.push({ code: "PLAN_HASH_MISMATCH", path: data.contract.name, message: "current plan differs from the approved plan surface" });
      }
      const planReady = planProblems.blockers.length === 0 && openQuestions.length === 0;
      const deliveryComplete = planReady && planHash !== null && plan.tasks.every((task) => latestAttempt(events, task.id, planHash)?.reported_status === "completed" && !hasUnresolvedRepairFailure(safeData, task, planHash));
      const validationComplete = planReady && planHash !== null && plan.checks.every((check) => Boolean(latestValidation(events, check.id, planHash)));
      const allPassing = validationComplete && plan.checks.every((check) => latestValidation(events, check.id, planHash)?.reported_result === "pass");
      const completionReview = planHash === null ? null : [...events].reverse().find((event) => event.kind === "completion-review" && event.plan_sha256 === planHash);
      const completionReviewComplete = Boolean(completionReview && completionReview.verdict !== "stop" && completionReview.reviewed_evidence_head === completionReview.previous_sha256 && completionReview.findings.length === completionReview.dispositions.length);
      if (status === "handoff-declared" && !completionReviewComplete) blockers.push({ code: "MISSING_COMPLETION_REVIEW", path: data.verification.name, message: "handoff lacks a current closed non-stop completion review" });
      let maintenanceComplete = false;
      if (data.maintenance !== null) {
        try {
          validateMaintenance(data.maintenance);
          const knownDecisions = new Set(decisions.map((decision) => decision?.id));
          let referencesValid = true;
          if (data.maintenance.decision_refs.some((id) => !knownDecisions.has(id))) {
            blockers.push({ code: "UNKNOWN_MAINTENANCE_DECISION_REF", path: data.maintenanceNote.name, message: "maintenance references a missing project decision" });
            referencesValid = false;
          }
          const handoffTransition = [...transitions].reverse().find((transition) => transition.to === "handoff-declared");
          if (!handoffTransition) {
            blockers.push({ code: "MAINTENANCE_WITHOUT_HANDOFF", path: data.maintenanceNote.name, message: "maintenance record has no handoff transition" });
          } else if (handoffTransition.maintenance_sha256 !== sha256(canonicalFeatureJson(data.maintenance))) {
            blockers.push({ code: "MAINTENANCE_HASH_MISMATCH", path: data.maintenanceNote.name, message: "maintenance record differs from the handoff transition hash" });
          } else if (referencesValid) {
            maintenanceComplete = true;
          }
        } catch (error) { blockers.push({ code: "INVALID_MAINTENANCE", path: data.maintenanceNote.name, message: error.message }); }
      }
      const handoffDeclared = status === "handoff-declared" && deliveryComplete && allPassing && completionReviewComplete && maintenanceComplete;
      const sortedBlockers = blockers.sort((a, b) => compareText(a.path, b.path) || compareText(a.code, b.code) || compareText(a.field ?? "", b.field ?? ""));
      const sortedWarnings = warnings.sort((a, b) => compareText(a.path, b.path) || compareText(a.code, b.code) || compareText(a.field ?? "", b.field ?? ""));
      const structurallySound = sortedBlockers.length === 0;
      return outputEnvelope("feature-work-check", projectId, featureId, {
        feature_status: status,
        route: route.selected,
        semantic_quality_verified: false,
        plan_ready_structural: planReady && structurallySound,
        delivery_record_complete: deliveryComplete && structurallySound,
        validation_record_complete: validationComplete && structurallySound,
        all_validations_reported_passing: allPassing && structurallySound,
        completion_review_complete: completionReviewComplete && structurallySound,
        maintenance_handoff_complete: maintenanceComplete && structurallySound,
        handoff_declared_structural: handoffDeclared && structurallySound,
        blocker_count: sortedBlockers.length,
        warning_count: sortedWarnings.length,
        blockers: sortedBlockers,
        warnings: sortedWarnings,
        next_action: !structurallySound
          ? "resolve the reported structural blockers without inventing product intent or evidence"
          : status === "abandoned"
          ? "preserve the abandoned proposal unless a new human decision creates a replacement"
          : handoffDeclared
            ? "preserve reported evidence and seek any separate product or release decision outside this helper"
            : planReady
              ? "follow the next legal serial transition or resolve reported record gaps"
              : "resolve the structural plan blockers without inventing product intent",
      });
    },

    async slice({ projectId, featureId, kind, id = null }) {
      const data = await loadFeature(validateProjectId(projectId), validateFeatureId(featureId));
      assertCoreIntegrity(data);
      if (!["contract", "events", "failures", "handoff", "maintenance", "plan", "task", "verification"].includes(kind)) fail("INVALID_INPUT", "slice kind is invalid");
      let content;
      if (kind === "contract") {
        content = { source: data.source, constitution: data.constitution, task_manifest: data.taskManifest, scope: data.scope, route: data.route, budgets: data.budgets, contract: data.contractDetails, code_anchors: data.codeAnchors, decision_refs: data.decisionRefs, assumptions: data.assumptions, open_questions: data.openQuestions };
      } else if (kind === "plan") {
        content = data.implementationPlan;
      } else if (kind === "events") {
        const selected = data.events.slice(-FEATURE_WORK_LIMITS.maxSliceEvents);
        content = { total: data.events.length, returned: selected.length, truncated: selected.length < data.events.length, events: selected };
      } else if (kind === "failures") {
        const failures = data.events.filter((event) => (event.kind === "attempt" && ["blocked", "failed"].includes(event.reported_status)) || (event.kind === "validation" && ["blocked", "fail"].includes(event.reported_result)));
        const selected = failures.slice(-FEATURE_WORK_LIMITS.maxSliceEvents);
        content = { total: failures.length, returned: selected.length, truncated: selected.length < failures.length, failures: selected };
      } else if (kind === "handoff") {
        const planHash = currentPlanHash(data);
        content = { feature_status: currentStatus(data), plan_sha256: planHash, maintenance: data.maintenance, completion_review: [...data.events].reverse().find((event) => event.kind === "completion-review" && event.plan_sha256 === planHash) ?? null, latest_attempts: data.plan.tasks.map((task) => latestAttempt(data.events, task.id, planHash) ?? null), latest_validations: data.plan.checks.map((check) => latestValidation(data.events, check.id, planHash) ?? null) };
      } else if (kind === "maintenance") {
        content = data.maintenance;
      } else if (kind === "verification") {
        content = { evidence_head: data.evidenceAnchor.event_head, events: data.verificationEvents };
      } else {
        if (!TASK_ID_PATTERN.test(id ?? "")) fail("INVALID_INPUT", "task slice requires --id TASK-NNN");
        const task = data.tasks.find((item) => item.id === id);
        if (!task) fail("INVALID_INPUT", "task id is not present in the current plan");
        const taskExecution = data.implementationPlan.task_execution.find((entry) => entry.task_id === id) ?? null;
        const checkIds = taskExecution?.check_ids ?? [];
        const taskEvents = data.events.filter((event) => event.task_id === id || (event.check_id && checkIds.includes(event.check_id)) || (Array.isArray(event.task_ids) && event.task_ids.includes(id)));
        content = {
          selector_version: 1,
          task_payload_sha256: taskPayloadSha256(task),
          exact_task: task,
          exact_specification_clauses: data.source.acceptance_scenarios.filter((scenario) => task.acceptance_ids.includes(scenario.id)),
          exact_constitution_clauses: data.constitution.rules.filter((rule) => task.constitution_rule_ids.includes(rule.id)),
          exact_plan_slice: taskExecution,
          exact_checks: data.implementationPlan.checks.filter((check) => checkIds.includes(check.id)),
          evidence_head: data.evidenceAnchor.event_head,
          relevant_evidence: taskEvents,
        };
      }
      const result = outputEnvelope("feature-context-slice", projectId, featureId, { slice_kind: kind, slice_id: id, content });
      if (jsonBytes(result) > FEATURE_WORK_LIMITS.maxPacketBytes) fail("OUTPUT_LIMIT", "the exact slice exceeds the bounded output limit; decompose the task instead of truncating or summarizing it");
      return result;
    },
  });
}
