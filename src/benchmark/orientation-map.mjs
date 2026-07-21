import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, posix, relative, resolve, sep } from "node:path";

export const ORIENTATION_MAP_ALGORITHM = "uniform-orientation-map-v2";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".next",
  ".turbo",
  ".yarn",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "target",
]);
const PARSEABLE_EXTENSIONS = new Set([
  ".cjs",
  ".css",
  ".cts",
  ".html",
  ".js",
  ".json",
  ".jsx",
  ".md",
  ".mjs",
  ".mts",
  ".scss",
  ".toml",
  ".ts",
  ".tsx",
  ".vue",
  ".yaml",
  ".yml",
]);
const PARSEABLE_NAMES = new Set([
  "dockerfile",
  "license",
  "makefile",
  "readme",
]);
const RESOLUTION_EXTENSIONS = [
  "",
  ".mjs",
  ".js",
  ".cjs",
  ".mts",
  ".ts",
  ".cts",
  ".jsx",
  ".tsx",
  ".json",
];
const MAX_PARSE_BYTES = 1_000_000;

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function hashFile(path) {
  return await new Promise((resolveHash, rejectHash) => {
    const digest = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => digest.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", () => resolveHash(digest.digest("hex")));
  });
}

function toRepositoryPath(repositoryRoot, path) {
  return relative(repositoryRoot, path).split(sep).join("/");
}

function isSensitivePath(path) {
  const name = basename(path).toLowerCase();
  const extension = extname(name);
  return (
    name === ".env" ||
    name.startsWith(".env.") ||
    [".cer", ".crt", ".key", ".p12", ".pfx", ".pem"].includes(extension)
  );
}

function canParse(path, size) {
  if (size > MAX_PARSE_BYTES || isSensitivePath(path)) return false;
  const name = basename(path).toLowerCase();
  const stem = name.includes(".") ? name.slice(0, name.indexOf(".")) : name;
  return PARSEABLE_EXTENSIONS.has(extname(name)) || PARSEABLE_NAMES.has(stem);
}

async function walkFiles(repositoryRoot, currentDirectory = repositoryRoot) {
  const entries = (await readdir(currentDirectory, { withFileTypes: true })).sort(
    (left, right) => compareText(left.name, right.name),
  );
  const files = [];

  for (const entry of entries) {
    const path = resolve(currentDirectory, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) {
        files.push(...(await walkFiles(repositoryRoot, path)));
      }
      continue;
    }
    if (!entry.isFile()) continue;

    const repositoryPath = toRepositoryPath(repositoryRoot, path);
    if (repositoryPath.startsWith("../") || repositoryPath === "..") {
      throw new Error(`Repository walk escaped its root: ${path}`);
    }
    files.push(path);
  }

  return files;
}

function collectMatches(text, expression, group = 1) {
  const matches = [];
  for (const match of text.matchAll(expression)) {
    if (match[group]) matches.push(match[group]);
  }
  return matches;
}

