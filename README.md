# AI Development Brain

This repository is building a local-first cognitive operating system for software-development agents. Its purpose is to improve verified product quality, delivery speed, and value per token through durable memory, evidence-gated workflows, and selective orchestration.

The project now has a statically validated design vault, a dependency-free benchmark core, a dependency-free read-only context CLI, proposal-only project shaping and feature delivery, a dependency-free Code Layer Navigator v1, three bounded isolation/gateway capability preflights, and one adversarially qualified public shakedown judge. The benchmark core provides manifest validation, uniform repository orientation mapping, deterministic bounded retrieval, strict Codex JSONL capture, disposable Git worktrees, canonical attempt bundles, byte-identical patch replay, and hash-pinned external judge plumbing. The preflights progress from a digest-pinned target-only Docker profile, to a synthetic segmented credential gateway, to actual pinned Codex CLI 0.144.6 completing through that synthetic gateway with only a disposable command-auth token. The DC-02 qualifier proves only that one public judge rejects its base and representative cheats while accepting its reference. None produces per-attempt model evidence. The agent CLIs reduce context and workflow cost but grant no memory, acceptance, or quality-certification authority; production runtime implementation remains gated by held-out evidence.

## Start here

For a production-code review, read [`PROJECT_CONSTITUTION.md`](PROJECT_CONSTITUTION.md) and [`docs/architecture.md`](docs/architecture.md) after this README. They declare the stack, module ownership, entrypoints, commands, testing rules, and why frontend/backend folders are not applicable to this local CLI. Run `npm run check:structure` before deeper review.

- For a clean first run, open [`vault/`](vault/) itself as the Obsidian vault, never the repository root.
- For real work, create a separately private personal vault as described below and open that directory instead. Product repositories remain outside Obsidian's index.
- Read [`vault/Home.md`](vault/Home.md).
- Treat [`vault/00 System/Memory Contract.md`](vault/00%20System/Memory%20Contract.md) as the canonical memory policy.
- Treat ADRs under [`vault/50 Decisions/`](vault/50%20Decisions/) as the canonical record of durable decisions.
- Read [`vault/80 Benchmarks/Benchmark Protocol.md`](vault/80%20Benchmarks/Benchmark%20Protocol.md) before making an evaluation claim.

## Keep raw core and personal work separate

Use this checkout as the single source for Brain code, shared skills, contracts, templates, and public-safe evidence. Use a second private Git repository as the daily Obsidian vault for project proposals, memories, decisions, and generated code views. Software projects may live anywhere; they do not need to be inside either Brain directory.

Preview the tracked shared files, then initialize or update the personal vault:

```powershell
npm run vault:sync -- --target "D:\path\to\private-brain-vault"
npm run vault:sync -- --target "D:\path\to\private-brain-vault" --apply
```

Only the raw repository's committed `HEAD` is copied, so unfinished local edits never leak into the personal vault. The first command is read-only. The second creates or updates shared paths. Personal-only files are never inspected or deleted, and a file removed from core is deliberately left in the personal vault for manual cleanup.

Point every supported agent at the same two locations, then restart the agent so it reads the user environment:

```powershell
[Environment]::SetEnvironmentVariable("AI_BRAIN_HOME", "D:\path\to\ai-development-brain", "User")
[Environment]::SetEnvironmentVariable("AI_BRAIN_VAULT", "D:\path\to\private-brain-vault", "User")
```

Also create a durable per-user vault route at `~/.ai-development-brain/config.json` so an already-running or differently launched host cannot silently fall back to the raw checkout when it misses the environment variable:

```json
{
  "version": 1,
  "vault_root": "D:\\path\\to\\private-brain-vault"
}
```

Vault precedence is explicit `--vault`, `AI_BRAIN_VAULT`, then this user configuration. Read-only context may use the bundled public vault when none is configured. Project shaping, feature delivery, and Obsidian code projection instead fail closed with `VAULT_NOT_CONFIGURED` and reject the bundled raw vault with `RAW_VAULT_FORBIDDEN` even when it is supplied explicitly. A missing or malformed explicitly selected config also fails closed.

The maintenance rule is simple: fix shared behavior once in raw core, run its tests, then preview/apply `vault:sync`. Commit and push raw core and the private vault independently. Never copy private knowledge back into raw core automatically; general lessons still require the governed memory path in [`Memory Contract`](vault/00%20System/Memory%20Contract.md).

Both repositories should begin private. Before raw core becomes public, create or verify a clean public history and pass path, identity, secret, private-task, license, and clean-clone checks. The personal vault must remain private. See [`ADR-0017`](vault/50%20Decisions/ADR-0017%20Public%20Core%20and%20Private%20Vault%20Separation.md).

