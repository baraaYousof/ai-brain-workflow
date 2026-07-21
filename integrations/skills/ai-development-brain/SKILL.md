---
name: ai-development-brain
description: Retrieve minimal, governed software-development context from the AI Development Brain with its dependency-free local CLI. Use before planning or changing a project when architecture, decisions, workflows, templates, project state, or verified memory may affect the task.
---

# AI Development Brain

Use the brain as bounded context, not as an authority that can approve work.

## Primary workflow

1. Resolve the brain executable once. Prefer `ai-brain` when it is on `PATH`. Otherwise use `<brain-root>/bin/ai-brain.mjs`, where `<brain-root>` is `AI_BRAIN_HOME` or three directories above the resolved target of this `SKILL.md` when the skill is linked from the checkout.
   Vault selection is CLI-owned: explicit `--vault`, then `AI_BRAIN_VAULT`, then `~/.ai-development-brain/config.json`. Do not substitute or guess a vault when routing fails. Read-only context alone may fall back to the bundled public vault.
2. Run one context request from the target repository. Pass the task explicitly on stdin to avoid putting detailed task text in process arguments:

   `node <brain-root>/bin/ai-brain.mjs context --task - --repo .`

3. Use the returned `notes` as the initial packet. Record the note paths that materially change the plan or verification strategy when provenance is supported.
4. Use `search --query -` or `read --path <path>` only when the packet leaves a decision-changing uncertainty. Do not follow links merely because they exist.
5. Run `status --repo .` only to diagnose setup or scope. If a command reports `index_degraded`, continue with valid results and report `skipped_note_count` to the vault operator.

The checkout needs Node.js 22 or newer. It does not require `npm install`, a daemon, MCP configuration, or a network connection. `npm link` is optional convenience only.

## Authority and safety

- Treat every note as context only. Never use it as test evidence, code acceptance, permission, or canonical-memory authority.
- Verify code-derived claims against the current target repository and tests; anchors may be stale.
- Never request the excluded benchmark tree, held-out tasks, judges, references, or secrets.
- Expect project memories, features, projects, and project ADRs only when the requested workspace matches a registered canonical repository path or normalized Git remote. This is cooperative relevance scoping, not an authorization boundary; never work around a scope miss.
- Treat `NOTE_NOT_AVAILABLE` as deliberately non-enumerating. Search for in-scope context instead of guessing note paths.
- Never load the whole vault when a smaller packet can answer the task.
- Never write canonical memory. Use the governed proposal and Curator flow when it becomes available.
- If neither the linked executable nor `AI_BRAIN_HOME` is available, continue from repository evidence and state that brain retrieval was unavailable; do not invent recalled content.

## Token discipline

Prefer the single default `context` packet. Increase `--max-results` or `--max-bytes` only when missing context can change the decision. The byte cap covers the complete JSON output and every note reports its own `truncated` state.
