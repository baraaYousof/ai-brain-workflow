# Feature-work input schemas

Send each mutation as one JSON object through `--input -`. Fields are exact: extra and missing keys fail closed. Replace example values; do not copy invented evidence.

## Start

```json
{
  "preferred_route": "fast",
  "scope_flags": {
    "architecture": false,
    "data_model": false,
    "dependency": false,
    "irreversible": false,
    "migration": false,
    "multi_component": false,
    "permission": false,
    "privacy": false,
    "public_interface": false,
    "security": false
  },
  "budgets": {
    "max_tasks": 6,
    "max_attempts_per_task": 2,
    "max_repairs_per_task": 2
  },
  "contract": {
    "behavior": "Externally observable feature behavior.",
    "in_scope": ["Bounded included behavior."],
    "non_goals": ["Explicit exclusion."],
    "interfaces": ["Interface or data boundary."],
    "compatibility": ["Compatibility expectation."],
    "security_privacy": ["Relevant security or privacy constraint."],
    "risks": ["Known risk and consequence."],
    "rollback": "Concrete rollback path."
  },
  "code_anchors": [
    { "path": "src/example.mjs", "symbol": "example", "graph_node": null }
  ],
  "decision_refs": [],
  "assumptions": [],
  "open_questions": []
}
```

Command:

`feature-work.mjs start --project <id> --feature FEAT-NNN --input -`

Every scope flag is required. `max_repairs_per_task` is at most 2 for fast and 3 for deliberate. Anchors use `/`, never an absolute path, `..`, `.git`, or backslashes.

## Record full task notes

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "tasks": [
    {
      "id": "TASK-001",
      "outcome": "One independently inspectable change outcome.",
      "depends_on": [],
      "acceptance_ids": ["AC-001"],
      "constitution_rule_ids": ["CONST-001", "CONST-006"],
      "enabling_reason": null,
      "intended_paths": ["src/example.mjs"],
      "intended_symbols": ["example"],
      "risk": "low"
    }
  ]
}
```

Command:

`feature-work.mjs tasks --project <id> --feature FEAT-NNN --input -`

Task IDs must be unique and dense. Every task is stored in its own complete note with exact Specification, Engineering Constitution, Contract, and Implementation Plan backlinks. It is not a summary. Every acceptance scenario needs task coverage, every task needs at least one known `CONST-NNN` rule, paths must fit the frozen `brain-repository-layout`, dependencies must be acyclic, and high risk forces deliberate planning. Task meaning is immutable after this command.

## Record the separate implementation plan

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "task_order": ["TASK-001"],
  "task_execution": [
    {
      "task_id": "TASK-001",
      "steps": ["Make the smallest reversible change."],
      "check_ids": ["CHECK-001", "CHECK-002", "CHECK-003"]
    }
  ],
  "checks": [
    {
      "id": "CHECK-001",
      "kind": "test",
      "command": "npm test",
      "scope": "Feature regression suite",
      "expected": "Exit zero and the selected feature scenarios pass.",
      "acceptance_ids": ["AC-001"]
    },
    {
      "id": "CHECK-002",
      "kind": "structure",
      "command": "npm run check:structure",
      "scope": "Production repository layout and reviewer entrypoints",
      "expected": "The declared Engineering Constitution structure passes.",
      "acceptance_ids": []
    },
    {
      "id": "CHECK-003",
      "kind": "maintainability",
      "command": "Review changed modules against PROJECT_CONSTITUTION.md and docs/architecture.md",
      "scope": "Human and AI reviewer readability",
      "expected": "Module ownership, naming, boundaries, and maintenance entrypoints remain clear.",
      "acceptance_ids": []
    }
  ]
}
```

Command:

`feature-work.mjs plan --project <id> --feature FEAT-NNN --input -`

`task_order` must contain every immutable task exactly once and place dependencies first. `task_execution` follows the same order and contains only HOW steps plus assigned checks. Check IDs must be unique and dense. `kind` is `build`, `inspection`, `lint`, `maintainability`, `other`, `security`, `structure`, `test`, or `typecheck`. Every plan requires at least one `structure` and one `maintainability` check.

## Issue an action

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "binding_id": "TASK-001"
}
```

Command:

`feature-work.mjs issue --project <id> --feature FEAT-NNN --purpose <review|attempt|validation|repair|completion-review> --input -`

Use `null` for plan review or completion review, `TASK-NNN` for attempt, `CHECK-NNN` for validation, and a failed `ATT-NNN` or `VAL-NNN` event for repair. Preserve the returned `helper_nonce`. Record or void it before its 30-minute expiry; only one nonce may be active.

To cancel an issued action without fabricating an execution report:

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "confirmation": "void-issued-action",
  "reason": "Why the issued action will not proceed."
}
```

`feature-work.mjs void --project <id> --feature FEAT-NNN --nonce <nonce> --input -`

## Plan-review or completion-review record

Generate the packet with the active nonce:

`feature-work.mjs packet --project <id> --feature FEAT-NNN --nonce NON-<hex>`

