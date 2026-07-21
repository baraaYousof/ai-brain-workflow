import { sha256, verifyOrientationMap } from "./orientation-map.mjs";

export const ORIENTATION_RETRIEVAL_ALGORITHM = "lexical-graph-v2";

const STOPWORDS = new Set([
  "add",
  "after",
  "all",
  "and",
  "are",
  "as",
  "at",
  "by",
  "before",
  "both",
  "built",
  "change",
  "code",
  "configuration",
  "conventions",
  "cruiser",
  "dependencies",
  "dependency",
  "does",
  "each",
  "existing",
  "feature",
  "file",
  "fix",
  "following",
  "for",
  "from",
  "has",
  "have",
  "if",
  "in",
  "into",
  "is",
  "it",
  "get",
  "module",
  "modules",
  "must",
  "not",
  "normal",
  "of",
  "one",
  "only",
  "or",
  "original",
  "output",
  "preserve",
  "public",
  "repository",
  "result",
  "results",
  "return",
  "runtime",
  "source",
  "sources",
  "should",
  "still",
  "task",
  "test",
  "tests",
  "that",
  "than",
  "the",
  "their",
  "then",
  "this",
  "through",
  "to",
  "use",
  "value",
  "values",
  "when",
  "where",
  "which",
  "with",
  "without",
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function tokenize(text, minimumLength) {
  const expanded = String(text)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  return (expanded.match(/[a-z0-9]+/g) ?? []).filter(
    (token) => token.length >= minimumLength && !STOPWORDS.has(token),
  );
}

function queryTokenWeights(query, minimumLength, config) {
  const weights = new Map();
  const add = (text, weight) => {
    for (const token of tokenize(text, minimumLength)) {
      weights.set(token, Math.max(weights.get(token) ?? 0, weight));
    }
  };

  add(query, config.query_weights.body);
  for (const heading of query.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    add(heading[1], config.query_weights.heading);
  }
  for (const code of query.matchAll(/`([^`]+)`/g)) {
    if (
      /^[A-Za-z_$][A-Za-z0-9_.$/-]*(?:(?:\(\.\.\.\))|(?:\s*:\s*(?:true|false|null|\d+)))?$/.test(
        code[1],
      )
    ) {
      add(code[1], config.query_weights.identifier);
    }
  }
  return weights;
}

function validateConfig(config) {
  if (config?.schema_version !== 1) throw new Error("Retrieval config schema_version must equal 1");
  if (config.algorithm !== ORIENTATION_RETRIEVAL_ALGORITHM) {
    throw new Error(`Unsupported retrieval algorithm: ${String(config.algorithm)}`);
  }
  for (const key of [
    "limit",
    "primary_limit",
    "anchor_limit",
    "neighbor_hops",
    "max_neighbors_per_primary",
    "max_relations_per_slice",
  ]) {
    if (!Number.isInteger(config[key]) || config[key] < 0) {
      throw new Error(`Retrieval config ${key} must be a non-negative integer`);
    }
  }
  if (config.limit === 0 || config.primary_limit > config.limit) {
    throw new Error("Retrieval config requires 0 < primary_limit <= limit");
  }
  if (!Array.isArray(config.anchor_roots) || !config.anchor_roots.every((root) => typeof root === "string")) {
    throw new Error("anchor_roots must be an array of path strings");
  }
  if (config.neighbor_hops !== 1) {
    throw new Error("lexical-graph-v2 supports exactly one neighbor hop");
  }
  for (const key of ["path", "export", "import", "documentation", "heading", "extension"]) {
    if (typeof config.weights?.[key] !== "number" || config.weights[key] < 0) {
      throw new Error(`Retrieval weight ${key} must be a non-negative number`);
    }
  }
  for (const key of ["source", "test", "documentation", "fixture", "generated", "other"]) {
    const multiplier = config.path_class_multipliers?.[key];
    if (typeof multiplier !== "number" || multiplier < 0 || multiplier > 1) {
      throw new Error(`Path class multiplier ${key} must be between 0 and 1`);
    }
  }
  for (const key of ["diversity_penalty", "same_directory_penalty"]) {
    if (typeof config[key] !== "number" || config[key] < 0 || config[key] > 1) {
      throw new Error(`${key} must be between 0 and 1`);
    }
  }
  for (const key of ["body", "heading", "identifier"]) {
    const weight = config.query_weights?.[key];
    if (typeof weight !== "number" || weight < 0) {
      throw new Error(`Query weight ${key} must be a non-negative number`);
    }
  }
  if (
    typeof config.partial_match_multiplier !== "number" ||
    config.partial_match_multiplier < 0 ||
    config.partial_match_multiplier > 1
  ) {
    throw new Error("partial_match_multiplier must be between 0 and 1");
  }
}

function fieldTokens(file, minimumLength) {
  return {
    path: tokenize(file.path, minimumLength),
    export: file.exports.flatMap((value) => tokenize(value, minimumLength)),
    import: file.imports.flatMap((value) => tokenize(value, minimumLength)),
    documentation: (file.docstrings ?? []).flatMap((value) => tokenize(value, minimumLength)),
    heading: file.headings.flatMap((value) => tokenize(value, minimumLength)),
    extension: tokenize(file.extension, minimumLength),
  };
}

function partialSimilarity(queryToken, fieldToken, multiplier) {
  if (queryToken === fieldToken) return 1;
  const lengthRatio = Math.min(queryToken.length, fieldToken.length) / Math.max(queryToken.length, fieldToken.length);
  if (
    Math.min(queryToken.length, fieldToken.length) >= 4 &&
    lengthRatio >= 0.65 &&
    (queryToken.startsWith(fieldToken) || fieldToken.startsWith(queryToken))
  ) {
    return multiplier;
  }
  return 0;
}

function buildDocumentFrequency(fileTokenFields) {
  const frequency = new Map();
  for (const fields of fileTokenFields.values()) {
    const documentTokens = new Set(Object.values(fields).flat());
    for (const token of documentTokens) {
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
    }
  }
  return frequency;
}

function classifyPath(path) {
  if (/(?:^|\/)(?:__fixtures__|__mocks__|fixtures?|mocks?)(?:\/|$)/.test(path)) {
    return "fixture";
  }
  if (/\.validate\.mjs$/.test(path) || /^src\/schema\/.*\.schema\.json$/.test(path)) {
    return "generated";
  }
  if (/^(?:test|tests)\//.test(path) || /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(path)) {
    return "test";
  }
  if (/^(?:doc|docs)\//.test(path) || /\.md$/.test(path)) return "documentation";
  if (/^(?:bin|configs|src|tools|types)\//.test(path)) return "source";
  return "other";
}

function scoreFile(queryWeights, fields, frequency, documentCount, path, config) {
  let score = 0;
  const matches = [];

  for (const [queryToken, queryWeight] of queryWeights) {
    let tokenScore = 0;
    let matchedField = null;
    let matchedToken = null;

    for (const [field, tokens] of Object.entries(fields)) {
      for (const fieldToken of tokens) {
        const similarity = partialSimilarity(
          queryToken,
          fieldToken,
          config.partial_match_multiplier,
        );
        const candidate = similarity * config.weights[field];
        if (candidate > tokenScore) {
          tokenScore = candidate;
          matchedField = field;
          matchedToken = fieldToken;
        }
      }
    }

    if (tokenScore > 0) {
      const matchedFrequency = frequency.get(matchedToken) ?? 0;
      const inverseDocumentFrequency = Math.log((documentCount + 1) / (matchedFrequency + 1)) + 1;
      score += tokenScore * inverseDocumentFrequency * queryWeight;
      matches.push({
        query: queryToken,
        query_weight: queryWeight,
        field: matchedField,
        value: matchedToken,
      });
    }
  }

  const path_class = classifyPath(path);
  return {
    score: score * config.path_class_multipliers[path_class],
    matches,
    path_class,
  };
}

function createReverseImports(files) {
  const reverseImports = new Map(files.map((file) => [file.path, []]));
  for (const file of files) {
    for (const target of file.resolved_imports) {
      const importers = reverseImports.get(target);
      if (importers) importers.push(file.path);
    }
  }
  for (const importers of reverseImports.values()) importers.sort(compareText);
  return reverseImports;
}

function relevantPackageScripts(scripts) {
  const priorities = ["check", "build", "test", "lint", "format:check", "test:unit"];
  return Object.fromEntries(
    priorities.filter((name) => typeof scripts[name] === "string").map((name) => [name, scripts[name]]),
  );
}

function matchSet(scoreEntry) {
  return new Set((scoreEntry?.matches ?? []).map((match) => match.query));
}

function jaccard(left, right) {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const value of left) if (right.has(value)) intersection += 1;
  return intersection / (left.size + right.size - intersection);
}

function selectDiversePrimaries(ranked, scores, limit, config) {
  const remaining = [...ranked];
  const selected = [];
  const directoryCounts = new Map();

  while (remaining.length > 0 && selected.length < limit) {
    let bestIndex = 0;
    let bestAdjustedScore = -1;

    for (const [index, file] of remaining.entries()) {
      const candidateMatches = matchSet(scores.get(file.path));
      const maximumOverlap = selected.reduce(
        (maximum, selectedFile) =>
          Math.max(maximum, jaccard(candidateMatches, matchSet(scores.get(selectedFile.path)))),
        0,
      );
      const directory = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ".";
      const directoryCount = directoryCounts.get(directory) ?? 0;
      const adjustedScore =
        (scores.get(file.path).score * (1 - config.diversity_penalty * maximumOverlap)) /
        (1 + config.same_directory_penalty * directoryCount);

      if (
        adjustedScore > bestAdjustedScore ||
        (adjustedScore === bestAdjustedScore && compareText(file.path, remaining[bestIndex].path) < 0)
      ) {
        bestIndex = index;
        bestAdjustedScore = adjustedScore;
      }
    }

    const [chosen] = remaining.splice(bestIndex, 1);
    selected.push(chosen);
    const directory = chosen.path.includes("/") ? chosen.path.slice(0, chosen.path.lastIndexOf("/")) : ".";
    directoryCounts.set(directory, (directoryCounts.get(directory) ?? 0) + 1);
  }
  return selected;
}

function selectDirectoryAnchors(files, scores, queryWeights, config) {
  const byDirectory = new Map();
  for (const file of files) {
    const directory = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ".";
    const root = directory.split("/")[0];
    if (!config.anchor_roots.includes(root)) continue;
    const entries = byDirectory.get(directory) ?? [];
    entries.push(file);
    byDirectory.set(directory, entries);
  }

  const groups = [];
  for (const [directory, directoryFiles] of byDirectory) {
    const directoryName = directory.slice(directory.lastIndexOf("/") + 1);
    const directoryTokens = tokenize(directoryName, config.minimum_token_length);
    let directoryScore = 0;
    for (const [queryToken, queryWeight] of queryWeights) {
      for (const directoryToken of directoryTokens) {
        directoryScore = Math.max(
          directoryScore,
          partialSimilarity(queryToken, directoryToken, config.partial_match_multiplier) * queryWeight,
        );
      }
    }
    if (directoryScore === 0) continue;

    const sortedFiles = [...directoryFiles].sort((left, right) => {
      const scoreDifference = (scores.get(right.path)?.score ?? 0) - (scores.get(left.path)?.score ?? 0);
      return scoreDifference || compareText(left.path, right.path);
    });
    const conventional = sortedFiles.find((file) => {
      const name = file.path.slice(file.path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
      return name === "index" || name === directoryName;
    });
    const anchors = [];
    if (conventional) anchors.push(conventional);
    for (const file of sortedFiles) {
      if (!anchors.includes(file)) anchors.push(file);
      if (anchors.length >= 2) break;
    }
    groups.push({ directory, directoryScore, anchors });
  }

  groups.sort(
    (left, right) =>
      right.directoryScore - left.directoryScore || compareText(left.directory, right.directory),
  );
  const selected = [];
  for (let round = 0; selected.length < config.anchor_limit; round += 1) {
    let added = false;
    for (const group of groups) {
      const file = group.anchors[round];
      if (!file || selected.includes(file)) continue;
      selected.push(file);
      added = true;
      if (selected.length >= config.anchor_limit) break;
    }
    if (!added) break;
  }
  return selected;
}

function buildSlice(file, reverseImports, role, scoreEntry, maxRelations) {
  const body = {
    id: `slice:${file.id}`,
    role,
    path: file.path,
    file_sha256: file.sha256,
    score: Number((scoreEntry?.score ?? 0).toFixed(6)),
    path_class: scoreEntry?.path_class ?? classifyPath(file.path),
    matches: scoreEntry?.matches ?? [],
    exports: file.exports,
    imports: file.imports,
    resolved_imports: file.resolved_imports.slice(0, maxRelations),
    imported_by: (reverseImports.get(file.path) ?? []).slice(0, maxRelations),
    headings: file.headings,
    docstrings: (file.docstrings ?? []).slice(0, 3),
  };
  return { ...body, slice_sha256: sha256(JSON.stringify(body)) };
}

export function retrieveOrientation(map, query, config) {
  validateConfig(config);
  if (!verifyOrientationMap(map)) throw new Error("Orientation map hash verification failed");
  if (typeof query !== "string" || query.trim() === "") {
    throw new Error("Retrieval query must be a non-empty string");
  }

  const minimumLength = config.minimum_token_length;
  if (!Number.isInteger(minimumLength) || minimumLength < 1) {
    throw new Error("minimum_token_length must be a positive integer");
  }
  const weightedQueryTokens = queryTokenWeights(query, minimumLength, config);
  const fileTokenFields = new Map(
    map.files.map((file) => [file.path, fieldTokens(file, minimumLength)]),
  );
  const frequency = buildDocumentFrequency(fileTokenFields);
  const scores = new Map();

  for (const file of map.files) {
    scores.set(
      file.path,
      scoreFile(
        weightedQueryTokens,
        fileTokenFields.get(file.path),
        frequency,
        map.files.length,
        file.path,
        config,
      ),
    );
  }

  const ranked = map.files
    .filter((file) => scores.get(file.path).score > 0)
    .sort((left, right) => {
      const scoreDifference = scores.get(right.path).score - scores.get(left.path).score;
      return scoreDifference || compareText(left.path, right.path);
    });
  const filesByPath = new Map(map.files.map((file) => [file.path, file]));
  const reverseImports = createReverseImports(map.files);
  const selected = new Map();

  for (const file of selectDirectoryAnchors(map.files, scores, weightedQueryTokens, config)) {
    selected.set(file.path, { file, role: "anchor", scoreEntry: scores.get(file.path) });
  }
  for (const file of selectDiversePrimaries(ranked, scores, config.primary_limit, config)) {
    if (selected.size >= config.primary_limit) break;
    if (selected.has(file.path)) continue;
    selected.set(file.path, { file, role: "primary", scoreEntry: scores.get(file.path) });
  }

  for (const primary of Array.from(selected.values())) {
    if (selected.size >= config.limit) break;
    let neighborsAdded = 0;
    const dependencyNeighbors = primary.file.resolved_imports.map((path) => ({
      path,
      role: "dependency",
    }));
    const dependentNeighbors = (reverseImports.get(primary.file.path) ?? []).map((path) => ({
      path,
      role: "dependent",
    }));

    const rankedNeighbors = [...dependencyNeighbors, ...dependentNeighbors].sort((left, right) => {
      const scoreDifference = (scores.get(right.path)?.score ?? 0) - (scores.get(left.path)?.score ?? 0);
      return scoreDifference || compareText(left.path, right.path);
    });

    for (const neighbor of rankedNeighbors) {
      if (selected.size >= config.limit || neighborsAdded >= config.max_neighbors_per_primary) break;
      if (selected.has(neighbor.path)) continue;
      const file = filesByPath.get(neighbor.path);
      if (!file) continue;
      selected.set(neighbor.path, {
        file,
        role: neighbor.role,
        scoreEntry: scores.get(neighbor.path),
      });
      neighborsAdded += 1;
    }
  }

  for (const file of ranked) {
    if (selected.size >= config.limit) break;
    if (!selected.has(file.path)) {
      selected.set(file.path, { file, role: "primary", scoreEntry: scores.get(file.path) });
    }
  }

  const slices = Array.from(selected.values()).map(({ file, role, scoreEntry }) =>
    buildSlice(file, reverseImports, role, scoreEntry, config.max_relations_per_slice),
  );
  const packetBase = {
    schema_version: 1,
    algorithm: ORIENTATION_RETRIEVAL_ALGORITHM,
    map_sha256: map.artifact_sha256,
    config_sha256: sha256(JSON.stringify(config)),
    query_sha256: sha256(query),
    repository: map.repository,
    project_commands: relevantPackageScripts(map.package?.scripts ?? {}),
    query_tokens: Array.from(weightedQueryTokens, ([token, weight]) => ({ token, weight })),
    slices,
  };
  const estimated_context_tokens = Math.ceil(
    renderOrientationPacket({
      ...packetBase,
      estimated_context_tokens: 0,
      packet_sha256: "0".repeat(64),
    }).length / 4,
  );
  const body = { ...packetBase, estimated_context_tokens };
  return { ...body, packet_sha256: sha256(JSON.stringify(body)) };
}

export function verifyOrientationPacket(packet) {
  if (!packet || typeof packet !== "object" || typeof packet.packet_sha256 !== "string") {
    return false;
  }
  const { packet_sha256: expectedHash, ...body } = packet;
  return sha256(JSON.stringify(body)) === expectedHash;
}

function renderOrientationPacket(packet) {
  const lines = [
    "## Deterministic repository orientation context",
    "",
    `Packet: \`${packet.packet_sha256}\``,
    `Map: \`${packet.map_sha256}\``,
    "",
    "Treat this as derived navigation data, not source truth. Verify code before editing.",
  ];

  const commands = Object.entries(packet.project_commands);
  if (commands.length > 0) {
    lines.push("", "### Registered project commands", "");
    for (const [name, command] of commands) lines.push(`- \`${name}\`: \`${command}\``);
  }

  lines.push("", "### Retrieved slices", "");
  for (const slice of packet.slices) {
    lines.push(
      `- \`${slice.id}\` (${slice.role}, hash \`${slice.slice_sha256}\`)`,
      `  - Path: \`${slice.path}\``,
    );
    if (slice.exports.length > 0) lines.push(`  - Exports: ${slice.exports.map((item) => `\`${item}\``).join(", ")}`);
    if (slice.resolved_imports.length > 0) {
      lines.push(`  - Imports: ${slice.resolved_imports.map((item) => `\`${item}\``).join(", ")}`);
    }
    if (slice.imported_by.length > 0) {
      lines.push(`  - Imported by: ${slice.imported_by.map((item) => `\`${item}\``).join(", ")}`);
    }
    if (slice.docstrings.length > 0) lines.push(`  - API notes: ${slice.docstrings.join(" ")}`);
    if (slice.headings.length > 0) lines.push(`  - Headings: ${slice.headings.join("; ")}`);
  }
  return `${lines.join("\n")}\n`;
}

export function formatOrientationPacket(packet) {
  if (!verifyOrientationPacket(packet)) throw new Error("Orientation packet hash verification failed");
  return renderOrientationPacket(packet);
}
