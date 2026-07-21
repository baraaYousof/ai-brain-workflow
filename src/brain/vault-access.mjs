import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const BRAIN_AUTHORITY = "context-only";
export const PUBLIC_VAULT_ROOTS = Object.freeze([
  "00 System",
  "10 Architecture",
  "20 Templates",
  "40 Memories",
  "50 Decisions",
  "60 Projects",
  "70 Features",
]);
export const ALWAYS_PUBLIC_VAULT_ROOTS = Object.freeze(["20 Templates"]);

export const VAULT_LIMITS = Object.freeze({
  maxQueryChars: 1_000,
  maxSearchTerms: 32,
  maxResults: 8,
  defaultResults: 4,
  minOutputBytes: 2_000,
  maxOutputBytes: 24_000,
  defaultSearchBytes: 6_000,
  defaultReadBytes: 8_000,
  defaultContextBytes: 12_000,
  maxNoteBytes: 1_000_000,
  maxIndexedNotes: 5_000,
  maxPathChars: 500,
  maxSnippetChars: 480,
});

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
const TOKEN_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}_-]*/gu;
const SEARCH_STOP_TERMS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with",
]);
const NOTE_ACCESS_BRAIN_CODES = new Set([
  "INVALID_NOTE_FORMAT",
  "INVALID_PATH",
  "INVALID_UTF8",
  "LINKED_PATH_FORBIDDEN",
  "NOTE_NOT_FOUND",
  "NOTE_TOO_LARGE",
  "PATH_NOT_PUBLIC",
  "PATH_ESCAPE",
]);
const NOTE_UNAVAILABLE_FS_CODES = new Set([
  "EACCES",
  "EBUSY",
  "EIO",
  "EISDIR",
  "ELOOP",
  "ENAMETOOLONG",
  "ENOENT",
  "ENOTDIR",
  "EPERM",
]);

export class BrainAccessError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BrainAccessError";
    this.code = code;
  }
}

function isUnavailableNoteError(error) {
  return (
    (error instanceof BrainAccessError && NOTE_ACCESS_BRAIN_CODES.has(error.code)) ||
    NOTE_UNAVAILABLE_FS_CODES.has(error?.code)
  );
}

