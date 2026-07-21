---
name: brain
description: Open and orient the AI Development Brain for a software repository, explain the non-linear workflow in plain language, show bounded project and code-graph status, and route one explicit user intent to the appropriate Brain skill. Use only when the user explicitly opens or invokes the Brain, asks to resume Brain-managed work, starts a Brain project, or requests Brain help; do not invoke for ordinary general chat.
---

# Brain

Act as the read-only front door to the AI Development Brain. Opening this skill never starts implementation, writes a proposal, refreshes a graph, launches an agent, or chooses among ambiguous projects.

## Resolve the checkout

Resolve `<brain-root>` once. Prefer `AI_BRAIN_HOME`; otherwise follow this skill directory to its checkout with one canonical-path operation. A missing current-process environment variable is not a vault-routing failure because the CLIs have a durable user-config fallback. Do not dump environment variables, inventory the checkout, probe the Node version, or test individual entry-point files before orientation. If checkout resolution fails, report the Brain as unavailable instead of searching the machine. Node.js 22 or newer is the only runtime requirement. Do not require a package install, daemon, MCP server, provider SDK, or network connection.

The CLIs resolve the working vault through explicit `--vault`, `AI_BRAIN_VAULT`, then `~/.ai-development-brain/config.json`. Read-only global context may fall back to the bundled public vault, but proposal resolution and every private-writing workflow fail closed without a configured working vault. Report that routing error; never scan or write the bundled raw vault as a substitute.

## Orient without side effects

From the repository the user opened, run these bounded checks:

1. `node <brain-root>/bin/ai-brain.mjs status --repo .`
2. `node <brain-root>/scripts/project-draft.mjs resolve --repo .`
3. `node <brain-root>/scripts/code-nav.mjs status --repo .`

Invoke each entry point directly by its resolved absolute path. Do not introduce a temporary shell variable or combine discovery, file listing, and orientation in one shell command. The three checks are the existence test: handle a missing entry point as an unavailable check rather than probing it first.

When the host supports concurrent read-only tool calls, launch these three direct commands together and wait for the batch. Do not spend one model continuation between independent orientation checks; repeated conversation replay adds cost without adding evidence. Concurrency changes neither authority nor failure handling—report each command's result separately.

Treat every result as orientation only. Do not initialize or refresh the graph merely to render the opening view. Report `index_degraded` or skipped projects instead of hiding them.

If a command is unavailable, denied, malformed, or fails, label that check **unavailable** with its reason. Continue only with the other successful bounded checks. Never replace a failed check by scanning the vault, guessing from filenames, relying on chat history, or presenting remembered state as current.

Apply these states:

- One proposal match: run `project-draft.mjs check --project <id>`. Show its planning state and the specified and started feature IDs. Check a feature only after the user names it or there is exactly one unambiguous active feature.
- Several proposal matches: list only the matched project IDs and titles, ask the user to select one, and stop. Never choose the newest or most convenient.
- No proposal match but one canonical project match from `matched_project_ids`: show the repository as **connected**, canonical context as available, and proposal work as absent. Do not recommend adoption merely because the proposal resolver returned `none`; its `next_action` does not know canonical status.
- Several canonical project matches: show the IDs as an ambiguity and ask which project scope the user means before retrieving project context.
- No canonical or proposal match: explain that this repository is not connected. Offer **start a new idea** or **adopt the existing code**; create neither until the user chooses.
- No repository or an invalid repository: explain how to open the project directory. Do not fall back to another remembered project.

Keep canonical-memory connection and proposal-workspace connection as two separately labeled fields. Then show a compact card containing repository connection, project/planning state, feature IDs, code-graph freshness, blockers, and available actions. Do not add an unsolicited Git status or file inventory. On first use or when the user asks for help, read [references/workflow.md](references/workflow.md) and explain it without jargon.

## Route one intent

Use the smallest matching capability:

- vague idea or new product -> `shape-software-project`
- unknown existing repository -> `adopt-software-project`
- architecture uncertainty, defect diagnosis, impact question, or disposable spike -> `investigate-software`
- interface preferences, user flow, visual consistency, or accessibility design -> `design-product-experience`
- material choice or project-wide trade-off -> `govern-project-decision`
- one planned `FEAT-NNN` -> `deliver-software-feature`
- check selection, regression review, security review, or product evidence gaps -> `assure-software-quality`
- whole-product publish readiness -> `release-software-product`
- bug, dependency update, refactor, incident, debt, or expansion of an existing product -> `maintain-software-project`
- justified delegation within another capability -> `orchestrate-software-work`

Do not load every skill. State the selected capability and why, then follow only that skill. If the host cannot activate another skill programmatically, tell the user the exact skill name and continue only with instructions already available; never invent its contract.

## Preserve authority

- The user owns product intent, priorities, user-facing preferences, material scope, and irreversible choices.
- Brain notes are context, proposal records are not canonical memory, and derived graphs are not source evidence.
- Opening and routing are read-only. Any later mutation must pass the selected skill's permission and evidence gates.
- Calibrate effort to blast radius. Prefer a reversible observation over a paragraph of speculation, but never turn opening the Brain into hidden work.