function extractImports(text) {
  const imports = [
    ...collectMatches(
      text,
      /(?:import|export)\s+(?:[^"'()]*?\s+from\s*)?["']([^"']+)["']/g,
    ),
    ...collectMatches(text, /import\s*\(\s*["']([^"']+)["']\s*\)/g),
    ...collectMatches(text, /require\s*\(\s*["']([^"']+)["']\s*\)/g),
  ];
  return Array.from(new Set(imports)).sort(compareText);
}

function extractExports(text) {
  const exports = [
    ...collectMatches(
      text,
      /export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    ),
    ...collectMatches(text, /(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g),
  ];

  for (const block of collectMatches(text, /export\s*\{([^}]+)\}/g)) {
    for (const entry of block.split(",")) {
      const name = entry.trim().split(/\s+as\s+/i).at(-1);
      if (/^[A-Za-z_$][\w$]*$/.test(name ?? "")) exports.push(name);
    }
  }
  return Array.from(new Set(exports)).sort(compareText);
}

function extractHeadings(text, extension) {
  if (extension !== ".md") return [];
  return collectMatches(text, /^#{1,3}\s+(.+)$/gm)
    .map((heading) => heading.trim())
    .slice(0, 24);
}

function extractDocstrings(text) {
  const docstrings = [];
  for (const match of text.matchAll(/\/\*\*([\s\S]*?)\*\//g)) {
    const normalized = match[1]
      .split("\n")
      .map((line) => line.replace(/^\s*\*?\s?/, "").trim())
      .filter((line) => line !== "" && !line.startsWith("@"))
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 280);
    if (normalized) docstrings.push(normalized);
    if (docstrings.length >= 12) break;
  }
  return docstrings;
}

function gitValue(repositoryRoot, arguments_) {
  const result = spawnSync("git", arguments_, {
    cwd: repositoryRoot,
    encoding: "utf8",
    windowsHide: true,
  });
  return result.status === 0 ? result.stdout.trim() || null : null;
}

function sanitizeRemote(remote) {
  if (!remote) return null;
  return remote.replace(/^(https?:\/\/)[^/@]+@/i, "$1");
}

function getImportTarget(mapping) {
  if (typeof mapping === "string") return mapping;
  if (Array.isArray(mapping)) {
    return mapping.map(getImportTarget).find(Boolean) ?? null;
  }
  if (mapping && typeof mapping === "object") {
    for (const key of ["import", "node", "default"]) {
      const target = getImportTarget(mapping[key]);
      if (target) return target;
    }
  }
  return null;
}

function expandPackageAlias(specifier, packageImports) {
  for (const key of Object.keys(packageImports).sort(compareText)) {
    const target = getImportTarget(packageImports[key]);
    if (!target) continue;
    if (key === specifier) return target;
    const wildcardIndex = key.indexOf("*");
    if (wildcardIndex === -1) continue;
    const prefix = key.slice(0, wildcardIndex);
    const suffix = key.slice(wildcardIndex + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    const match = specifier.slice(prefix.length, specifier.length - suffix.length || undefined);
    return target.replace("*", match);
  }
  return null;
}

function resolveImport(fromPath, specifier, filePaths, packageImports) {
  let candidate;
  if (specifier.startsWith(".")) {
    candidate = posix.normalize(posix.join(posix.dirname(fromPath), specifier));
  } else if (specifier.startsWith("#")) {
    const expanded = expandPackageAlias(specifier, packageImports);
    if (!expanded?.startsWith(".")) return null;
    candidate = posix.normalize(expanded.replace(/^\.\//, ""));
  } else {
    return null;
  }

  candidate = candidate.replace(/^\.\//, "");
  for (const extension of RESOLUTION_EXTENSIONS) {
    const direct = `${candidate}${extension}`;
    if (filePaths.has(direct)) return direct;
  }
  for (const extension of RESOLUTION_EXTENSIONS.slice(1)) {
    const indexPath = posix.join(candidate, `index${extension}`);
    if (filePaths.has(indexPath)) return indexPath;
  }
  return null;
}

function sortObject(object) {
  return Object.fromEntries(Object.entries(object).sort(([left], [right]) => compareText(left, right)));
}

function collectDirectories(files) {
  const directories = new Map();
  for (const file of files) {
    const directory = posix.dirname(file.path) === "." ? "." : posix.dirname(file.path);
    const aggregate = directories.get(directory) ?? {
      path: directory,
      file_count: 0,
      bytes: 0,
      extensions: {},
    };
    aggregate.file_count += 1;
    aggregate.bytes += file.bytes;
    const extension = file.extension || "[none]";
    aggregate.extensions[extension] = (aggregate.extensions[extension] ?? 0) + 1;
    directories.set(directory, aggregate);
  }
  return Array.from(directories.values())
    .map((directory) => ({ ...directory, extensions: sortObject(directory.extensions) }))
    .sort((left, right) => compareText(left.path, right.path));
}

async function readPackageMetadata(repositoryRoot) {
  try {
    const packageJson = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
    return {
      name: packageJson.name ?? null,
      version: packageJson.version ?? null,
      type: packageJson.type ?? null,
      scripts: sortObject(packageJson.scripts ?? {}),
      imports: packageJson.imports ?? {},
      export_keys:
        packageJson.exports && typeof packageJson.exports === "object"
          ? Object.keys(packageJson.exports).sort(compareText)
          : [],
    };
  } catch {
    return { name: null, version: null, type: null, scripts: {}, imports: {}, export_keys: [] };
  }
}

export function verifyOrientationMap(map) {
  if (!map || typeof map !== "object" || typeof map.artifact_sha256 !== "string") return false;
  const { artifact_sha256: expectedHash, ...body } = map;
  return sha256(JSON.stringify(body)) === expectedHash;
}

export async function buildOrientationMap(repositoryPath) {
  const repositoryRoot = await realpath(resolve(repositoryPath));
  if (!(await lstat(repositoryRoot)).isDirectory()) {
    throw new Error(`Repository is not a directory: ${repositoryRoot}`);
  }

  const packageMetadata = await readPackageMetadata(repositoryRoot);
  const paths = await walkFiles(repositoryRoot);
  const files = [];

  for (const path of paths) {
    const stats = await lstat(path);
    const repositoryFilePath = toRepositoryPath(repositoryRoot, path);
    const extension = extname(repositoryFilePath).toLowerCase();
    const parsed = canParse(path, stats.size);
    let imports = [];
    let exports = [];
    let headings = [];
    let docstrings = [];

    if (parsed) {
      const buffer = await readFile(path);
      if (!buffer.includes(0)) {
        const text = buffer.toString("utf8");
        imports = extractImports(text);
        exports = extractExports(text);
        headings = extractHeadings(text, extension);
        docstrings = extractDocstrings(text);
      }
    }

    files.push({
      id: `file:${repositoryFilePath}`,
      path: repositoryFilePath,
      extension,
      bytes: stats.size,
      sha256: await hashFile(path),
      parsed: parsed && !isSensitivePath(path),
      imports,
      resolved_imports: [],
      exports,
      headings,
      docstrings,
    });
  }

  files.sort((left, right) => compareText(left.path, right.path));
  const filePaths = new Set(files.map((file) => file.path));
  for (const file of files) {
    file.resolved_imports = Array.from(
      new Set(
        file.imports
          .map((specifier) =>
            resolveImport(file.path, specifier, filePaths, packageMetadata.imports),
          )
          .filter(Boolean),
      ),
    ).sort(compareText);
  }

  const commit = gitValue(repositoryRoot, ["rev-parse", "HEAD"]);
  const status = gitValue(repositoryRoot, ["status", "--porcelain", "--untracked-files=no"]);
  const contentHash = sha256(
    JSON.stringify(files.map(({ path, sha256: fileHash }) => [path, fileHash])),
  );
  const body = {
    schema_version: 1,
    algorithm: ORIENTATION_MAP_ALGORITHM,
    repository: {
      name: packageMetadata.name ?? basename(repositoryRoot),
      version: packageMetadata.version,
      remote: sanitizeRemote(gitValue(repositoryRoot, ["remote", "get-url", "origin"])),
      commit,
      dirty: Boolean(status),
      content_sha256: contentHash,
    },
    extraction: {
      source_bodies_stored: false,
      api_documentation_stored: "bounded-jsdoc",
      ignored_directories: Array.from(IGNORED_DIRECTORIES).sort(compareText),
      max_parse_bytes: MAX_PARSE_BYTES,
      sensitive_files_parsed: false,
    },
    package: {
      type: packageMetadata.type,
      scripts: packageMetadata.scripts,
      export_keys: packageMetadata.export_keys,
    },
    directories: collectDirectories(files),
    files,
  };

  return { ...body, artifact_sha256: sha256(JSON.stringify(body)) };
}