function noteNotAvailable() {
  return new BrainAccessError(
    "NOTE_NOT_AVAILABLE",
    "the requested note is unavailable in the current project scope",
  );
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function normalizeVaultPath(value) {
  return value.split(sep).join("/");
}

function isContained(root, target) {
  const child = relative(root, target);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function clampInteger(value, fallback, minimum, maximum, name) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new BrainAccessError(
      "INVALID_ARGUMENT",
      `${name} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

function normalizeForSearch(value) {
  return value.normalize("NFKC").toLocaleLowerCase("en-US");
}

export function normalizeRepositoryRemote(value) {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  if (candidate.length === 0 || /^[A-Za-z]:[\\/]/u.test(candidate)) return null;

  let host;
  let path;
  try {
    const url = new URL(candidate);
    if (!["git:", "http:", "https:", "ssh:"].includes(url.protocol)) return null;
    host = url.host;
    path = url.pathname;
  } catch {
    const scp = /^(?:[^@\s]+@)?([A-Za-z0-9.-]+):(.+)$/u.exec(candidate);
    const compact = /^([A-Za-z0-9.-]+)\/(.+)$/u.exec(candidate);
    const match = scp ?? compact;
    if (!match) return null;
    [, host, path] = match;
  }

  const normalizedPath = path.replace(/^\/+|\/+$/gu, "").replace(/\.git$/iu, "");
  if (!host || !normalizedPath || normalizedPath.includes("\\")) return null;
  return `${host.toLocaleLowerCase("en-US")}/${normalizedPath}`;
}

function tokenize(value) {
  const tokens = [...new Set(normalizeForSearch(value).match(TOKEN_PATTERN) ?? [])];
  const meaningful = tokens.filter((token) => !SEARCH_STOP_TERMS.has(token));
  return meaningful.length > 0 ? meaningful : tokens;
}

function countOccurrences(text, token, maximum) {
  let count = 0;
  let offset = 0;
  while (count < maximum) {
    const found = text.indexOf(token, offset);
    if (found === -1) break;
    count += 1;
    offset = found + Math.max(token.length, 1);
  }
  return count;
}

function safeSlice(text, maximum) {
  if (text.length <= maximum) return text;
  let output = text.slice(0, Math.max(0, maximum));
  const last = output.charCodeAt(output.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) output = output.slice(0, -1);
  return output;
}

function utf8Length(value) {
  return encoder.encode(value).length;
}

function safeSliceBytes(text, maximumBytes) {
  const bytes = encoder.encode(text);
  if (bytes.length <= maximumBytes) return text;

  let end = Math.max(0, maximumBytes);
  while (end > 0) {
    try {
      return decoder.decode(bytes.subarray(0, end));
    } catch {
      end -= 1;
    }
  }
  return "";
}

function jsonBytes(value) {
  return utf8Length(JSON.stringify(value));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseNote(text, path) {
  const normalized = text.replaceAll("\r\n", "\n");
  let frontmatter = "";
  let body = normalized;

  if (normalized.startsWith("---\n")) {
    const end = normalized.indexOf("\n---\n", 4);
    if (end !== -1) {
      frontmatter = normalized.slice(4, end);
      body = normalized.slice(end + 5);
    }
  }

  const properties = new Map();
  for (const line of frontmatter.split("\n")) {
    if (line.trim() === "" || /^\s/u.test(line)) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (!match) continue;
    const value = match[2].trim().replace(/^(["'])(.*)\1$/u, "$2");
    properties.set(match[1], value);
  }

  const title = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? path.replace(/\.md$/i, "");
  return { body, frontmatter, properties, title };
}

function parseNoteForAccess(text, path) {
  try {
    return parseNote(text, path);
  } catch {
    throw new BrainAccessError("INVALID_NOTE_FORMAT", "the requested note metadata is not readable");
  }
}

function makeSnippet(body, tokens) {
  const lower = normalizeForSearch(body);
  const positions = tokens.map((token) => lower.indexOf(token)).filter((index) => index >= 0);
  const first = positions.length === 0 ? 0 : Math.min(...positions);
  const start = Math.max(0, first - 120);
  const end = Math.min(body.length, start + VAULT_LIMITS.maxSnippetChars + 80);
  let snippet = body.slice(start, end).replace(/\s+/gu, " ").trim();
  if (start > 0) snippet = `…${snippet}`;
  if (end < body.length) snippet = `${snippet}…`;
  return safeSlice(snippet, VAULT_LIMITS.maxSnippetChars);
}

function assertPublicNotePath(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > VAULT_LIMITS.maxPathChars) {
    throw new BrainAccessError("INVALID_PATH", "path must be a non-empty bounded vault path");
  }
  if (path !== path.trim() || path.includes("\0") || path.includes("\\") || path.includes(":")) {
    throw new BrainAccessError("INVALID_PATH", "path must use canonical forward-slash vault syntax");
  }
  if (isAbsolute(path)) {
    throw new BrainAccessError("INVALID_PATH", "absolute note paths are not accepted");
  }

  const segments = path.split("/");
  if (
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === ".." || segment.startsWith("."),
    )
  ) {
    throw new BrainAccessError("INVALID_PATH", "hidden, empty, and traversal path segments are forbidden");
  }
  if (!path.toLowerCase().endsWith(".md")) {
    throw new BrainAccessError("INVALID_PATH", "only Markdown notes are readable");
  }

  const allowed = path === "Home.md" || PUBLIC_VAULT_ROOTS.includes(segments[0]);
  if (!allowed) {
    throw new BrainAccessError("PATH_NOT_PUBLIC", "the requested note is outside the public brain surface");
  }

  return segments;
}

async function assertNoLinkedComponents(root, segments) {
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    const metadata = await lstat(current).catch((error) => {
      if (error?.code === "ENOENT") {
        throw new BrainAccessError("NOTE_NOT_FOUND", "the requested note does not exist");
      }
      throw error;
    });
    if (metadata.isSymbolicLink()) {
      throw new BrainAccessError("LINKED_PATH_FORBIDDEN", "linked or reparse-point note paths are forbidden");
    }
  }
}

async function resolvePublicNote(root, path) {
  const segments = assertPublicNotePath(path);
  const candidate = resolve(root, ...segments);
  if (!isContained(root, candidate)) {
    throw new BrainAccessError("PATH_ESCAPE", "the requested note escapes the configured vault");
  }

  await assertNoLinkedComponents(root, segments);
  const canonical = await realpath(candidate);
  if (!isContained(root, canonical)) {
    throw new BrainAccessError("PATH_ESCAPE", "the requested note resolves outside the configured vault");
  }

  const metadata = await stat(canonical);
  if (!metadata.isFile()) {
    throw new BrainAccessError("INVALID_PATH", "the requested note is not a regular file");
  }
  if (metadata.size > VAULT_LIMITS.maxNoteBytes) {
    throw new BrainAccessError("NOTE_TOO_LARGE", "the requested note exceeds the public read limit");
  }
  return canonical;
}

async function readUtf8Note(root, path) {
  const canonical = await resolvePublicNote(root, path);
  const bytes = await readFile(canonical);
  if (bytes.length > VAULT_LIMITS.maxNoteBytes) {
    throw new BrainAccessError("NOTE_TOO_LARGE", "the requested note exceeds the public read limit");
  }
  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    throw new BrainAccessError("INVALID_UTF8", "the requested note is not valid UTF-8 Markdown");
  }
  return { bytes, text };
}

async function walkPublicDirectory(root, directoryName, output) {
  const directory = resolve(root, directoryName);
  const metadata = await lstat(directory).catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (!metadata) return;
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) return;

  async function visit(current) {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => compareText(left.name, right.name));

    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const entryPath = resolve(current, entry.name);
      if (!isContained(root, entryPath)) continue;
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        output.push(normalizeVaultPath(relative(root, entryPath)));
        if (output.length > VAULT_LIMITS.maxIndexedNotes) {
          throw new BrainAccessError("VAULT_TOO_LARGE", "the public brain surface exceeds its note limit");
        }
      }
    }
  }

  await visit(directory);
}

async function listPublicNotePaths(root) {
  const paths = [];
  const home = resolve(root, "Home.md");
  const homeMetadata = await lstat(home).catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (homeMetadata?.isFile() && !homeMetadata.isSymbolicLink()) paths.push("Home.md");

  for (const directory of PUBLIC_VAULT_ROOTS) {
    await walkPublicDirectory(root, directory, paths);
  }
  return paths.sort(compareText);
}

async function listProjectNotePaths(root) {
  const paths = [];
  await walkPublicDirectory(root, "60 Projects", paths);
  return paths.sort(compareText);
}

async function loadReadableNotes(root, paths) {
  const notes = [];
  let skippedNoteCount = 0;

  for (const path of paths) {
    try {
      const { bytes, text } = await readUtf8Note(root, path);
      notes.push({ bytes, path, text, ...parseNoteForAccess(text, path) });
    } catch (error) {
      if (!isUnavailableNoteError(error)) throw error;
      skippedNoteCount += 1;
    }
  }

  return { notes, skippedNoteCount };
}

async function canonicalWorkspaceRoots(workspaceRoots) {
  const canonical = [];
  for (const candidate of Array.isArray(workspaceRoots) ? workspaceRoots : []) {
    if (typeof candidate !== "string" || !isAbsolute(candidate)) continue;
    const resolved = await realpath(candidate).catch(() => null);
    if (!resolved) continue;
    const metadata = await stat(resolved).catch(() => null);
    if (metadata?.isDirectory()) canonical.push(resolved);
  }
  return [...new Set(canonical)].sort(compareText);
}

async function matchedProjectIds(notes, { workspaceRoots = [], repositoryRemotes = [] } = {}) {
  const canonicalRoots = await canonicalWorkspaceRoots(workspaceRoots);
  const normalizedRemotes = new Set(
    (Array.isArray(repositoryRemotes) ? repositoryRemotes : [])
      .map(normalizeRepositoryRemote)
      .filter(Boolean),
  );
  if (canonicalRoots.length === 0 && normalizedRemotes.size === 0) return new Set();

  const ids = new Set();
  for (const { path, properties } of notes.filter((note) => note.path.startsWith("60 Projects/"))) {
    const id = properties.get("id");
    const repository = properties.get("repository");
    const repositoryRemote = normalizeRepositoryRemote(properties.get("repository_remote"));
    if (!id) continue;

    if (repository && isAbsolute(repository)) {
      const repositoryRoot = await realpath(repository).catch(() => null);
      const metadata = repositoryRoot ? await stat(repositoryRoot).catch(() => null) : null;
      if (
        metadata?.isDirectory() &&
        canonicalRoots.some((workspaceRoot) => isContained(repositoryRoot, workspaceRoot))
      ) {
        ids.add(id);
        continue;
      }
    }

    if (repositoryRemote && normalizedRemotes.has(repositoryRemote)) ids.add(id);
  }
  return ids;
}

function isNoteInScope(path, note, projectIds) {
  if (path === "Home.md" || ALWAYS_PUBLIC_VAULT_ROOTS.some((root) => path.startsWith(`${root}/`))) return true;
  if (note.properties.get("scope") === "global") return true;
  if (path.startsWith("60 Projects/")) return projectIds.has(note.properties.get("id"));
  return projectIds.has(note.properties.get("project"));
}

function scoreNote(note, query, tokens) {
  const title = normalizeForSearch(note.title);
  const path = normalizeForSearch(note.path);
  const frontmatter = normalizeForSearch(note.frontmatter);
  const body = normalizeForSearch(note.body);
  let score = 0;

  if (title.includes(query)) score += 50;
  if (path.includes(query)) score += 30;
  if (frontmatter.includes(query)) score += 20;
  if (body.includes(query)) score += 8;

  const matched = [];
  for (const token of tokens) {
    const titleHits = countOccurrences(title, token, 3);
    const pathHits = countOccurrences(path, token, 3);
    const metadataHits = countOccurrences(frontmatter, token, 3);
    const bodyHits = countOccurrences(body, token, 5);
    if (titleHits + pathHits + metadataHits + bodyHits > 0) matched.push(token);
    score += titleHits * 12 + pathHits * 8 + metadataHits * 5 + bodyHits;
  }

  return { matched, score };
}

function validateQuery(query) {
  if (typeof query !== "string" || query.trim().length === 0) {
    throw new BrainAccessError("INVALID_ARGUMENT", "query must be a non-empty string");
  }
  if (query.length > VAULT_LIMITS.maxQueryChars || query.includes("\0")) {
    throw new BrainAccessError("INVALID_ARGUMENT", "query exceeds the public retrieval contract");
  }

  const value = query.trim();
  const normalized = normalizeForSearch(value);
  const tokens = tokenize(normalized).slice(0, VAULT_LIMITS.maxSearchTerms);
  if (tokens.length === 0) {
    throw new BrainAccessError("INVALID_ARGUMENT", "query must contain a searchable letter or number");
  }
  return { normalized, tokens, value };
}

function rankNotes(notes, normalizedQuery, tokens) {
  const ranked = [];
  for (const note of notes) {
    const { matched, score } = scoreNote(note, normalizedQuery, tokens);
    if (score === 0) continue;
    ranked.push({
      note,
      path: note.path,
      title: safeSlice(note.title, 200),
      score,
      matched_terms: matched.slice(0, VAULT_LIMITS.maxSearchTerms),
      snippet: makeSnippet(note.body, matched.length > 0 ? matched : tokens),
    });
  }
  ranked.sort((left, right) => right.score - left.score || compareText(left.path, right.path));
  return ranked;
}

function fitTextField(text, maximumBytes, buildPayload) {
  if (jsonBytes(buildPayload(text)) <= maximumBytes) return text;
  if (jsonBytes(buildPayload("")) > maximumBytes) return null;

  let low = 0;
  let high = utf8Length(text);
  let best = "";
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = safeSliceBytes(text, middle);
    if (jsonBytes(buildPayload(candidate)) <= maximumBytes) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

function fitSearchPayload(base, ranked, availableCount, maximumBytes) {
  const selected = [];

  for (const result of ranked) {
    const build = (snippet) => ({
      ...base,
      result_count: selected.length + 1,
      available_count: availableCount,
      truncated: selected.length + 1 < availableCount,
      results: [...selected, { ...result, snippet }],
    });
    const snippet = fitTextField(result.snippet, maximumBytes, build);
    if (snippet === null) break;
    selected.push({ ...result, snippet });
  }

  const payload = {
    ...base,
    result_count: selected.length,
    available_count: availableCount,
    truncated: selected.length < availableCount,
    results: selected,
  };
  if (jsonBytes(payload) > maximumBytes) {
    throw new BrainAccessError("OUTPUT_LIMIT", "the requested search output limit is too small");
  }
  return payload;
}

function buildContextPayload(base, selected, availableCount, perNoteBytes) {
  const notes = selected.map((result) => {
    const totalBytes = utf8Length(result.note.body);
    const content = safeSliceBytes(result.note.body, Math.min(totalBytes, perNoteBytes));
    const returnedBytes = utf8Length(content);
    return {
      path: result.path,
      title: result.title,
      score: result.score,
      matched_terms: result.matched_terms,
      sha256: sha256(result.note.bytes),
      total_bytes: totalBytes,
      returned_bytes: returnedBytes,
      truncated: returnedBytes < totalBytes,
      content,
    };
  });
  return {
    ...base,
    result_count: notes.length,
    available_count: availableCount,
    truncated: notes.length < availableCount || notes.some((note) => note.truncated),
    notes,
  };
}

function fitContextPayload(base, ranked, resultLimit, maximumBytes) {
  const selected = ranked.slice(0, resultLimit);
  while (selected.length > 0 && jsonBytes(buildContextPayload(base, selected, ranked.length, 0)) > maximumBytes) {
    selected.pop();
  }

  const empty = buildContextPayload(base, selected, ranked.length, 0);
  if (jsonBytes(empty) > maximumBytes) {
    throw new BrainAccessError("OUTPUT_LIMIT", "the requested context output limit is too small");
  }

  let low = 0;
  let high = selected.reduce((maximum, result) => Math.max(maximum, utf8Length(result.note.body)), 0);
  let best = empty;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = buildContextPayload(base, selected, ranked.length, middle);
    if (jsonBytes(candidate) <= maximumBytes) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

export async function createVaultAccess({ vaultRoot }) {
  if (typeof vaultRoot !== "string" || !isAbsolute(vaultRoot)) {
    throw new BrainAccessError("INVALID_VAULT_ROOT", "vaultRoot must be an absolute path");
  }

  const root = await realpath(vaultRoot).catch((error) => {
    if (error?.code === "ENOENT") {
      throw new BrainAccessError("INVALID_VAULT_ROOT", "the configured vault does not exist");
    }
    throw error;
  });
  if (!(await stat(root)).isDirectory()) {
    throw new BrainAccessError("INVALID_VAULT_ROOT", "the configured vault is not a directory");
  }

  async function loadScopedNotes(scope) {
    const paths = await listPublicNotePaths(root);
    const { notes, skippedNoteCount } = await loadReadableNotes(root, paths);
    const projectIds = await matchedProjectIds(notes, scope);
    return {
      notes: notes.filter((note) => isNoteInScope(note.path, note, projectIds)),
      projectIds,
      skippedNoteCount,
    };
  }

  function outputLimit(value, fallback) {
    return (
      clampInteger(
        value,
        fallback,
        VAULT_LIMITS.minOutputBytes,
        VAULT_LIMITS.maxOutputBytes,
        "max_bytes",
      ) - 1
    );
  }

  return Object.freeze({
    async status({ workspaceRoots = [], repositoryRemotes = [] } = {}) {
      const { notes, projectIds, skippedNoteCount } = await loadScopedNotes({ workspaceRoots, repositoryRemotes });
      return {
        kind: "brain-link-status",
        authority: BRAIN_AUTHORITY,
        acceptance_effect: null,
        read_only: true,
        canonical_memory_write: false,
        note_count: notes.length,
        skipped_note_count: skippedNoteCount,
        index_degraded: skippedNoteCount > 0,
        matched_project_ids: [...projectIds].sort(compareText),
        candidate_roots: ["Home.md", ...PUBLIC_VAULT_ROOTS.map((path) => `${path}/**`)],
        always_public_roots: ["Home.md", ...ALWAYS_PUBLIC_VAULT_ROOTS.map((path) => `${path}/**`)],
        scope_policy: "project notes require a registered canonical repository path or portable Git remote match",
        project_scope_source: "the requested workspace path and its normalized Git remote",
        excluded_roots: [
          "30 Proposals/**",
          "80 Benchmarks/**",
          "unmatched project memories/features/projects",
          "hidden paths",
          "all non-public roots",
        ],
        limits: { ...VAULT_LIMITS },
      };
    },

    async search({ query, maxResults, maxBytes, workspaceRoots = [], repositoryRemotes = [] } = {}) {
      const validated = validateQuery(query);
      const resultLimit = clampInteger(
        maxResults,
        VAULT_LIMITS.defaultResults,
        1,
        VAULT_LIMITS.maxResults,
        "max_results",
      );
      const maximumBytes = outputLimit(maxBytes, VAULT_LIMITS.defaultSearchBytes);
      const { notes, skippedNoteCount } = await loadScopedNotes({ workspaceRoots, repositoryRemotes });
      const ranked = rankNotes(notes, validated.normalized, validated.tokens);
      const bounded = ranked.slice(0, resultLimit).map(({ note: _note, ...result }) => result);
      return fitSearchPayload(
        {
          kind: "brain-search-results",
          authority: BRAIN_AUTHORITY,
          acceptance_effect: null,
          read_only: true,
          canonical_memory_write: false,
          query: validated.value,
          skipped_note_count: skippedNoteCount,
          index_degraded: skippedNoteCount > 0,
        },
        bounded,
        ranked.length,
        maximumBytes,
      );
    },

    async context({ task, maxResults, maxBytes, workspaceRoots = [], repositoryRemotes = [] } = {}) {
      const validated = validateQuery(task);
      const resultLimit = clampInteger(
        maxResults,
        VAULT_LIMITS.defaultResults,
        1,
        VAULT_LIMITS.maxResults,
        "max_results",
      );
      const maximumBytes = outputLimit(maxBytes, VAULT_LIMITS.defaultContextBytes);
      const { notes, skippedNoteCount } = await loadScopedNotes({ workspaceRoots, repositoryRemotes });
      const ranked = rankNotes(notes, validated.normalized, validated.tokens);
      return fitContextPayload(
        {
          kind: "brain-context-packet",
          authority: BRAIN_AUTHORITY,
          acceptance_effect: null,
          read_only: true,
          canonical_memory_write: false,
          task: validated.value,
          skipped_note_count: skippedNoteCount,
          index_degraded: skippedNoteCount > 0,
        },
        ranked,
        resultLimit,
        maximumBytes,
      );
    },

    async read({ path, maxBytes, workspaceRoots = [], repositoryRemotes = [] } = {}) {
      const maximumBytes = outputLimit(maxBytes, VAULT_LIMITS.defaultReadBytes);
      try {
        assertPublicNotePath(path);
      } catch (error) {
        if (error instanceof BrainAccessError && error.code === "PATH_NOT_PUBLIC") throw noteNotAvailable();
        throw error;
      }

      let bytes;
      let text;
      let parsed;
      try {
        ({ bytes, text } = await readUtf8Note(root, path));
        parsed = parseNoteForAccess(text, path);
      } catch (error) {
        if (isUnavailableNoteError(error)) throw noteNotAvailable();
        throw error;
      }

      let projectIds = new Set();
      if (!isNoteInScope(path, parsed, projectIds)) {
        const projectPaths = await listProjectNotePaths(root);
        const { notes: projectNotes } = await loadReadableNotes(root, projectPaths);
        projectIds = await matchedProjectIds(projectNotes, { workspaceRoots, repositoryRemotes });
      }
      if (!isNoteInScope(path, parsed, projectIds)) throw noteNotAvailable();

      const base = {
        kind: "brain-note",
        authority: BRAIN_AUTHORITY,
        acceptance_effect: null,
        read_only: true,
        canonical_memory_write: false,
        path,
        sha256: sha256(bytes),
        total_bytes: bytes.length,
      };
      const build = (content) => {
        const returnedBytes = utf8Length(content);
        return {
          ...base,
          returned_bytes: returnedBytes,
          truncated: returnedBytes < bytes.length,
          content,
        };
      };
      const content = fitTextField(text, maximumBytes, build);
      if (content === null) {
        throw new BrainAccessError("OUTPUT_LIMIT", "the requested read output limit is too small");
      }
      return build(content);
    },
  });
}
