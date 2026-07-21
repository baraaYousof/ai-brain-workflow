import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, "..");
const vaultRoot = resolve(repositoryRoot, "vault");
const errors = [];
const warnings = [];

function reportError(file, message) {
  errors.push(`${relative(repositoryRoot, file)}: ${message}`);
}

function reportWarning(file, message) {
  warnings.push(`${relative(repositoryRoot, file)}: ${message}`);
}

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = [];

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      paths.push(...(await walk(path)));
    } else if (entry.isFile()) {
      paths.push(path);
    }
  }

  return paths;
}

function normalizeVaultPath(path) {
  return path.split(sep).join("/");
}

function parseFrontmatter(text, file) {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) {
    reportError(file, "missing YAML frontmatter");
    return null;
  }

  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const end = lines.indexOf("---", 1);
  if (end === -1) {
    reportError(file, "frontmatter is not closed");
    return null;
  }

  const properties = new Map();
  for (const line of lines.slice(1, end)) {
    if (line.trim() === "" || line.trimStart().startsWith("#") || /^\s/.test(line)) {
      continue;
    }

    const match = /^([A-Za-z0-9_-]+):(?:\s*(.*))?$/.exec(line);
    if (!match) {
      reportError(file, `invalid top-level frontmatter line: ${line}`);
      continue;
    }

    const [, key, value = ""] = match;
    if (properties.has(key)) {
      reportError(file, `duplicate frontmatter property: ${key}`);
    }
    properties.set(key, value.trim());
  }

  for (const required of ["id", "kind", "status", "tags"]) {
    if (!properties.has(required)) {
      reportError(file, `missing required frontmatter property: ${required}`);
    }
  }

  return properties;
}

function buildLinkIndex(files) {
  const index = new Map();

  for (const file of files) {
    const extension = extname(file).toLowerCase();
    if (![".md", ".base", ".canvas"].includes(extension)) continue;

    const relativePath = normalizeVaultPath(relative(vaultRoot, file));
    const withoutExtension = relativePath.slice(0, -extension.length);
    const names = new Set([
      relativePath.toLowerCase(),
      withoutExtension.toLowerCase(),
      basename(relativePath).toLowerCase(),
      basename(withoutExtension).toLowerCase(),
    ]);

    for (const name of names) {
      const matches = index.get(name) ?? [];
      matches.push(file);
      index.set(name, matches);
    }
  }

  return index;
}

function validateWikiLinks(text, file, linkIndex) {
  if (normalizeVaultPath(relative(vaultRoot, file)).startsWith("20 Templates/")) {
    return;
  }

  const links = text.matchAll(/!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g);
  for (const link of links) {
    const target = link[1].trim().replaceAll("\\", "/").toLowerCase();
    if (!target) continue;

    const matches = linkIndex.get(target) ?? [];
    if (matches.length === 0) {
      reportError(file, `unresolved wikilink: [[${link[1]}]]`);
    } else if (matches.length > 1 && !target.includes("/")) {
      reportWarning(file, `ambiguous wikilink target: [[${link[1]}]]`);
    }
  }
}