Then record:

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "critic": "actual-model-and-version",
  "packet_sha256": "<64 lowercase hex>",
  "verdict": "go",
  "summary": "Bounded critic summary.",
  "findings": [],
  "dispositions": []
}
```

Each finding contains exactly `id`, `severity`, `finding`, and `required_change`. Each matching disposition contains exactly `finding_id`, `status` (`resolved` or `accepted-risk`), `decided_by` (`human` or `session-agent`), `decision`, and `evidence`.

Command:

Use `--kind review` before deliberate execution. After all attempts and validations pass, transition from `in-delivery` to `in-review`, issue `completion-review`, generate the new packet, and use `--kind completion-review`. A completion-review packet is bound to the current evidence head and must be freshly reviewed.

`feature-work.mjs record --project <id> --feature FEAT-NNN --kind <review|completion-review> --nonce <nonce> --input -`

## Attempt record

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "task_id": "TASK-001",
  "reported_status": "completed",
  "repo_commit": "<full 40- or 64-character lowercase Git object id>",
  "transcript_tail": "Exact bounded tail from the external execution session.",
  "changed_paths": ["src/example.mjs"],
  "summary": "What the external coding session reports changing.",
  "token_usage": null,
  "wall_time_ms": null
}
```

`reported_status` is `completed`, `blocked`, or `failed`. `changed_paths` must be non-empty and remain within both the immutable task paths and the frozen Engineering Constitution layout.

## Validation record

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "check_id": "CHECK-001",
  "task_ids": ["TASK-001"],
  "reported_exit": 0,
  "reported_result": "pass",
  "repo_commit": "<full Git object id>",
  "transcript_tail": "Exact bounded check-output tail.",
  "evidence_ref": "Repository-relative or local evidence description."
}
```

`reported_result` is `pass`, `fail`, or `blocked`. `task_ids` must exactly match tasks assigned to the check.

## Repair record

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "source_event_id": "VAL-001",
  "task_id": "TASK-001",
  "failure_digest": "Stable description of the observed failure.",
  "action": "Smallest new repair approach.",
  "reported_status": "completed",
  "repo_commit": "<full Git object id>",
  "transcript_tail": "Exact bounded repair-session tail."
}
```

Attempt, validation, and repair records use:

`feature-work.mjs record --project <id> --feature FEAT-NNN --kind <kind> --nonce <nonce> --input -`

## Status transition

```json
{
  "actor": "codex",
  "actor_type": "session-agent",
  "reason": "Why this legal transition is needed.",
  "confirmation": null,
  "maintenance": null
}
```

Command:

`feature-work.mjs transition --project <id> --feature FEAT-NNN --to <status> --input -`

Use `approve-deliberate-plan` with `actor_type: human` to approve a deliberate plan. Use `abandon-feature` with a human to abandon. For handoff, use a human, `declare-maintenance-handoff`, and:

```json
{
  "owner": "maintainer-id",
  "boundaries": ["What this feature owns and what remains outside it."],
  "extension_points": ["Where and how the feature may grow."],
  "invariants": ["Behavior that must remain true."],
  "known_limits": [],
  "known_risks": [],
  "follow_ups": [],
  "code_anchors": [
    { "path": "src/example.mjs", "symbol": "example", "graph_node": null }
  ],
  "decision_refs": [],
  "regression_commands": ["npm test", "npm run check:structure"],
  "next_maintainer_entrypoints": ["README.md", "PROJECT_CONSTITUTION.md", "docs/architecture.md"],
  "rollback": "How a future maintainer can reverse the feature safely.",
  "not_verified": ["Explicitly name any property this workflow did not verify, or use a truthful None statement."]
}
```

Handoff is legal only from `in-review` after a current non-stop completion review whose every finding is dispositioned and whose evidence-head binding still matches. Use the separate human-only `escalate-feature` confirmation to move from `in-review` or `blocked` to `escalated` when evidence cannot justify handoff.

## Migrate an eligible legacy feature

```json
{
  "actor": "project-owner",
  "actor_type": "human",
  "confirmation": "migrate-feature-record-layout",
  "task_constitution_rules": [
    {
      "task_id": "TASK-001",
      "constitution_rule_ids": ["CONST-001", "CONST-006"]
    }
  ]
}
```

Command:

`feature-work.mjs migrate --project <id> --feature FEAT-NNN --input -`

Migration is intentionally narrow: only intact legacy `proposed` or `blocked` records with no issued nonce or delivery events are eligible. The legacy Delivery file is retained unchanged and hash-linked. In-flight or completed history is refused rather than rewritten into invented completion-review evidence.

## Refresh a changed source slice

Only from `proposed` or `blocked`:

```json
{
  "actor": "project-owner",
  "actor_type": "human",
  "confirmation": "refresh-feature-source",
  "reason": "Why the changed specification slice should replace the frozen source."
}
```

This returns the feature to `proposed` and invalidates plan approval. It preserves history, but old attempt/check/repair reports cannot satisfy the refreshed plan hash.

## Project decision

```json
{
  "actor": "project-owner",
  "actor_type": "human",
  "scope": "project",
  "feature_id": "FEAT-001",
  "task_id": null,
  "status": "chosen",
  "decision": "The bounded choice.",
  "rationale": "Why this choice fits the constraints.",
  "alternatives": ["Rejected alternative."],
  "evidence": "Decision evidence or explicit human judgment.",
  "canonical_adr": null
}
```

Command:

`feature-work.mjs decision --project <id> --input -`

Scopes are `local`, `project`, `product`, `architecture`, `security`, or `migration`. Product, architecture, security, and migration scopes require a human. Status is `chosen`, `rejected`, or `superseded`.