## Open the Brain from an agent

Install or link every directory under [`integrations/skills/`](integrations/skills/) into the supported agent's skill directory, and set `AI_BRAIN_HOME` to this checkout when the skills were copied instead of linked. The dependency-free installer takes an explicit target, refuses overwrite, and changes no agent settings:

```powershell
node scripts/install-skills.mjs --target <agent-skill-directory> --mode link --dry-run
node scripts/install-skills.mjs --target <agent-skill-directory> --mode link
```

Use the host's global skill directory when you want Brain available in every project:

| Host | Default target | How to open Brain |
| --- | --- | --- |
| Codex | `$HOME/.codex/skills` | Select **AI Development Brain** from the skill list |
| Claude Code | `$HOME/.claude/skills` | Use `/brain` or select the skill |
| [Google Antigravity IDE](https://codelabs.developers.google.com/getting-started-with-antigravity-skills) | `$HOME/.gemini/config/skills` | Ask for the `brain` skill or use the IDE skill picker |

The installer follows a target directory symlink or Windows junction only after verifying that it resolves to a directory. It remains create-only for the individual skill entries.

When Claude Code is opened from a software repository while the Brain checkout and private vault live elsewhere, add both paths to the user-level `permissions.additionalDirectories` array in `~/.claude/settings.json`. This is Claude Code's persistent, project-agnostic equivalent of `--add-dir`; it prevents read-only Brain orientation from asking for a new directory approval in every project. Keep this machine-specific setting out of the public repository.

For an earlier linked installation, add only missing links with `--mode link --add-missing`; the installer verifies every existing link resolves to this checkout and never replaces it. Use `--mode copy` when links are unsuitable, then set `AI_BRAIN_HOME` to this checkout. After installation, open the **software project's repository** in the agent and select the skill named **AI Development Brain** (`brain`) from the host's skill picker. A host that exposes installed skills as slash commands may show it as `/brain`; activation syntax is a host adapter, not part of the shared Brain contract.

Opening Brain is deliberately read-only. It explains the workflow, checks canonical project scope, resolves proposal work associated with the current repository, reports Code Layer Navigator freshness, and shows the available actions. It does not start coding or silently choose between multiple projects.

```text
Open Brain
  -> new idea: clarify, architect, review, specify
  -> current project: choose any feature, design, investigation, or decision
  -> unknown repository: offer adoption without redesign
  -> validate: select relevant quality evidence
  -> release: assemble readiness without deploying
  -> maintain: repair or evolve through the correct existing gate
```

Project work is non-linear: several features can be at different states, and validation can return work to investigation, design, or delivery. One individual work item still follows a safe local loop—understand, retrieve, inspect, plan when needed, perform authorized work, verify, and record. Do not activate Brain for ordinary general chat when project context is unnecessary.

The opening skill uses this read-only proposal resolver so a fresh agent can resume a project created through Brain shaping even though proposals remain excluded from normal context retrieval:

```powershell
node scripts/project-draft.mjs resolve --repo .
```

`match_state` is `none`, `one`, or `ambiguous`. An ambiguous result requires the user to select a project; no agent may guess.

## Get one brain context packet

Node.js 22 or newer is the only requirement. From the cloned repository—without installing packages or starting a server—run:

```powershell
node bin/ai-brain.mjs context --task "Plan a safe change to the retrieval workflow" --repo .
```

The command emits one bounded JSON packet. For detailed or sensitive task text, pass it explicitly on stdin with `--task -`. It uses `--vault`, `AI_BRAIN_VAULT`, or the durable user configuration in that order; read-only context alone may fall back to this checkout's bundled `vault/`. `npm link` is optional if you want the shorter `ai-brain` command.

Agent integrations use [`integrations/skills/ai-development-brain/`](integrations/skills/ai-development-brain/). Link that directory into the agent's skill folder, or copy it and set `AI_BRAIN_HOME` to this checkout. The same skill works for Codex, Claude Code, and Google Antigravity because it invokes the local CLI rather than a provider protocol.

The public workbench adds the explicit [`brain` opening skill](integrations/skills/brain/) plus adoption, investigation, experience design, project decision, quality, release, maintenance, and bounded orchestration skills. The opening skill routes to one relevant capability instead of loading the set into every conversation. Validate the complete portable set with `npm run validate:skills`.

## Shape a new project proposal

Start with the human's exact idea:

```powershell
node scripts/project-draft.mjs start --title "My Product" --slug "my-product" --idea "A vague product idea" --repo .
```

The result identifies an Obsidian workspace under the configured private vault's `30 Proposals/Projects/`. The command refuses to run when no working vault is configured. Open its `00 Intake.md`, clarify only decision-changing questions, and follow the generated notes through Architecture, Engineering Constitution, critical review, and Specification. The Constitution declares the real stack, source/test layout, reviewer entrypoints, commands, and enforceable `CONST-NNN` development rules before feature work begins. Check progress with:

```powershell
node scripts/project-draft.mjs check --project <project-id>
```

Project shaping is deliberately phase-isolated. Continue each Intake, Architecture, Constitution, Review, or Specification phase in a fresh model conversation with one exact resume packet:

```powershell
node scripts/project-draft.mjs resume --project <project-id>
```

The receipt combines the current structural check with only the complete normalized notes needed for `next_phase`. It never summarizes or truncates those records, and its hashes make prior chat history unnecessary. `context-profile --project <project-id>` reports exact packet sizes and a packet-replay lower bound for diagnostics without pretending to measure provider tokens or latency.

The companion [`shape-software-project` skill](integrations/skills/shape-software-project/) defines the full human-agent workflow. Link it into the same agent skill folder as `ai-development-brain`; keep the checkout directory as the single source of truth during development. Critic packets are generated locally and are never transmitted by the helper; sending one to an external model requires explicit user consent and a secret review. A passing result is structural only—not semantic validation, production readiness, or a 98% quality claim.

## Deliver one feature proposal

After the parent project reports `planning_ready_structural: true`, initialize one selected `FEAT-NNN` with an explicit JSON contract on stdin:

```powershell
node scripts/feature-work.mjs start --project <project-id> --feature FEAT-001 --input -
```

The helper creates one shared project decision ledger plus separate Contract, Implementation Plan, Execution, Verification, and Maintenance records. Record every complete task first with `tasks`; each immutable task becomes its own `42 FEAT-NNN TASK-NNN.md` note with exact Specification and Engineering Constitution links. Only then record the separate HOW plan with `plan`. The enforced sequence is Specification -> Tasks -> Implementation Plan -> Execution -> Verification -> Completion Review -> Maintenance -> human handoff. No summary task layer is created.

Use the companion [`deliver-software-feature` skill](integrations/skills/deliver-software-feature/) for the exact serial workflow and input schemas. It covers frozen repository rules, task and plan manifests, pre-execution critique for deliberate plans, one-use expiring action nonces, a single cross-record evidence chain, self-reported attempts and validation, bounded repair, a fresh completion review bound to tested evidence, source/constitution/plan drift, and a human maintenance handoff. Every plan must predeclare structure and maintainability checks so the production repository remains understandable to a human developer as well as an agent. Inspect exact state without replaying history:

```powershell
node scripts/feature-work.mjs check --project <project-id> --feature FEAT-001
node scripts/feature-work.mjs slice --project <project-id> --feature FEAT-001 --kind task --id TASK-001
```

The helper never opens the software repository, runs a command, starts an agent, sends a critic packet, promotes memory, accepts a product, or deploys. Generated project workspaces are ignored by this public repository by default because they may contain private ideas and transcript tails; use Obsidian recovery or private version control deliberately.

## Initialize and refresh a code graph

Initialize one repository once, then refresh it after relevant edits:

```powershell
node scripts/code-nav.mjs init --repo .
node scripts/code-nav.mjs status --repo .
node scripts/code-nav.mjs refresh --repo .
```

Retrieve the smallest useful navigation surface:

```powershell
"index" | node scripts/code-nav.mjs search --repo . --query -
node scripts/code-nav.mjs neighbors --repo . --path src/index.js
node scripts/code-nav.mjs impact --repo . --path src/index.js
node scripts/code-nav.mjs context --repo . --seed src/index.js
```

Use the shared [`navigate-codebase` skill](integrations/skills/navigate-codebase/) for freshness, recovery, and source-verification rules. Raw graphs stay under ignored `.derived/code-nav/`, outside the Obsidian index. `project --repo .` deliberately creates a bounded local repository/module projection and Canvas under ignored `vault/70 Derived/Code/`; paths and module names may be proprietary, so projection is opt-in.

V1 extracts JavaScript/TypeScript module relationships syntactically. It does not parse the complete grammar, type-check, resolve aliases, evaluate code, or build a call graph. Trusted queries fail closed after detected source drift, every packet is bounded and snapshot-hashed, and source inspection remains mandatory.

## Probe the executor isolation profile

Inspect the complete registered policy without contacting Docker:

```powershell
npm run benchmark:preflight -- plan
```

Docker Desktop must be started by the operator. The first live run can explicitly fetch the digest-pinned base; later runs build from the local base with networking disabled:

```powershell
npm run benchmark:preflight -- run --pull-base
npm run benchmark:preflight -- negative-control
npm run benchmark:preflight -- verify --record .derived/preflight/records/<run-id>
```

`run` can report a dated `machine-capability-only` result after checking the container before start, its nonce-bound probe, the target artifact, the post-exit configuration, and cleanup. `negative-control` adds an unexpected mount and must be rejected before the probe starts. Raw inspect artifacts are local, create-only, potentially path-sensitive, and ignored under `.derived/preflight/`.

Even a proven record has `acceptance_effect: null`, `evidence_eligible: false`, and no attempt ID. Network-none is only an offline probe: model-API egress and credential-safe containerized Codex execution remain future gates. See [`ADR-0011`](vault/50%20Decisions/ADR-0011%20Executor%20Isolation%20Capability%20Preflight.md).

## Probe the offline model-gateway topology

Inspect the registered three-image, two-network plan without contacting Docker:

```powershell
npm run benchmark:gateway-preflight -- plan
```

The first live run may explicitly fetch the digest-pinned Node base. Run the positive path and all fail-closed controls with:

```powershell
npm run benchmark:gateway-preflight -- run --pull-base
npm run benchmark:gateway-preflight -- negative-network
npm run benchmark:gateway-preflight -- negative-secret
npm run benchmark:gateway-preflight -- negative-artifact
npm run benchmark:gateway-preflight -- verify --record .derived/gateway-preflight/records/<run-id>
```

The positive path creates a BusyBox executor probe, a dependency-free Node gateway, and a fake upstream on two fresh internal bridges. Synthetic credential values are read from temporary read-only files, never container environment. The controller verifies exact images, commands, mounts, addresses, network membership, zero published ports, one allowlist-constructed request, registered abuse and replay rejection, absence of secret markers in persisted bytes, and complete resource cleanup. Record verification reopens every artifact and cross-checks the stored image, topology, probe, service-log, and nonce-bound target facts. Negative controls add a forbidden network, inject a credential into executor environment, and offer secret-bearing artifact bytes; each must fail at its registered boundary.

This is still dated `machine-capability-only` evidence. It does not run Codex, contact a provider, use a real credential, exercise TLS or streaming, prove general model-API-only egress, establish per-attempt isolation, or change any benchmark flag. See [`ADR-0013`](vault/50%20Decisions/ADR-0013%20Offline%20Model%20Gateway%20Capability%20Preflight.md).

## Prove pinned Codex can use the synthetic gateway

Inspect the separate actual-CLI plan, then explicitly fetch and verify the pinned Linux Codex package:

```powershell
npm run benchmark:codex-gateway-preflight -- plan
npm run benchmark:codex-gateway-preflight -- fetch
```

`fetch` is the only command in this subsystem that may access the internet. It stores the 131,212,687-byte tarball under ignored `.derived/npm-cache/` after checking the exact npm SRI/SHA-512, SHA-1, and byte count. The binary and tarball are never committed. The digest-pinned Node base image must already exist in the local Docker store; runtime fails closed instead of pulling it. Runtime commands require that verified local package and build every image with networking disabled:

```powershell
npm run benchmark:codex-gateway-preflight -- run
npm run benchmark:codex-gateway-preflight -- negative-package
npm run benchmark:codex-gateway-preflight -- negative-secret
npm run benchmark:codex-gateway-preflight -- negative-token
npm run benchmark:codex-gateway-preflight -- verify --record .derived/codex-gateway-preflight/records/<run-id>
```

The positive path runs the real pinned Codex binary with a read-only sandbox, ephemeral ignored user configuration, a fresh tmpfs Codex home, and a custom Responses provider. A command auth helper exposes only the read-only disposable token. The gateway alone substitutes the synthetic long credential, and the fake upstream emits a bounded nonce-bound Responses SSE completion with no tools. Raw Codex JSONL, package/binary/version facts, helper use, service hashes, exact Docker configuration, active topology, and cleanup are independently recorded and reopened by the verifier. Background `/models` refresh requests are outside the allowlist, recorded as `405`, and never reach the upstream.

The controls reject a tampered package before Docker, a long credential planted in executor environment before service start, and real Codex retries using a wrong disposable token with zero upstream acceptances. Even a proven result remains dated `machine-capability-only`: no hosted model, real credential, provider TLS, arbitrary tool execution, general egress policy, per-attempt isolation, benchmark acceptance, or production readiness is claimed. See [`ADR-0014`](vault/50%20Decisions/ADR-0014%20Pinned%20Codex%20Gateway%20Capability%20Preflight.md).

## Prove the pinned Codex command-tool loop

Inspect the registered synthetic two-request plan, run it with the already verified local Codex package and base image, then reopen a record offline:

```powershell
npm run benchmark:codex-tool-loop-preflight -- plan
npm run benchmark:codex-tool-loop-preflight -- run --package <absolute-verified-tarball>
npm run benchmark:codex-tool-loop-preflight -- verify --record <absolute-record-directory>
```

The fake Responses upstream emits one Code Mode `exec` call whose JavaScript invokes a nested command tool. The command must read a fresh witness, modify the synthetic checkout, and return a nonce-bound result; Codex must send that result in request two. The controller then requires the exact patch, replays it into a clean worktree, runs the precommitted external judge, checks Git metadata and workspace bounds, scans persisted artifacts for secrets, and verifies complete cleanup. The gateway reserves its hard two-request budget before forwarding and rejects request three.

This is deliberately `integration-capability-only`. Codex's inner sandbox is disabled because it is incompatible with the capability-free container; hardened Docker is the sole enforcement boundary. The scripted fake upstream chose the command, no hosted provider or real credential was used, and the result proves neither production isolation, benchmark eligibility, independent task solving, nor the 98% quality target. See [`ADR-0015`](vault/50%20Decisions/ADR-0015%20Pinned%20Codex%20Tool%20Loop%20Integration%20Preflight.md).

## Qualify a public shakedown judge

DC-02 is the first complete public calibration judge. Point the qualifier at a clean dependency-cruiser checkout containing the registered base commit:

```powershell
npm run benchmark:qualify -- plan --task DC-02 --target-repo <clean-repository>
npm run benchmark:qualify -- qualify --task DC-02 --target-repo <clean-repository>
npm run benchmark:qualify -- verify --task DC-02 --target-repo <clean-repository> --record .derived/shakedown/records/<input-sha256>
```

Qualification creates a machine-bound controller in a separate Git object database, runs the untouched base, reference, and three adversarial patches in fresh worktrees, and fails if cleanup is incomplete. Its local create-only record is deliberately non-evidence: it cannot populate the benchmark manifest, accept a task, or support the 98% target. See [`ADR-0012`](vault/50%20Decisions/ADR-0012%20Public%20Shakedown%20Judge%20Qualification.md).

## Validate

```powershell
npm test
```

The command validates Obsidian notes, links, Bases, Canvas structure, the benchmark manifest, its locked implementation hashes, and benchmark unit tests.

## Current boundaries

- Personal and local-first in v1.
- Codex is the first execution adapter.
- Obsidian is the transparent memory and control surface.
- Git repositories are isolated project workspaces.
- An independent critic may challenge material plans when requested and consented; its advice never replaces deterministic evidence or human authority.
- Codex, Claude Code, and Google Antigravity share the `ai-development-brain` skill and read-only context CLI.
- The same agents share the `shape-software-project` skill and proposal-only project-shaping CLI; it has no canonical-memory or execution authority.
- The same agents share the `deliver-software-feature` skill and feature-work CLI; its attempts and checks are cooperative reports, not independent acceptance evidence.
- The same agents share the `navigate-codebase` skill and Code Layer Navigator CLI; it has fresh-only derived-navigation authority, not source, memory, or acceptance authority.
- The same agents can share the `brain` workbench skill set. Its opening view and proposal resolver are read-only orientation, specialist skills reuse existing governed records, and host-specific skill activation remains outside the core contract.
- The locked orientation map remains a narrow benchmark precursor. Code Layer Navigator v1 is separate so future held-out tasks are not contaminated; symbol/call/type-aware multi-language expansion remains future work.
- The current host adapter is scaffolding, not isolation. The three Docker preflights can demonstrate dated target-only, synthetic gateway-topology, and actual pinned-Codex-through-synthetic-gateway capabilities, but per-attempt container evidence, real-provider credential handling, judge/controller read barriers, hosted TLS compatibility, and model-API-only network enforcement remain explicit freeze blockers.
- External judge result v1 remains evidence-ineligible. DC-02 now has a separate qualified public judge/reference/anti-cheat package, but it is calibration-only and is not registered as benchmark evidence.

The current DC-01 through DC-04 prompts calibrated retrieval and are permanently shakedown-only. No claim of memory effectiveness, project agnosticism, or 98% quality is valid until held-out existing-repository and greenfield suites produce the registered evidence.

## License

AI Development Brain is available under the [MIT License](LICENSE).
