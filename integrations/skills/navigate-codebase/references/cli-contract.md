# Code Layer Navigator CLI contract

## Contents

- Lifecycle commands
- Query commands
- Freshness meanings
- Artifact and extraction boundary
- Recovery and privacy

## Lifecycle commands

```text
node <brain-root>/scripts/code-nav.mjs init --repo <path> [--store <path>]
node <brain-root>/scripts/code-nav.mjs refresh --repo <path> [--verify] [--store <path>]
node <brain-root>/scripts/code-nav.mjs status --repo <path> [--verify] [--store <path>]
node <brain-root>/scripts/code-nav.mjs recover --repo <path> [--store <path>]
node <brain-root>/scripts/code-nav.mjs unlock --repo <path> --confirm <repo-id> [--store <path>]
node <brain-root>/scripts/code-nav.mjs reset --repo <path> --confirm <repo-id> [--store <path>]
```

`--store` is a diagnostic/testing override. It is rejected inside the Obsidian vault. Normal use should keep the clone-local default.

`init` registers the canonical repository filesystem identity, builds generation 1, verifies every artifact, and publishes a small current pointer. A duplicate init fails. `refresh` has three outcomes:

- `stat-match`: no read of source bodies and no write.
- `content-noop-pointer-refresh`: content hashes are unchanged; only the volatile stat digest is atomically repaired.
- new generation: changed units are extracted, unchanged content-addressed units are reused, all graph relations are re-derived, the complete candidate is validated, and the pointer moves atomically.

Generations are immutable. Publication promises old-or-new pointer state, never a partial current generation. It does not claim that the newest unpointed generation survives a power loss.

## Query commands

```text
node <brain-root>/scripts/code-nav.mjs search --repo <path> --query <text|-> [--limit <n>] [--max-bytes <n>] [--verify] [--allow-stale]
node <brain-root>/scripts/code-nav.mjs neighbors --repo <path> (--path <relative>|--id <node-id>) [--limit <n>] [--max-bytes <n>] [--verify] [--allow-stale]
node <brain-root>/scripts/code-nav.mjs impact --repo <path> --path <relative> [--depth <1|2>] [--limit <n>] [--max-bytes <n>] [--verify] [--allow-stale]
node <brain-root>/scripts/code-nav.mjs context --repo <path> --seed <relative> [--seed <relative> ...] [--max-bytes <n>] [--verify] [--allow-stale]
node <brain-root>/scripts/code-nav.mjs project --repo <path> [--vault <path>]
```

Search is deterministic token/path/export matching, not semantic relevance. Impact is reverse syntactic imports plus mapped tests, depth at most two, and always labeled heuristic and non-exhaustive. Context expands only explicit seeds by one hop plus at most ten same-directory siblings. Packets contain no source bodies.

Default packet size is 32 KiB and the hard maximum is 128 KiB. Search returns at most 50 items, neighbors 100 relations, and impact/context 200 nodes. Results are sorted before truncation.

Every packet includes:

- repository id, generation, and full manifest hash;
- request and payload hashes with separate domains;
- byte/count bounds and truncation state;
- freshness and `trusted` state;
- `authority: derived-navigation-only`;
- `acceptance_effect: null`;
- an explicit untrusted-repository-data notice.

## Freshness meanings

- `match`: eligible path, size, and integer-millisecond mtime inventory matches the pointer.
- `verified`: a full eligible-file content digest matches the generation manifest.
- `stale`: the live source state does not match.
- `unverifiable`: I/O or repository bounds prevented a complete probe.
- `absent`: no registry entry exists.
- `unavailable`: registered state has no usable current pointer and needs recovery or reset.

Trusted queries require `match` or `verified`. The cheap probe detects add/delete/size/mtime changes but not a rewrite that deliberately preserves all three. Use `--verify` to close that documented gap. HEAD is read textually only as advisory provenance and never determines freshness.

## Artifact and extraction boundary

Raw state defaults to `<brain-root>/.derived/code-nav/`:

```text
registry.json
<repo-id>/
  current.json
  gen-000001/
    manifest.json
    units.jsonl
    graph.json
```

Hashes are SHA-256 with explicit `code-nav/v1/<domain>` prefixes. The pointer owns the manifest hash; the manifest owns units and graph hashes; no artifact contains its own hash. Immutable artifacts contain integers rather than floats and use sorted-key canonical JSON.

Graph nodes are repository, directory, file, and dependency records. Relations are structural containment, syntactic resolved/external/unresolved imports, package-metadata entrypoints, and explicitly labeled import-based or filename-heuristic tests. Export names are bounded per-file metadata, not symbol nodes. Rename identity, call graphs, type semantics, doc summaries, source excerpts, tsconfig aliases, and non-JS language parsing are deferred.

Eligible secret-prone names, linked entries, devices, generated/vendor directories, and unsupported file types are excluded. Binary, invalid-UTF-8, or per-file-oversized eligible files remain honestly labeled file nodes without extraction. Repository-wide count/byte overflow aborts rather than publishing a partial graph.

## Recovery and privacy

Writers use one non-stealable directory lock. Readers use immutable generations without locks. `recover` validates generations newest-first; it never trusts an artifact merely because its directory name is newer. `unlock` refuses a live or cross-host/unverifiable owner. `reset` removes only the confirmed repository's derived store entry.

Raw stores and generated vault projections can expose proprietary paths and module names. Both are ignored by the public repository. `.gitignore` does not protect vault sync or plugins, so projection is explicit opt-in. The helper never transmits graph data or executes Git, source files, build scripts, package hooks, or repository commands.
