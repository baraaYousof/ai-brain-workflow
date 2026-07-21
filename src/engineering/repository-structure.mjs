import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const MAX_FILE_BYTES = 512_000;
const REQUIRED_REVIEWER_FILES = Object.freeze(["README.md", "AGENTS.md", "PROJECT_CONSTITUTION.md"]);
const REQUIRED_COMMAND_KINDS = Object.freeze(["structure", "test"]);

export class RepositoryStructureError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RepositoryStructureError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new RepositoryStructureError(code, message);
}

function normalize(value) {
  const text = value.startsWith("\uFEFF") ? value.slice(1) : value;
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").normalize("NFC");
}

function contained(root, target) {
  const child = relative(root, target);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function portablePath(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 240 && !isAbsolute(value) && !value.includes("\\") && !/[:*?"<>|]/u.test(value) && !value.startsWith("/") && !value.endsWith("/") && value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

async function boundedText(path, label) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata?.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_FILE_BYTES) fail("INVALID_REPOSITORY_FILE", `${label} must be a bounded regular file`);
  return normalize(await readFile(path, "utf8"));
}

function extractLayout(markdown) {
  const matches = [...markdown.matchAll(/```json brain-repository-layout\n([\s\S]*?)\n```/gu)];
  if (matches.length !== 1) fail("INVALID_PROJECT_CONSTITUTION", "PROJECT_CONSTITUTION.md must contain exactly one brain-repository-layout block");
  try {
    return JSON.parse(matches[0][1]);
  } catch {
    fail("INVALID_PROJECT_CONSTITUTION", "brain-repository-layout must contain valid JSON");
  }
}

async function requirePath(root, path, kind) {
  if (!portablePath(path)) fail("INVALID_DECLARED_PATH", `${path} is not a portable repository-relative path`);
  const target = resolve(root, ...path.split("/"));
  if (!contained(root, target)) fail("PATH_ESCAPE", `${path} escapes the repository`);
  const metadata = await lstat(target).catch(() => null);
  if (!metadata || metadata.isSymbolicLink() || (kind === "file" ? !metadata.isFile() : !metadata.isDirectory())) {
    fail("MISSING_DECLARED_PATH", `${path} is not the declared regular ${kind}`);
  }
  const canonical = await realpath(target);
  if (!contained(root, canonical)) fail("PATH_ESCAPE", `${path} resolves outside the repository`);
}

function validateLayout(layout) {
  if (!layout || typeof layout !== "object" || Array.isArray(layout) || layout.version !== 1) fail("INVALID_REPOSITORY_LAYOUT", "repository layout version must equal 1");
  for (const field of ["technology_stack", "reviewer_files", "source_roots", "test_roots", "entrypoints", "commands"]) {
    if (!Array.isArray(layout[field]) || layout[field].length === 0) fail("INVALID_REPOSITORY_LAYOUT", `${field} must be a non-empty array`);
  }
  for (const required of REQUIRED_REVIEWER_FILES) if (!layout.reviewer_files.includes(required)) fail("MISSING_REVIEWER_FILE", `${required} must be declared for human review`);
  if (!portablePath(layout.architecture_map) || !layout.reviewer_files.includes(layout.architecture_map)) fail("INVALID_ARCHITECTURE_MAP", "architecture_map must be a declared reviewer file");
  for (const side of ["frontend", "backend"]) {
    const boundary = layout[side];
    if (!boundary || typeof boundary.applicable !== "boolean") fail("INVALID_COMPONENT_BOUNDARY", `${side} applicability is missing`);
    if (boundary.applicable && (!portablePath(boundary.root) || !layout.source_roots.includes(boundary.root) || boundary.not_applicable_reason !== null)) fail("INVALID_COMPONENT_BOUNDARY", `applicable ${side} requires a declared source root`);
    if (!boundary.applicable && (boundary.root !== null || typeof boundary.not_applicable_reason !== "string" || boundary.not_applicable_reason.trim().length === 0)) fail("INVALID_COMPONENT_BOUNDARY", `non-applicable ${side} requires a specific reason`);
  }
  for (const kind of REQUIRED_COMMAND_KINDS) {
    const command = layout.commands.find((entry) => entry?.kind === kind);
    if (!command?.applicable || typeof command.command !== "string" || command.command.trim().length === 0) fail("MISSING_REQUIRED_COMMAND", `${kind} must be an applicable command`);
  }
  return layout;
}

function commandScript(command) {
  if (command === "npm test") return "test";
  const match = /^npm run ([a-z0-9:-]+)$/u.exec(command);
  return match?.[1] ?? null;
}

export async function checkRepositoryStructure({ repository }) {
  if (typeof repository !== "string" || !isAbsolute(repository)) fail("INVALID_REPOSITORY", "repository must be an absolute directory");
  const root = await realpath(repository).catch(() => null);
  const rootMetadata = root ? await lstat(root).catch(() => null) : null;
  if (!rootMetadata?.isDirectory()) fail("INVALID_REPOSITORY", "repository must be an absolute directory");
  const constitution = await boundedText(resolve(root, "PROJECT_CONSTITUTION.md"), "PROJECT_CONSTITUTION.md");
  const layout = validateLayout(extractLayout(constitution));
  for (const path of new Set([...layout.reviewer_files, ...layout.entrypoints.map((entry) => entry.path)])) await requirePath(root, path, "file");
  for (const path of new Set([...layout.source_roots, ...layout.test_roots])) await requirePath(root, path, "directory");
  const packageJson = JSON.parse(await boundedText(resolve(root, "package.json"), "package.json"));
  for (const entry of layout.commands.filter((command) => command.applicable)) {
    const script = commandScript(entry.command);
    if (script && typeof packageJson.scripts?.[script] !== "string") fail("UNRESOLVED_ENGINEERING_COMMAND", `${entry.command} is not declared in package.json`);
  }
  return {
    kind: "repository-structure-check",
    authority: "structural-only",
    semantic_quality_verified: false,
    repository: root,
    layout_version: layout.version,
    reviewer_file_count: layout.reviewer_files.length,
    source_root_count: layout.source_roots.length,
    test_root_count: layout.test_roots.length,
    entrypoint_count: layout.entrypoints.length,
    status: "pass",
  };
}
