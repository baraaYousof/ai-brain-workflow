---
id: ADR-0007
kind: adr
scope: global
status: accepted
date: 2026-07-19
decision_owner: user-and-architect
review_status: fable-plan-reviewed-revise
supersedes: "[[ADR-0005 Shared Read-Only Agent Brain Bridge]]"
tags:
  - brain/decision
  - brain/runtime
  - brain/integration
related:
  - "[[Runtime Architecture]]"
  - "[[Memory Contract]]"
  - "[[Safety Contract]]"
---

# ADR-0007: CLI-first agent brain access

## Context

The first shared bridge used MCP so Claude Code and Google Antigravity could retrieve the same bounded context. The policy was sound, but the transport added a server process, client configuration, protocol dependencies, and setup failure modes that work against the public-repository goal: clone, open the vault, and use one obvious command. The user explicitly chose a simpler non-MCP interface for the OpenAI Build Week project.

The retrieval boundary still matters. Agents must not load the entire vault, expose benchmark assets, confuse memory with evidence, or receive unrelated project context. Replacing the transport must preserve those properties.

## Decision

Make a dependency-free Node.js CLI the primary agent interface. The direct checkout command is `node bin/ai-brain.mjs`; Node.js 22 or newer is the only runtime requirement, and `npm install` is not required. An optional `npm link` provides the shorter `ai-brain` command.

The normal operation is `context --task <text|-> --repo <path>`. It returns one deterministic JSON context packet containing ranked note content, per-note provenance, and explicit truncation state. `status`, `search`, and `read` remain diagnostic or decision-changing follow-up commands, not the default retrieval loop. `--task -` and `--query -` explicitly read UTF-8 input from stdin; ambient piped input is never inferred.

The CLI resolves the vault from its checkout by default, with `--vault` and `AI_BRAIN_VAULT` as explicit overrides. It canonicalizes the requested workspace and its Git root. Project relevance is matched either through the canonical `repository` path or an optional normalized `repository_remote` value in the project note. Remote matching normalizes transport syntax and host case while preserving repository path identity. Directory-name guessing is forbidden. This mechanism is cooperative least-context scoping, not authentication against a hostile local process.

The transport-independent access policy remains fail-closed and read-only. It structurally excludes proposals, the complete benchmark tree, hidden paths, linked escapes, non-Markdown files, and unmatched project notes. Direct reads use the same process-visible `NOTE_NOT_AVAILABLE` result for missing and out-of-scope notes. Every data or error packet declares `authority: context-only`; it has no acceptance, permission, execution, proposal-write, or canonical-memory-write effect.

Output limits are measured over UTF-8 bytes for the complete newline-terminated JSON result. Context gives included notes a deterministic max-min-fair content allowance and reports `total_bytes`, `returned_bytes`, and `truncated` for each note. Ranking has a total order ending in lexicographic vault path. The CLI emits one JSON object to stdout on success, one stable JSON error to stderr on failure, and a nonzero exit code for failures without exposing internal stacks or absolute paths.

The shared `ai-development-brain` skill invokes this CLI. No daemon, MCP configuration, provider SDK, schema dependency, network connection, or mandatory global install remains. The package stays private until a separate publishing decision; public use is checkout-first.

## Consequences

- Codex, Claude Code, and Google Antigravity can use the same skill and executable without a protocol-specific client integration.
- A fresh clone has a working context command before package installation.
- The runtime dependency graph is empty, reducing setup and supply-chain surface.
- Detailed tasks can be passed on stdin, which reduces command-line exposure but is not a secrecy boundary.
- Portable Git identity keeps project notes useful across clone locations after `repository_remote` is registered.
- The CLI is a context surface only. It does not implement the future cognitive controller, Curator, benchmark isolation, or [[Code Layer Navigator]].
- MCP may be reintroduced only as an optional adapter if measured interoperability value exceeds its setup and maintenance cost; it cannot become the primary path silently.

## Adversarial review

A fresh, non-persistent, tool-free Claude Fable 5 session reviewed the migration plan before implementation and returned **REVISE**, while agreeing that MCP was unnecessary for this requirement. The implementation adopts its material corrections: verify the benchmark hash lock first; compare canonical real paths; add portable Git-remote identity; require explicit stdin sentinels; make direct checkout execution the quickstart; enforce UTF-8 byte budgets and per-note truncation; use a total ranking order; unify missing and out-of-scope direct-read failures; pin the Node floor; and delete the MCP server only after CLI parity tests passed.

The review also corrected the claims recorded here: metadata labels do not enforce authority, stdin only reduces argument exposure, and repository matching is cooperative scoping rather than access control. Deterministic tests—not the advisor verdict—are acceptance evidence. The Fable session was discarded after this one mission to avoid costly cross-task context accumulation.

## Verification

- The registered orientation implementation and retrieval hashes were checked before migration and were outside this access-layer change.
- CLI tests cover direct checkout use, explicit stdin, byte-capped Unicode packets, read-only behavior, stable JSON failures, portable remote matching, and rejection of same-name directory fallback.
- Access tests cover deterministic ranking, structural exclusions, linked-path escapes, aggregate index degradation, project scoping, provenance, and identical unavailable-note behavior.
- The package manifest and lockfile contain no runtime or development dependency.

## Deferred decisions

- npm publication and package naming
- multi-vault discovery or configuration files
- parsed-note caching or a persistent index
- token estimation in addition to enforceable byte budgets
- an optional compatibility adapter backed by measured demand

## Reversal conditions

Revise this decision if deterministic measurements show the direct CLI is too slow, an agent platform cannot safely invoke a local process, portable project identity produces collisions, or an optional adapter can improve interoperability without changing the primary clone-first path or weakening the retrieval boundary.