function validateCanvas(text, file) {
  let canvas;
  try {
    canvas = JSON.parse(text);
  } catch (error) {
    reportError(file, `invalid JSON: ${error.message}`);
    return;
  }

  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
  const edges = Array.isArray(canvas.edges) ? canvas.edges : [];
  const ids = new Set();
  const nodeIds = new Set();
  const sides = new Set(["top", "right", "bottom", "left"]);
  const ends = new Set(["none", "arrow"]);
  const nodeTypes = new Set(["text", "file", "link", "group"]);

  for (const item of [...nodes, ...edges]) {
    if (typeof item.id !== "string" || !/^[0-9a-f]{16}$/.test(item.id)) {
      reportError(file, `invalid 16-character hexadecimal ID: ${String(item.id)}`);
      continue;
    }
    if (ids.has(item.id)) reportError(file, `duplicate canvas ID: ${item.id}`);
    ids.add(item.id);
  }

  for (const node of nodes) {
    nodeIds.add(node.id);
    if (!nodeTypes.has(node.type)) reportError(file, `invalid node type on ${node.id}`);
    for (const property of ["x", "y", "width", "height"]) {
      if (!Number.isInteger(node[property])) reportError(file, `${node.id} has invalid ${property}`);
    }
    if (node.type === "text" && typeof node.text !== "string") {
      reportError(file, `${node.id} is a text node without text`);
    }
    if (node.type === "file") {
      if (typeof node.file !== "string") {
        reportError(file, `${node.id} is a file node without a file path`);
      } else if (!existsSync(resolve(vaultRoot, node.file))) {
        reportError(file, `${node.id} references a missing file: ${node.file}`);
      }
    }
    if (node.type === "link" && typeof node.url !== "string") {
      reportError(file, `${node.id} is a link node without a URL`);
    }
  }

  for (const edge of edges) {
    if (!nodeIds.has(edge.fromNode)) reportError(file, `${edge.id} has missing fromNode ${edge.fromNode}`);
    if (!nodeIds.has(edge.toNode)) reportError(file, `${edge.id} has missing toNode ${edge.toNode}`);
    if (edge.fromSide && !sides.has(edge.fromSide)) reportError(file, `${edge.id} has invalid fromSide`);
    if (edge.toSide && !sides.has(edge.toSide)) reportError(file, `${edge.id} has invalid toSide`);
    if (edge.fromEnd && !ends.has(edge.fromEnd)) reportError(file, `${edge.id} has invalid fromEnd`);
    if (edge.toEnd && !ends.has(edge.toEnd)) reportError(file, `${edge.id} has invalid toEnd`);
  }
}

function validateBase(text, file) {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (text.includes("\t")) reportError(file, "tabs are not valid indentation for Base YAML");
  if (!lines.some((line) => line === "filters:")) reportError(file, "missing top-level filters");
  if (!lines.some((line) => line === "views:")) reportError(file, "missing top-level views");

  let viewCount = 0;
  for (const [index, line] of lines.entries()) {
    const leadingSpaces = line.length - line.trimStart().length;
    if (leadingSpaces % 2 !== 0) reportError(file, `line ${index + 1} has odd indentation`);
    if (/^\s*- type: /.test(line)) viewCount += 1;

    const quoteCount = (line.match(/'/g) ?? []).length;
    if (quoteCount % 2 !== 0) reportError(file, `line ${index + 1} has unbalanced single quotes`);

    for (const match of line.matchAll(/file\.inFolder\("([^"]+)"\)/g)) {
      const folder = resolve(vaultRoot, match[1]);
      if (!existsSync(folder)) reportError(file, `filter references a missing folder: ${match[1]}`);
    }
  }

  if (viewCount === 0) reportError(file, "defines no views");
  if (/formula\.[A-Za-z0-9_-]+/.test(text) && !lines.some((line) => line === "formulas:")) {
    reportError(file, "references a formula without a formulas section");
  }
}

if (!(await stat(vaultRoot)).isDirectory()) {
  throw new Error(`Vault directory does not exist: ${vaultRoot}`);
}

const files = await walk(vaultRoot);
const markdownFiles = files.filter((file) => extname(file).toLowerCase() === ".md");
const baseFiles = files.filter((file) => extname(file).toLowerCase() === ".base");
const canvasFiles = files.filter((file) => extname(file).toLowerCase() === ".canvas");
const linkIndex = buildLinkIndex(files);
const noteIds = new Map();

for (const file of markdownFiles) {
  const text = await readFile(file, "utf8");
  const frontmatter = parseFrontmatter(text, file);
  if (frontmatter) {
    const id = frontmatter.get("id")?.replace(/^['"]|['"]$/g, "");
    if (id) {
      const previous = noteIds.get(id);
      if (previous) reportError(file, `duplicate note id ${id}; first used by ${relative(repositoryRoot, previous)}`);
      noteIds.set(id, file);
    }
  }
  validateWikiLinks(text, file, linkIndex);
}

for (const file of baseFiles) {
  validateBase(await readFile(file, "utf8"), file);
}

for (const file of canvasFiles) {
  validateCanvas(await readFile(file, "utf8"), file);
}

const summary = {
  vault: vaultRoot,
  markdown: markdownFiles.length,
  bases: baseFiles.length,
  canvases: canvasFiles.length,
  errors: errors.length,
  warnings: warnings.length,
};

console.log(JSON.stringify(summary, null, 2));
for (const warning of warnings) console.warn(`WARNING ${warning}`);
for (const error of errors) console.error(`ERROR ${error}`);

if (errors.length > 0) process.exitCode = 1;
