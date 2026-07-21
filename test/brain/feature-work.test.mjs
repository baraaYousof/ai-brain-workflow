import { deepEqual, equal, match, ok, rejects } from "node:assert/strict";
import { after, test } from "node:test";
import { Readable, Writable } from "node:stream";
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runFeatureWorkCli } from "../../src/delivery/cli.mjs";
import {
  FEATURE_WORK_LIMITS,
  FeatureWorkError,
  createFeatureWorkService,
  validateFeatureStartInput,
} from "../../src/delivery/feature-work.mjs";
import { createProjectDraftService } from "../../src/planning/project-draft.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const temporaryRoots = [];

after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { recursive: true, force: true })));
});

function hasFeatureCode(code) {
  return (error) => error instanceof FeatureWorkError && error.code === code;
}

async function replaceTokens(path, replacements) {
  let content = await readFile(path, "utf8");
  for (const [token, replacement] of Object.entries(replacements)) {
    ok(content.includes(token), `${path} should contain ${token}`);
    content = content.replaceAll(token, replacement);
  }
  await writeFile(path, content, "utf8");
}

function projectFeatures() {
  return [
    { id: "FEAT-001", name: "Bounded delivery", outcome: "A feature is delivered through bounded serial records." },
    { id: "FEAT-002", name: "Risky interface", outcome: "A public interface change follows a deliberate review path." },
  ];
}

function projectScenarios() {
  return [
    {
      id: "AC-001",
      feature_ids: ["FEAT-001"],
      given: "A planning-ready feature",
      when: "The feature is delivered",
      then: "Its bounded records retain task and validation traceability",
    },
    {
      id: "AC-002",
      feature_ids: ["FEAT-002"],
      given: "A material interface change",
      when: "Its plan is approved",
      then: "An independent review and human gate are recorded",
    },
  ];
}

async function completeProject(workspace, planning) {
  await replaceTokens(join(workspace, "00 Intake.md"), {
    "{{FIELD:USERS_AND_PROBLEM}}": "Developers need governed feature delivery after project shaping.",
    "{{FIELD:DESIRED_OUTCOMES}}": "One feature moves through bounded planning, reports, repair, and maintenance.",
    "{{FIELD:SCOPE_BOUNDARIES}}": "Proposal records only; repository execution stays outside the helper.",
    "{{FIELD:CONSTRAINTS}}": "Dependency-free, local, serial, and project agnostic.",
    "{{FIELD:SUCCESS_EVIDENCE}}": "Adversarial structural tests and explicit human gates.",
    "{{FIELD:CLARIFICATION_RECORD_JSON}}": "[]",
    "{{FIELD:ASSUMPTIONS}}": "The local vault and repository remain available.",
    "{{FIELD:OPEN_PRODUCT_QUESTIONS}}": "None.",
    "{{FIELD:HUMAN_DECISIONS}}": "The human selected proposal-only feature delivery.",
  });
  await replaceTokens(join(workspace, "10 Architecture Draft.md"), {
    "{{FIELD:CONTEXT_AND_GOALS}}": "Turn one stable feature slice into serial, inspectable delivery records.",
    "{{FIELD:QUALITY_ATTRIBUTES}}": "Bounded, deterministic, reversible, local, and honest.",
    "{{FIELD:SYSTEM_BOUNDARY}}": "The helper writes proposals and never opens the project repository.",
    "{{FIELD:COMPONENTS}}": "Contract note, delivery note, decision ledger, skill, and CLI.",
    "{{FIELD:DATA_FLOW}}": "Specification slice to plan to reported attempts and checks to maintenance handoff.",
    "{{FIELD:CONTROL_FLOW}}": "One nonce permits one serial recorded action; humans own material gates.",
    "{{FIELD:INTERFACES}}": "JSON stdin/stdout and Obsidian Markdown JSON blocks.",
    "{{FIELD:SECURITY_PRIVACY}}": "No network or executor; project proposals are ignored from public Git.",
    "{{FIELD:FAILURE_RECOVERY}}": "Locks and hashes detect collisions; private history restores edits.",
    "{{FIELD:ALTERNATIVES}}": "A daemon and database add no value to this bounded slice.",
    "{{FIELD:ARCHITECTURE_DECISIONS_JSON}}": JSON.stringify([{
      id: "DEC-001",
      owner: "human",
      disposition: "chosen",
      decision: "Keep feature delivery proposal-only and serial.",
      rationale: "It preserves the runtime evidence gate and token discipline.",
    }], null, 2),
    "{{FIELD:VERIFICATION_STRATEGY}}": "Structural checks, adversarial unit tests, vault validation, and human review.",
    "{{FIELD:ROLLBACK_EVOLUTION}}": "Remove the isolated helper and templates without changing canonical runtime.",
    "{{FIELD:ARCHITECTURE_RISKS}}": "Self-reported observations are not independent evidence.",
  });
  await replaceTokens(join(workspace, "15 Engineering Constitution.md"), {
    "{{FIELD:TECHNOLOGY_STACK}}": "Node.js 22, dependency-free ECMAScript modules, and Markdown proposal records.",
    "{{FIELD:REPOSITORY_LAYOUT_JSON}}": JSON.stringify({
      version: 1,
      technology_stack: [{ name: "Node.js", role: "Local CLI runtime", version_policy: ">=22" }],
      reviewer_files: ["README.md", "AGENTS.md", "PROJECT_CONSTITUTION.md", "docs/architecture.md"],
      source_roots: ["src"],
      test_roots: ["test"],
      frontend: { applicable: false, root: null, not_applicable_reason: "The product is a local CLI and has no frontend runtime." },
      backend: { applicable: false, root: null, not_applicable_reason: "The product has no server; CLI modules are under src." },
      architecture_map: "docs/architecture.md",
      entrypoints: [{ name: "Feature module", path: "src/feature.mjs", purpose: "Expose bounded feature behavior." }],
      commands: [
        { kind: "structure", applicable: true, command: "npm run check:structure", not_applicable_reason: null },
        { kind: "test", applicable: true, command: "npm test", not_applicable_reason: null },
        { kind: "lint", applicable: false, command: null, not_applicable_reason: "The dependency-free fixture has no linter." },
      ],
    }, null, 2),
    "{{FIELD:MODULE_BOUNDARIES}}": "Feature code, tests, reviewer docs, and workflow records remain separated.",
    "{{FIELD:NAMING_RULES}}": "Use descriptive portable paths and stable IDs.",
    "{{FIELD:TESTING_QUALITY_GATES}}": "Structure, maintainability, and regression checks are predeclared and reported.",
    "{{FIELD:ERRORS_OBSERVABILITY}}": "Use typed bounded errors and explicit evidence tails.",
    "{{FIELD:SECURITY_CONFIGURATION}}": "No hidden network, credentials, or implicit configuration.",
    "{{FIELD:REVIEWER_ENTRYPOINTS}}": "README, AGENTS, PROJECT_CONSTITUTION, and the architecture map lead review.",
    "{{FIELD:MAINTENANCE_EVOLUTION}}": "Preserve extension points, rollback, regression commands, and known limits.",
    "{{FIELD:CONSTITUTION_RULES_JSON}}": JSON.stringify([
      { id: "CONST-001", category: "architecture", requirement: "Keep responsibilities in declared modules.", applies_to: ["src"], enforcement: "both" },
      { id: "CONST-002", category: "documentation", requirement: "Keep reviewer entrypoints accurate.", applies_to: ["README.md", "AGENTS.md", "PROJECT_CONSTITUTION.md", "docs/architecture.md"], enforcement: "review" },
      { id: "CONST-003", category: "errors-observability", requirement: "Return typed bounded failures.", applies_to: ["src"], enforcement: "both" },
      { id: "CONST-004", category: "maintenance", requirement: "Record boundaries and rollback.", applies_to: ["src", "test"], enforcement: "review" },
      { id: "CONST-005", category: "naming", requirement: "Use descriptive portable names.", applies_to: ["src", "test"], enforcement: "review" },
      { id: "CONST-006", category: "security-configuration", requirement: "Keep secrets and hidden network behavior out of source.", applies_to: ["src"], enforcement: "both" },
      { id: "CONST-007", category: "testing", requirement: "Run declared structure and regression checks.", applies_to: ["test"], enforcement: "automated" },
    ], null, 2),
    "{{FIELD:ENGINEERING_UNCERTAINTIES}}": "None.",
  });
  await replaceTokens(join(workspace, "30 Specification Draft.md"), {
    "{{FIELD:PRODUCT_OUTCOME}}": "A developer can deliver one feature through a governed proposal record.",
    "{{FIELD:USERS_AND_VALUE}}": "Coding agents recover precise next actions with less repeated context.",
    "{{FIELD:INCLUDED_SCOPE}}": "Feature contracts, tasks, attempts, checks, repair limits, decisions, and handoff.",
    "{{FIELD:NON_GOALS}}": "No executor, provider transport, canonical promotion, product acceptance, or release action.",
    "{{FIELD:SPEC_CONSTRAINTS}}": "Local Node.js helper with no runtime packages.",
    "{{FIELD:SPEC_INTERFACES_DATA}}": "Stable JSON records embedded in Obsidian Markdown.",
    "{{FIELD:FEATURES_JSON}}": JSON.stringify(projectFeatures(), null, 2),
    "{{FIELD:ACCEPTANCE_SCENARIOS_JSON}}": JSON.stringify(projectScenarios(), null, 2),
    "{{FIELD:SPEC_ROLLOUT_ROLLBACK}}": "Pilot in proposal space; remove generated local records to roll back.",
    "{{FIELD:SPEC_VERIFICATION_PLAN}}": "Run deterministic lifecycle and adversarial tests.",
    "{{FIELD:TRACEABILITY}}": "FEAT-001 maps to AC-001; FEAT-002 maps to AC-002.",
    "{{FIELD:REMAINING_UNCERTAINTIES}}": "None.",
  });
  const packet = await planning.packet({ projectId: workspace.split(/[\\/]/u).at(-1) });
  await planning.recordReview({
    projectId: workspace.split(/[\\/]/u).at(-1),
    packetSha256: packet.packet_sha256,
    critic: "fixture-critic",
    output: JSON.stringify({ verdict: "go", summary: "The fixture is structurally coherent.", findings: [] }),
  });
  const intakePath = join(workspace, "00 Intake.md");
  const intake = await readFile(intakePath, "utf8");
  await writeFile(
    intakePath,
    intake.replace("workflow_status: draft", "workflow_status: planning-ready").replace("status_decided_by: pending", "status_decided_by: human"),
    "utf8",
  );
}

async function makeFixture({ nonceFactory, clock: suppliedClock } = {}) {
  const root = await mkdtemp(join(tmpdir(), "feature-work-"));
  temporaryRoots.push(root);
  const vault = join(root, "vault");
  const repository = join(root, "project-repository");
  await mkdir(join(vault, "00 System"), { recursive: true });
  await mkdir(join(vault, "20 Templates"), { recursive: true });
  await mkdir(join(vault, "30 Proposals", "Projects"), { recursive: true });
  await mkdir(repository);
  await writeFile(join(vault, "Home.md"), "# Fixture brain\n", "utf8");
  await writeFile(join(vault, "00 System", "Memory Contract.md"), "# Fixture memory contract\n", "utf8");
  for (const name of [
    "Project Intake.md",
    "Architecture Draft.md",
    "Engineering Constitution.md",
    "Critical Review.md",
    "Specification Draft.md",
    "Feature Contract.md",
    "Feature Delivery.md",
    "Feature Task.md",
    "Feature Implementation Plan.md",
    "Feature Execution.md",
    "Feature Verification.md",
    "Feature Maintenance.md",
    "Project Decision Ledger.md",
  ]) {
    await copyFile(join(repositoryRoot, "vault", "20 Templates", name), join(vault, "20 Templates", name));
  }
  let tick = 0;
  const clock = suppliedClock ?? (() => new Date(Date.UTC(2026, 6, 19, 12, 0, tick++)));
  const planning = await createProjectDraftService({ vaultRoot: vault, clock, idFactory: () => "abcddcba" });
  const created = await planning.start({
    title: "Fixture Product",
    slug: "fixture-product",
    idea: "Build a bounded feature workflow.",
    repository,
  });
  await completeProject(created.workspace_path, planning);
  const projectCheck = await planning.check({ projectId: created.project_id });
  equal(projectCheck.planning_ready_structural, true);
  let nonce = 0;
  const service = await createFeatureWorkService({
    vaultRoot: vault,
    clock,
    nonceFactory: nonceFactory ?? (() => (++nonce).toString(16).padStart(24, "0")),
  });
  return { root, vault, repository, planning, service, ...created };
}

function flags(overrides = {}) {
  return {
    architecture: false,
    data_model: false,
    dependency: false,
    irreversible: false,
    migration: false,
    multi_component: false,
    permission: false,
    privacy: false,
    public_interface: false,
    security: false,
    ...overrides,
  };
}

function startInput({ deliberate = false, scope = {}, codeAnchors = [{ path: "src/feature.mjs", symbol: "deliverFeature", graph_node: null }] } = {}) {
  return {
    preferred_route: deliberate ? "deliberate" : "fast",
    scope_flags: flags(scope),
    budgets: { max_tasks: 4, max_attempts_per_task: 3, max_repairs_per_task: deliberate || Object.values(scope).some(Boolean) ? 3 : 2 },
    contract: {
      behavior: "Return the specified observable outcome without hidden side effects.",
      in_scope: ["Implement the selected specification feature."],
      non_goals: ["No unrelated refactor."],
      interfaces: ["Preserve the declared module boundary."],
      compatibility: ["Keep existing callers compatible."],
      security_privacy: ["Do not expose secrets or personal data."],
      risks: ["Self-reported checks need separate release authority."],
      rollback: "Revert the feature commit and its isolated records.",
    },
    code_anchors: codeAnchors,
    decision_refs: [],
    assumptions: [],
    open_questions: [],
  };
}

function planInput(featureId = "FEAT-001") {
  const acceptanceId = featureId === "FEAT-001" ? "AC-001" : "AC-002";
  return {
    actor: "codex",
    actor_type: "session-agent",
    tasks: [{
      id: "TASK-001",
      outcome: "Implement the smallest observable feature change.",
      depends_on: [],
      acceptance_ids: [acceptanceId],
      constitution_rule_ids: ["CONST-001", "CONST-002", "CONST-003", "CONST-004", "CONST-005", "CONST-006", "CONST-007"],
      enabling_reason: null,
      intended_paths: ["src/feature.mjs"],
      intended_symbols: ["deliverFeature"],
      steps: ["Inspect the narrow change surface.", "Implement the bounded change."],
      check_ids: ["CHECK-001", "CHECK-002", "CHECK-003"],
      risk: "low",
    }],
    checks: [{
      id: "CHECK-001",
      kind: "test",
      command: "npm test",
      scope: "Selected feature and regression suite",
      expected: "Exit zero with the mapped acceptance scenario covered.",
      acceptance_ids: [acceptanceId],
    }, {
      id: "CHECK-002",
      kind: "structure",
      command: "npm run check:structure",
      scope: "Declared production roots and reviewer entrypoints",
      expected: "Every required root, module boundary, and reviewer file is present.",
      acceptance_ids: [],
    }, {
      id: "CHECK-003",
      kind: "maintainability",
      command: "human-review --architecture docs/architecture.md",
      scope: "Naming, module boundaries, and maintainer readability",
      expected: "A developer can identify entrypoints, responsibilities, tests, and extension points.",
      acceptance_ids: [],
    }],
  };
}

function taskSetInput(plan) {
  return {
    actor: plan.actor,
    actor_type: plan.actor_type,
    tasks: plan.tasks.map(({ steps, check_ids, ...task }) => task),
  };
}

function implementationPlanInput(plan) {
  return {
    actor: plan.actor,
    actor_type: plan.actor_type,
    task_order: plan.tasks.map((task) => task.id),
    task_execution: plan.tasks.map((task) => ({ task_id: task.id, steps: task.steps, check_ids: task.check_ids })),
    checks: plan.checks,
  };
}

function transitionInput({ human = false, confirmation = null, maintenance = null, reason = "Advance the bounded feature lifecycle." } = {}) {
  return {
    actor: human ? "project-owner" : "codex",
    actor_type: human ? "human" : "session-agent",
    reason,
    confirmation,
    maintenance,
  };
}

async function startAndPlan(fixture, { featureId = "FEAT-001", input = startInput() } = {}) {
  const started = await fixture.service.start({ projectId: fixture.project_id, featureId, input });
  const plan = planInput(featureId);
  await fixture.service.setTasks({ projectId: fixture.project_id, featureId, input: taskSetInput(plan) });
  const planned = await fixture.service.setPlan({ projectId: fixture.project_id, featureId, input: implementationPlanInput(plan) });
  return { started, planned };
}

async function enterFastDelivery(fixture) {
  await startAndPlan(fixture);
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "planned", input: transitionInput() });
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "in-delivery", input: transitionInput() });
}

async function recordAttempt(fixture, reportedStatus = "completed", taskId = "TASK-001") {
  const issued = await fixture.service.issue({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    purpose: "attempt",
    input: { actor: "codex", actor_type: "session-agent", binding_id: taskId },
  });
  const recorded = await fixture.service.record({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    nonce: issued.helper_nonce,
    kind: "attempt",
    input: {
      actor: "codex",
      actor_type: "session-agent",
      task_id: taskId,
      reported_status: reportedStatus,
      repo_commit: "a".repeat(40),
      transcript_tail: `External coding session reported ${reportedStatus}.`,
      changed_paths: [taskId === "TASK-002" ? "src/adapter.mjs" : "src/feature.mjs"],
      summary: "Bounded external coding-session report.",
      token_usage: null,
      wall_time_ms: null,
    },
  });
  return { issued, recorded };
}

async function recordValidation(fixture, reportedResult = "pass", taskIds = ["TASK-001"], checkId = "CHECK-001") {
  const issued = await fixture.service.issue({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    purpose: "validation",
    input: { actor: "codex", actor_type: "session-agent", binding_id: checkId },
  });
  return fixture.service.record({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    nonce: issued.helper_nonce,
    kind: "validation",
    input: {
      actor: "codex",
      actor_type: "session-agent",
      check_id: checkId,
      task_ids: taskIds,
      reported_exit: reportedResult === "pass" ? 0 : 1,
      reported_result: reportedResult,
      repo_commit: "a".repeat(40),
      transcript_tail: `External check session reported ${reportedResult}.`,
      evidence_ref: "local test-output tail",
    },
  });
}

async function recordAllPassingValidations(fixture) {
  for (const checkId of ["CHECK-001", "CHECK-002", "CHECK-003"]) {
    await recordValidation(fixture, "pass", ["TASK-001"], checkId);
  }
}

async function completeReview(fixture) {
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "in-review", input: transitionInput() });
  const issued = await fixture.service.issue({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    purpose: "completion-review",
    input: { actor: "codex", actor_type: "session-agent", binding_id: null },
  });
  const packet = await fixture.service.packet({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce });
  await fixture.service.record({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    nonce: issued.helper_nonce,
    kind: "completion-review",
    input: {
      actor: "codex",
      actor_type: "session-agent",
      critic: "independent-completion-critic",
      packet_sha256: packet.packet_sha256,
      verdict: "go",
      summary: "The exact tested feature packet has no stop-ship finding.",
      findings: [],
      dispositions: [],
    },
  });
}

function maintenanceInput() {
  return {
    owner: "project-maintainer",
    boundaries: ["Feature behavior remains inside the declared source module."],
    extension_points: ["Add behavior behind the existing module boundary."],
    invariants: ["Preserve mapped acceptance behavior and serial record history."],
    known_limits: ["Validation observations remain cooperative reports."],
    known_risks: ["A separate release authority still needs independent evidence."],
    follow_ups: [],
    code_anchors: [{ path: "src/feature.mjs", symbol: "deliverFeature", graph_node: null }],
    decision_refs: [],
    regression_commands: ["npm test", "npm run check:structure"],
    next_maintainer_entrypoints: ["README.md", "docs/architecture.md", "src/feature.mjs"],
    rollback: "Revert the feature commit and re-run the predeclared checks.",
    not_verified: ["Product acceptance, release readiness, and deployment were not verified."],
  };
}

async function downgradeEmptyFeatureToLegacy(fixture, featureId = "FEAT-001") {
  const contractPath = join(fixture.workspace_path, `40 ${featureId} Contract.md`);
  let contract = await readFile(contractPath, "utf8");
  contract = contract
    .replace(/^record_layout_version:.*\n/gmu, "")
    .replace(/^constitution_snapshot_sha256:.*\n/gmu, "")
    .replace(/^constitution_source_sha256:.*\n/gmu, "")
    .replace(/^task_count:.*\n/gmu, "")
    .replace(/^tasks_set_sha256:.*\n/gmu, "")
    .replace(/^evidence_event_count:.*\n/gmu, "")
    .replace(/^evidence_chain_head:.*\n/gmu, "")
    .replace(/\n## Frozen engineering constitution\n[\s\S]*?\n## Scope classification\n/u, "\n## Scope classification\n")
    .replace(/\n## Evidence anchor\n[\s\S]*$/u, "")
    .trimEnd();
  contract += "\n\n## Maintenance handoff\n\n```json brain-feature-maintenance\nnull\n```\n";
  await writeFile(contractPath, contract, "utf8");
  for (const name of [
    `46 ${featureId} Implementation Plan.md`,
    `43 ${featureId} Execution.md`,
    `44 ${featureId} Verification.md`,
    `45 ${featureId} Maintenance.md`,
  ]) await rm(join(fixture.workspace_path, name), { force: true });
  let deliveryBody = await readFile(join(fixture.vault, "20 Templates", "Feature Delivery.md"), "utf8");
  deliveryBody = deliveryBody.slice(deliveryBody.indexOf("\n---\n", 4) + 5)
    .replace("{{FEATURE_ID}}", featureId)
    .replace("{{FEATURE_NAME}}", "Bounded delivery")
    .replace("{{PLAN_JSON}}", JSON.stringify({ revision: 0, recorded_at: null, recorded_by: null, recorded_by_type: null, tasks: [], checks: [] }, null, 2))
    .replace("{{NONCES_JSON}}", "[]")
    .replace("{{EVENTS_JSON}}", "[]");
  const delivery = `---\nid: "${fixture.project_id}-${featureId.toLowerCase()}-delivery"\nkind: planning-proposal\nscope: feature\nproject: "${fixture.project_id}"\nfeature: "${featureId}"\ncreated_at: "2026-07-19T12:00:00.000Z"\nplan_revision: 0\nissued_nonce_count: 0\nnonce_chain_head: null\ndelivery_event_count: 0\ndelivery_chain_head: null\ntags:\n  - brain/proposal\n  - brain/feature-delivery\n---\n${deliveryBody}`;
  const path = join(fixture.workspace_path, `41 ${featureId} Delivery.md`);
  await writeFile(path, delivery, "utf8");
  return path;
}

test("start freezes only the selected source slice and forces material scope to deliberate", async () => {
  const fixture = await makeFixture();
  const result = await fixture.service.start({
    projectId: fixture.project_id,
    featureId: "FEAT-002",
    input: startInput({ scope: { public_interface: true } }),
  });
  equal(result.route, "deliberate");
  deepEqual(result.files, ["35 Project Decision Ledger.md", "40 FEAT-002 Contract.md", "46 FEAT-002 Implementation Plan.md", "43 FEAT-002 Execution.md", "44 FEAT-002 Verification.md", "45 FEAT-002 Maintenance.md"]);
  const contract = await fixture.service.slice({ projectId: fixture.project_id, featureId: "FEAT-002", kind: "contract" });
  equal(contract.content.source.feature.id, "FEAT-002");
  deepEqual(contract.content.source.acceptance_scenarios.map((scenario) => scenario.id), ["AC-002"]);
  equal(contract.content.route.serial_only, true);
  equal(contract.content.route.selected, "deliberate");
});

test("unknown features and duplicate feature workspaces fail without overwrite", async () => {
  const fixture = await makeFixture();
  await rejects(
    () => fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-999", input: startInput() }),
    hasFeatureCode("UNKNOWN_FEATURE"),
  );
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  await rejects(
    () => fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() }),
    hasFeatureCode("CREATE_CONFLICT"),
  );
  const contract = await fixture.service.slice({ projectId: fixture.project_id, featureId: "FEAT-001", kind: "contract" });
  equal(contract.content.source.feature.id, "FEAT-001");
});

test("template-like text in untrusted contract data is preserved literally", async () => {
  const fixture = await makeFixture();
  const input = startInput();
  input.contract.behavior = "Preserve {{CODE_ANCHORS_JSON}} and {{TRANSITIONS_JSON}} as literal user data.";
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input });
  const contract = await fixture.service.slice({ projectId: fixture.project_id, featureId: "FEAT-001", kind: "contract" });
  equal(contract.content.contract.behavior, input.contract.behavior);
  const plan = planInput();
  plan.tasks[0].outcome = "Preserve $&, $`, and $' as literal task text.";
  await fixture.service.setTasks({ projectId: fixture.project_id, featureId: "FEAT-001", input: taskSetInput(plan) });
  await fixture.service.setPlan({ projectId: fixture.project_id, featureId: "FEAT-001", input: implementationPlanInput(plan) });
  const storedTask = await fixture.service.slice({ projectId: fixture.project_id, featureId: "FEAT-001", kind: "task", id: "TASK-001" });
  equal(storedTask.content.exact_task.outcome, plan.tasks[0].outcome);
});

test("fast route reaches only a structurally declared handoff with self-reported observations", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  await recordAttempt(fixture, "completed");
  await recordAllPassingValidations(fixture);
  await completeReview(fixture);
  await fixture.service.transition({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    to: "handoff-declared",
    input: transitionInput({
      human: true,
      confirmation: "declare-maintenance-handoff",
      maintenance: maintenanceInput(),
    }),
  });
  const checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  equal(checked.blocker_count, 0);
  equal(checked.feature_status, "handoff-declared");
  equal(checked.delivery_record_complete, true);
  equal(checked.validation_record_complete, true);
  equal(checked.all_validations_reported_passing, true);
  equal(checked.completion_review_complete, true);
  equal(checked.maintenance_handoff_complete, true);
  equal(checked.handoff_declared_structural, true);
  equal(checked.semantic_quality_verified, false);
  equal(checked.acceptance_effect, null);
  equal(checked.canonical_memory_write, false);
});

test("deliberate route requires a current independent review and explicit human plan gate", async () => {
  const fixture = await makeFixture();
  await startAndPlan(fixture, { featureId: "FEAT-002", input: startInput({ scope: { security: true } }) });
  await rejects(
    () => fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-002", to: "planned", input: transitionInput() }),
    hasFeatureCode("HUMAN_GATE"),
  );
  const issued = await fixture.service.issue({
    projectId: fixture.project_id,
    featureId: "FEAT-002",
    purpose: "review",
    input: { actor: "codex", actor_type: "session-agent", binding_id: null },
  });
  const packet = await fixture.service.packet({
    projectId: fixture.project_id,
    featureId: "FEAT-002",
    nonce: issued.helper_nonce,
  });
  equal(packet.external_transmission_requires_user_consent, true);
  equal(packet.complete, true);
  await fixture.service.record({
    projectId: fixture.project_id,
    featureId: "FEAT-002",
    nonce: issued.helper_nonce,
    kind: "review",
    input: {
      actor: "codex",
      actor_type: "session-agent",
      critic: "claude-fable-5",
      packet_sha256: packet.packet_sha256,
      verdict: "go",
      summary: "The bounded plan is coherent.",
      findings: [{ id: "F-001", severity: "high", finding: "Public behavior needs rollback clarity.", required_change: "Confirm the rollback boundary." }],
      dispositions: [{ finding_id: "F-001", status: "resolved", decided_by: "human", decision: "The contract rollback applies to the public boundary.", evidence: "Explicit project-owner decision." }],
    },
  });
  const transition = await fixture.service.transition({
    projectId: fixture.project_id,
    featureId: "FEAT-002",
    to: "planned",
    input: transitionInput({ human: true, confirmation: "approve-deliberate-plan" }),
  });
  equal(transition.feature_status, "planned");
  match(transition.plan_sha256, /^[a-f0-9]{64}$/u);
});

test("review records cannot forge a material session-agent disposition", async () => {
  const fixture = await makeFixture();
  await startAndPlan(fixture, { featureId: "FEAT-002", input: startInput({ deliberate: true }) });
  const issued = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-002", purpose: "review", input: { actor: "codex", actor_type: "session-agent", binding_id: null } });
  const packet = await fixture.service.packet({ projectId: fixture.project_id, featureId: "FEAT-002", nonce: issued.helper_nonce });
  await rejects(
    () => fixture.service.record({
      projectId: fixture.project_id,
      featureId: "FEAT-002",
      nonce: issued.helper_nonce,
      kind: "review",
      input: {
        actor: "codex",
        actor_type: "session-agent",
        critic: "critic",
        packet_sha256: packet.packet_sha256,
        verdict: "revise",
        summary: "Material issue.",
        findings: [{ id: "F-001", severity: "critical", finding: "Critical risk.", required_change: "Resolve it." }],
        dispositions: [{ finding_id: "F-001", status: "accepted-risk", decided_by: "session-agent", decision: "Ignore it.", evidence: "Agent assertion." }],
      },
    }),
    hasFeatureCode("HUMAN_GATE"),
  );
});

test("source drift after immutable task recording requires an explicit replacement feature", async () => {
  const fixture = await makeFixture();
  await startAndPlan(fixture);
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "planned", input: transitionInput() });
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "in-delivery", input: transitionInput() });
  await recordAttempt(fixture, "completed");
  await recordValidation(fixture, "pass");
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "blocked", input: transitionInput({ reason: "Pause before accepting the refined source." }) });
  const specificationPath = join(fixture.workspace_path, "30 Specification Draft.md");
  const specification = await readFile(specificationPath, "utf8");
  await writeFile(specificationPath, specification.replace("Its bounded records retain task and validation traceability", "Its records retain updated task, validation, and maintenance traceability"), "utf8");
  const checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(checked.blockers.some((blocker) => blocker.code === "SOURCE_DRIFT"));
  await rejects(
    () => fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "review", input: { actor: "codex", actor_type: "session-agent", binding_id: null } }),
    hasFeatureCode("SOURCE_DRIFT"),
  );
  await rejects(
    () => fixture.service.refreshSource({
      projectId: fixture.project_id,
      featureId: "FEAT-001",
      input: { actor: "project-owner", actor_type: "human", confirmation: "refresh-feature-source", reason: "The human approved the refined acceptance wording." },
    }),
    hasFeatureCode("TASKS_ALREADY_RECORDED"),
  );
});

test("line-ending-only specification changes do not create false source drift", async () => {
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  const specificationPath = join(fixture.workspace_path, "30 Specification Draft.md");
  const specification = await readFile(specificationPath, "utf8");
  await writeFile(specificationPath, specification.replaceAll("\n", "\r\n"), "utf8");
  const checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  equal(checked.blockers.some((blocker) => blocker.code === "SOURCE_DRIFT"), false);
  equal(checked.warnings.some((warning) => warning.code === "SPECIFICATION_CHANGED_OUTSIDE_SLICE"), false);
});

test("plan edits after approval are detected even when made outside the helper", async () => {
  const fixture = await makeFixture();
  await startAndPlan(fixture);
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "planned", input: transitionInput() });
  const planPath = join(fixture.workspace_path, "46 FEAT-001 Implementation Plan.md");
  const plan = await readFile(planPath, "utf8");
  await writeFile(planPath, plan.replace("Implement the bounded change.", "Implement a silently expanded feature change."), "utf8");
  const checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(checked.blockers.some((blocker) => blocker.code === "PLAN_HASH_MISMATCH"));
  await rejects(
    () => fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "in-delivery", input: transitionInput() }),
    hasFeatureCode("PLAN_NOT_APPROVED"),
  );
});

test("a revised plan cannot redefine task or check records already bound to history", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  await recordAttempt(fixture, "failed");
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "blocked", input: transitionInput({ reason: "Replan after a reported failed attempt." }) });
  const revised = planInput();
  revised.tasks[0].steps[1] = "Silently redefine how the task bound to history is executed.";
  await rejects(
    () => fixture.service.setPlan({ projectId: fixture.project_id, featureId: "FEAT-001", input: implementationPlanInput(revised) }),
    hasFeatureCode("HISTORICAL_REFERENCE"),
  );
});

test("a manually raised material scope flag cannot keep the stored fast route", async () => {
  const fixture = await makeFixture();
  await startAndPlan(fixture);
  const contractPath = join(fixture.workspace_path, "40 FEAT-001 Contract.md");
  const contract = await readFile(contractPath, "utf8");
  await writeFile(contractPath, contract.replace('"security": false', '"security": true'), "utf8");
  await rejects(
    () => fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "planned", input: transitionInput() }),
    hasFeatureCode("ROUTE_MISMATCH"),
  );
  const checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(checked.blockers.some((blocker) => blocker.code === "ROUTE_MISMATCH"));
});

test("recording requires complete bounded observations, actor binding, and a one-use nonce", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  const issued = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } });
  const incomplete = {
    actor: "codex",
    actor_type: "session-agent",
    task_id: "TASK-001",
    reported_status: "completed",
    repo_commit: "a".repeat(40),
    changed_paths: ["src/feature.mjs"],
    summary: "Missing its transcript field.",
    token_usage: null,
    wall_time_ms: null,
  };
  await rejects(
    () => fixture.service.record({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce, kind: "attempt", input: incomplete }),
    hasFeatureCode("INVALID_INPUT"),
  );
  await rejects(
    () => fixture.service.record({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce, kind: "attempt", input: { ...incomplete, transcript_tail: "Tail", actor: "another-agent" } }),
    hasFeatureCode("NONCE_ACTOR_MISMATCH"),
  );
  const complete = { ...incomplete, transcript_tail: "Exact bounded external output tail." };
  await fixture.service.record({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce, kind: "attempt", input: complete });
  await rejects(
    () => fixture.service.record({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce, kind: "attempt", input: complete }),
    hasFeatureCode("INVALID_NONCE"),
  );
});

test("serial issuance rejects concurrent action slots", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } });
  await rejects(
    () => fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } }),
    hasFeatureCode("ACTIVE_NONCE"),
  );
});

test("an issued action can be voided without fabricating an execution report", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  const issued = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } });
  const voided = await fixture.service.voidNonce({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    nonce: issued.helper_nonce,
    input: { actor: "codex", actor_type: "session-agent", confirmation: "void-issued-action", reason: "The user paused repository work before execution." },
  });
  equal(voided.voided_purpose, "attempt");
  match(voided.event_id, /^VOID-001$/u);
  const next = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } });
  match(next.helper_nonce, /^NON-[a-f0-9]{24}$/u);
});

test("nonce collisions fail closed instead of reusing an earlier action id", async () => {
  const fixture = await makeFixture({ nonceFactory: () => "1".padStart(24, "0") });
  await enterFastDelivery(fixture);
  const issued = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } });
  await fixture.service.voidNonce({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    nonce: issued.helper_nonce,
    input: { actor: "codex", actor_type: "session-agent", confirmation: "void-issued-action", reason: "Consume the first deterministic test nonce." },
  });
  await rejects(
    () => fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } }),
    hasFeatureCode("NONCE_COLLISION"),
  );
});

test("repair fingerprints reject repeated approaches and route caps are enforced at issuance", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  const firstFailure = await recordAttempt(fixture, "failed");
  const repairNonce = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "repair", input: { actor: "codex", actor_type: "session-agent", binding_id: firstFailure.recorded.event_id } });
  const repair = {
    actor: "codex",
    actor_type: "session-agent",
    source_event_id: firstFailure.recorded.event_id,
    task_id: "TASK-001",
    failure_digest: "Parser rejects the same malformed record.",
    action: "Correct the narrow parser branch.",
    reported_status: "failed",
    repo_commit: "b".repeat(40),
    transcript_tail: "External repair session reported the parser branch changed.",
  };
  await fixture.service.record({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: repairNonce.helper_nonce, kind: "repair", input: repair });
  const duplicateNonce = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "repair", input: { actor: "codex", actor_type: "session-agent", binding_id: firstFailure.recorded.event_id } });
  await rejects(
    () => fixture.service.record({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: duplicateNonce.helper_nonce, kind: "repair", input: { ...repair, failure_digest: "  PARSER rejects   the same malformed record. " } }),
    hasFeatureCode("REPEATED_REPAIR"),
  );

  const capFixture = await makeFixture();
  await enterFastDelivery(capFixture);
  for (let index = 0; index < 2; index += 1) {
    const failure = await recordAttempt(capFixture, "failed");
    const nonce = await capFixture.service.issue({ projectId: capFixture.project_id, featureId: "FEAT-001", purpose: "repair", input: { actor: "codex", actor_type: "session-agent", binding_id: failure.recorded.event_id } });
    await capFixture.service.record({
      projectId: capFixture.project_id,
      featureId: "FEAT-001",
      nonce: nonce.helper_nonce,
      kind: "repair",
      input: { ...repair, source_event_id: failure.recorded.event_id, failure_digest: `Distinct failure ${index}.`, reported_status: "completed" },
    });
  }
  const thirdFailure = await recordAttempt(capFixture, "failed");
  await rejects(
    () => capFixture.service.issue({ projectId: capFixture.project_id, featureId: "FEAT-001", purpose: "repair", input: { actor: "codex", actor_type: "session-agent", binding_id: thirdFailure.recorded.event_id } }),
    hasFeatureCode("REPAIR_CAP"),
  );
});

test("a validation failure shared by multiple tasks can bind repair to the affected task", async () => {
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  const plan = planInput();
  plan.tasks.push({
    ...plan.tasks[0],
    id: "TASK-002",
    outcome: "Implement the enabling adapter for the same predeclared check.",
    acceptance_ids: [],
    enabling_reason: "The adapter enables AC-001 through TASK-001.",
    intended_paths: ["src/adapter.mjs"],
    intended_symbols: ["featureAdapter"],
  });
  await fixture.service.setTasks({ projectId: fixture.project_id, featureId: "FEAT-001", input: taskSetInput(plan) });
  await fixture.service.setPlan({ projectId: fixture.project_id, featureId: "FEAT-001", input: implementationPlanInput(plan) });
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "planned", input: transitionInput() });
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "in-delivery", input: transitionInput() });
  await recordAttempt(fixture, "completed", "TASK-001");
  await recordAttempt(fixture, "completed", "TASK-002");
  const validation = await recordValidation(fixture, "fail", ["TASK-001", "TASK-002"]);
  const nonce = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "repair", input: { actor: "codex", actor_type: "session-agent", binding_id: validation.event_id } });
  const recorded = await fixture.service.record({
    projectId: fixture.project_id,
    featureId: "FEAT-001",
    nonce: nonce.helper_nonce,
    kind: "repair",
    input: {
      actor: "codex",
      actor_type: "session-agent",
      source_event_id: validation.event_id,
      task_id: "TASK-002",
      failure_digest: "The shared check reports an adapter failure.",
      action: "Repair the adapter without changing TASK-001.",
      reported_status: "completed",
      repo_commit: "c".repeat(40),
      transcript_tail: "External repair session reported the TASK-002 adapter changed.",
    },
  });
  equal(recorded.event_id, "REP-001");
});

test("hash chains expose retroactive event edits", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  await recordAttempt(fixture, "completed");
  const executionPath = join(fixture.workspace_path, "43 FEAT-001 Execution.md");
  const execution = await readFile(executionPath, "utf8");
  await writeFile(executionPath, execution.replace("Bounded external coding-session report.", "Retroactively rewritten report."), "utf8");
  const checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(checked.blockers.some((blocker) => blocker.code === "BROKEN_CHAIN"));
  await rejects(
    () => fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "validation", input: { actor: "codex", actor_type: "session-agent", binding_id: "CHECK-001" } }),
    hasFeatureCode("RECORD_INTEGRITY"),
  );
});

test("project decisions are dense proposal records and material scopes require a human", async () => {
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  await rejects(
    () => fixture.service.recordDecision({
      projectId: fixture.project_id,
      input: {
        actor: "codex",
        actor_type: "session-agent",
        scope: "architecture",
        feature_id: "FEAT-001",
        task_id: null,
        status: "chosen",
        decision: "Change the public architecture.",
        rationale: "Agent preference.",
        alternatives: [],
        evidence: "None.",
        canonical_adr: null,
      },
    }),
    hasFeatureCode("HUMAN_GATE"),
  );
  const decision = await fixture.service.recordDecision({
    projectId: fixture.project_id,
    input: {
      actor: "codex",
      actor_type: "session-agent",
      scope: "local",
      feature_id: "FEAT-001",
      task_id: null,
      status: "chosen",
      decision: "Keep the implementation inside the existing module.",
      rationale: "It is the smallest reversible change surface.",
      alternatives: ["Create a new package."],
      evidence: "Current task boundary and code anchor.",
      canonical_adr: null,
    },
  });
  equal(decision.decision_id, "PDEC-001");
});

test("unsafe code anchors and unsupported parallel plan fields fail closed", async () => {
  const input = startInput({ codeAnchors: [{ path: "../secret.txt", symbol: null, graph_node: null }] });
  await rejects(async () => validateFeatureStartInput(input), hasFeatureCode("INVALID_INPUT"));
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  const unsupported = planInput();
  await fixture.service.setTasks({ projectId: fixture.project_id, featureId: "FEAT-001", input: taskSetInput(unsupported) });
  await rejects(
    () => fixture.service.setPlan({ projectId: fixture.project_id, featureId: "FEAT-001", input: { ...implementationPlanInput(unsupported), parallel: true } }),
    hasFeatureCode("INVALID_INPUT"),
  );
});

test("missing acceptance coverage and cyclic task dependencies cannot be recorded", async () => {
  const coverageFixture = await makeFixture();
  await coverageFixture.service.start({ projectId: coverageFixture.project_id, featureId: "FEAT-001", input: startInput() });
  const uncovered = planInput();
  uncovered.tasks[0].acceptance_ids = [];
  uncovered.tasks[0].enabling_reason = "Infrastructure-only enabling task.";
  await rejects(
    () => coverageFixture.service.setTasks({ projectId: coverageFixture.project_id, featureId: "FEAT-001", input: taskSetInput(uncovered) }),
    hasFeatureCode("INVALID_TASK_SET"),
  );

  const cycleFixture = await makeFixture();
  await cycleFixture.service.start({ projectId: cycleFixture.project_id, featureId: "FEAT-001", input: startInput() });
  const cyclic = planInput();
  cyclic.tasks = [
    { ...cyclic.tasks[0], id: "TASK-001", depends_on: ["TASK-002"] },
    { ...cyclic.tasks[0], id: "TASK-002", depends_on: ["TASK-001"], acceptance_ids: [], enabling_reason: "Supports TASK-001." },
  ];
  await rejects(
    () => cycleFixture.service.setTasks({ projectId: cycleFixture.project_id, featureId: "FEAT-001", input: taskSetInput(cyclic) }),
    hasFeatureCode("INVALID_TASK_SET"),
  );
});

test("nested and multiply linked workspace entries fail every feature read", async () => {
  const nestedFixture = await makeFixture();
  await nestedFixture.service.start({ projectId: nestedFixture.project_id, featureId: "FEAT-001", input: startInput() });
  await mkdir(join(nestedFixture.workspace_path, "nested"));
  const nestedCheck = await nestedFixture.service.check({ projectId: nestedFixture.project_id, featureId: "FEAT-001" });
  ok(nestedCheck.blockers.some((blocker) => blocker.code === "UNSAFE_PATH"));

  const linkedFixture = await makeFixture();
  await linkedFixture.service.start({ projectId: linkedFixture.project_id, featureId: "FEAT-001", input: startInput() });
  const outside = join(linkedFixture.root, "outside-note.md");
  await writeFile(outside, "outside\n", "utf8");
  await link(outside, join(linkedFixture.workspace_path, "multiply-linked.md"));
  const linkedCheck = await linkedFixture.service.check({ projectId: linkedFixture.project_id, featureId: "FEAT-001" });
  ok(linkedCheck.blockers.some((blocker) => blocker.code === "UNSAFE_PATH"));
});

test("check reports malformed status and record arrays without throwing", async () => {
  const arrayFixture = await makeFixture();
  await arrayFixture.service.start({ projectId: arrayFixture.project_id, featureId: "FEAT-001", input: startInput() });
  const executionPath = join(arrayFixture.workspace_path, "43 FEAT-001 Execution.md");
  const execution = await readFile(executionPath, "utf8");
  await writeFile(executionPath, execution.replace("```json brain-issued-nonces\n[]\n```", "```json brain-issued-nonces\nnull\n```"), "utf8");
  const malformedArray = await arrayFixture.service.check({ projectId: arrayFixture.project_id, featureId: "FEAT-001" });
  ok(malformedArray.blockers.some((blocker) => blocker.code === "INVALID_CHAIN"));
  equal(malformedArray.plan_ready_structural, false);

  const statusFixture = await makeFixture();
  await statusFixture.service.start({ projectId: statusFixture.project_id, featureId: "FEAT-001", input: startInput() });
  const contractPath = join(statusFixture.workspace_path, "40 FEAT-001 Contract.md");
  const contract = await readFile(contractPath, "utf8");
  await writeFile(contractPath, contract.replace("feature_status: proposed", "feature_status: fabricated"), "utf8");
  const malformedStatus = await statusFixture.service.check({ projectId: statusFixture.project_id, featureId: "FEAT-001" });
  ok(malformedStatus.blockers.some((blocker) => blocker.code === "INVALID_FEATURE_STATUS"));
  equal(malformedStatus.handoff_declared_structural, false);
});

test("full task cards are separate, backlink exact sources, and never collapse into plan summaries", async () => {
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  const plan = planInput();
  await fixture.service.setTasks({ projectId: fixture.project_id, featureId: "FEAT-001", input: taskSetInput(plan) });
  const taskPath = join(fixture.workspace_path, "42 FEAT-001 TASK-001.md");
  const taskNote = await readFile(taskPath, "utf8");
  ok(taskNote.includes("Implement the smallest observable feature change."));
  ok(taskNote.includes("[[30 Specification Draft]]"));
  ok(taskNote.includes("[[15 Engineering Constitution]]"));
  ok(taskNote.includes("[[40 FEAT-001 Contract]]"));
  ok(taskNote.includes("[[46 FEAT-001 Implementation Plan]]"));
  equal(taskNote.includes("Inspect the narrow change surface."), false);
  await fixture.service.setPlan({ projectId: fixture.project_id, featureId: "FEAT-001", input: implementationPlanInput(plan) });
  const planNote = await readFile(join(fixture.workspace_path, "46 FEAT-001 Implementation Plan.md"), "utf8");
  equal(planNote.includes("Implement the smallest observable feature change."), false);
  ok(planNote.includes("Inspect the narrow change surface."));
  const slice = await fixture.service.slice({ projectId: fixture.project_id, featureId: "FEAT-001", kind: "task", id: "TASK-001" });
  equal(slice.content.exact_task.outcome, plan.tasks[0].outcome);
  deepEqual(slice.content.exact_specification_clauses.map((item) => item.id), ["AC-001"]);
  deepEqual(slice.content.exact_constitution_clauses.map((item) => item.id), plan.tasks[0].constitution_rule_ids);
  deepEqual(slice.content.exact_plan_slice.steps, plan.tasks[0].steps);
  equal(Object.hasOwn(slice.content, "summary"), false);
});

test("implementation planning cannot precede tasks and task manifest edits or deletion fail distinctly", async () => {
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  const plan = planInput();
  await rejects(
    () => fixture.service.setPlan({ projectId: fixture.project_id, featureId: "FEAT-001", input: implementationPlanInput(plan) }),
    hasFeatureCode("TASKS_REQUIRED"),
  );
  await fixture.service.setTasks({ projectId: fixture.project_id, featureId: "FEAT-001", input: taskSetInput(plan) });
  const taskPath = join(fixture.workspace_path, "42 FEAT-001 TASK-001.md");
  const original = await readFile(taskPath, "utf8");
  await writeFile(taskPath, original.replace("Implement the smallest observable feature change.", "Tampered task meaning."), "utf8");
  let checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(checked.blockers.some((blocker) => blocker.code === "TASK_HASH_MISMATCH"));
  await writeFile(taskPath, original, "utf8");
  await rm(taskPath);
  checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(checked.blockers.some((blocker) => blocker.code === "TASK_MANIFEST_MISMATCH"));
});

test("frozen constitution drift and actual out-of-task paths block execution", async () => {
  const driftFixture = await makeFixture();
  await driftFixture.service.start({ projectId: driftFixture.project_id, featureId: "FEAT-001", input: startInput() });
  const constitutionPath = join(driftFixture.workspace_path, "15 Engineering Constitution.md");
  const constitution = await readFile(constitutionPath, "utf8");
  await writeFile(constitutionPath, constitution.replace("Keep responsibilities in declared modules.", "Silently changed architecture rule."), "utf8");
  const drift = await driftFixture.service.check({ projectId: driftFixture.project_id, featureId: "FEAT-001" });
  ok(drift.blockers.some((blocker) => blocker.code === "CONSTITUTION_DRIFT"));
  await rejects(
    () => driftFixture.service.setTasks({ projectId: driftFixture.project_id, featureId: "FEAT-001", input: taskSetInput(planInput()) }),
    hasFeatureCode("CONSTITUTION_DRIFT"),
  );

  const pathFixture = await makeFixture();
  await enterFastDelivery(pathFixture);
  const issued = await pathFixture.service.issue({ projectId: pathFixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } });
  await rejects(
    () => pathFixture.service.record({
      projectId: pathFixture.project_id,
      featureId: "FEAT-001",
      nonce: issued.helper_nonce,
      kind: "attempt",
      input: { actor: "codex", actor_type: "session-agent", task_id: "TASK-001", reported_status: "completed", repo_commit: "a".repeat(40), transcript_tail: "Reported unrelated README change.", changed_paths: ["README.md"], summary: "Out-of-task report.", token_usage: null, wall_time_ms: null },
    }),
    hasFeatureCode("OUT_OF_SCOPE_CHANGE"),
  );
});

test("completion review is a mandatory post-test gate and exact packets fail loud on overflow", async () => {
  const fixture = await makeFixture();
  await enterFastDelivery(fixture);
  await recordAttempt(fixture, "completed");
  await recordAllPassingValidations(fixture);
  await rejects(
    () => fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "handoff-declared", input: transitionInput({ human: true, confirmation: "declare-maintenance-handoff", maintenance: maintenanceInput() }) }),
    hasFeatureCode("INVALID_TRANSITION"),
  );
  await fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "in-review", input: transitionInput() });
  await rejects(
    () => fixture.service.transition({ projectId: fixture.project_id, featureId: "FEAT-001", to: "handoff-declared", input: transitionInput({ human: true, confirmation: "declare-maintenance-handoff", maintenance: maintenanceInput() }) }),
    hasFeatureCode("COMPLETION_REVIEW_GATE"),
  );
  const issued = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "completion-review", input: { actor: "codex", actor_type: "session-agent", binding_id: null } });
  await rejects(
    () => fixture.service.packet({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce, maxBytes: FEATURE_WORK_LIMITS.minPacketBytes }),
    hasFeatureCode("OUTPUT_LIMIT"),
  );
  const packet = await fixture.service.packet({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce });
  equal(packet.exact_tasks.length, 1);
  equal(packet.implementation_plan.task_execution.length, 1);
  equal(packet.evidence.length > 0, true);
  equal(Object.hasOwn(packet, "summary"), false);
});

test("live nonce expiry blocks late consumption while historical verification uses recorded time", async () => {
  let now = Date.parse("2026-07-19T12:00:00.000Z");
  const fixture = await makeFixture({ clock: () => new Date(now) });
  await enterFastDelivery(fixture);
  const issued = await fixture.service.issue({ projectId: fixture.project_id, featureId: "FEAT-001", purpose: "attempt", input: { actor: "codex", actor_type: "session-agent", binding_id: "TASK-001" } });
  now += FEATURE_WORK_LIMITS.nonceTtlMs + 1;
  await rejects(
    () => fixture.service.record({ projectId: fixture.project_id, featureId: "FEAT-001", nonce: issued.helper_nonce, kind: "attempt", input: { actor: "codex", actor_type: "session-agent", task_id: "TASK-001", reported_status: "completed", repo_commit: "a".repeat(40), transcript_tail: "Late result.", changed_paths: ["src/feature.mjs"], summary: "Late result.", token_usage: null, wall_time_ms: null } }),
    hasFeatureCode("EXPIRED_NONCE"),
  );
  const checked = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  equal(checked.blockers.some((blocker) => blocker.code === "EVENT_OUTSIDE_NONCE_LIFETIME"), false);
  ok(checked.warnings.some((warning) => warning.code === "ACTIVE_NONCE"));
});

test("safe legacy migration retains lineage, is idempotent, continues planning, and detects retained-byte tampering", async () => {
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  const legacyPath = await downgradeEmptyFeatureToLegacy(fixture);
  const legacyBefore = await readFile(legacyPath);
  const legacyCheck = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(legacyCheck.blockers.some((blocker) => blocker.code === "LEGACY_LAYOUT"));
  const input = { actor: "project-owner", actor_type: "human", confirmation: "migrate-feature-record-layout", task_constitution_rules: [] };
  const migrated = await fixture.service.migrateLegacy({ projectId: fixture.project_id, featureId: "FEAT-001", input });
  equal(migrated.migrated, true);
  deepEqual(await readFile(legacyPath), legacyBefore);
  const repeated = await fixture.service.migrateLegacy({ projectId: fixture.project_id, featureId: "FEAT-001", input });
  equal(repeated.already_current, true);
  const plan = planInput();
  await fixture.service.setTasks({ projectId: fixture.project_id, featureId: "FEAT-001", input: taskSetInput(plan) });
  await fixture.service.setPlan({ projectId: fixture.project_id, featureId: "FEAT-001", input: implementationPlanInput(plan) });
  const continued = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  equal(continued.plan_ready_structural, true);
  await writeFile(legacyPath, `${await readFile(legacyPath, "utf8")}\nretroactive edit\n`, "utf8");
  const tampered = await fixture.service.check({ projectId: fixture.project_id, featureId: "FEAT-001" });
  ok(tampered.blockers.some((blocker) => blocker.code === "LEGACY_MIGRATION_TAMPER"));
});

test("legacy migration refuses a foreign target file without modifying the contract", async () => {
  const fixture = await makeFixture();
  await fixture.service.start({ projectId: fixture.project_id, featureId: "FEAT-001", input: startInput() });
  await downgradeEmptyFeatureToLegacy(fixture);
  const contractPath = join(fixture.workspace_path, "40 FEAT-001 Contract.md");
  const contractBefore = await readFile(contractPath);
  const collisionPath = join(fixture.workspace_path, "43 FEAT-001 Execution.md");
  await writeFile(collisionPath, "foreign partial migration\n", "utf8");
  const input = { actor: "project-owner", actor_type: "human", confirmation: "migrate-feature-record-layout", task_constitution_rules: [] };

  await rejects(
    () => fixture.service.migrateLegacy({ projectId: fixture.project_id, featureId: "FEAT-001", input }),
    hasFeatureCode("MIGRATION_COLLISION"),
  );
  deepEqual(await readFile(contractPath), contractBefore);
  equal(await readFile(collisionPath, "utf8"), "foreign partial migration\n");
});

class Capture extends Writable {
  constructor() {
    super();
    this.chunks = [];
  }
  _write(chunk, _encoding, callback) {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }
  text() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

test("CLI reads mutations only from explicit stdin and returns stable bounded JSON errors", async () => {
  const stdout = new Capture();
  const stderr = new Capture();
  const code = await runFeatureWorkCli({
    arguments_: ["start", "--project", "fixture-product-abcddcba", "--feature", "FEAT-001", "--input", "inline-json"],
    stdin: Readable.from([]),
    stdout,
    stderr,
  });
  equal(code, 2);
  equal(stdout.text(), "");
  const failure = JSON.parse(stderr.text());
  equal(failure.error.code, "INVALID_ARGUMENT");
  equal(failure.acceptance_effect, null);
  equal(failure.canonical_memory_write, false);
  equal(stderr.text().includes(repositoryRoot), false);
});

test("CLI executes the clone-local feature start through explicit JSON stdin", async () => {
  const fixture = await makeFixture();
  const stdout = new Capture();
  const stderr = new Capture();
  const code = await runFeatureWorkCli({
    arguments_: ["start", "--project", fixture.project_id, "--feature", "FEAT-001", "--input", "-", "--vault", fixture.vault],
    cwd: fixture.root,
    environment: {},
    stdin: Readable.from([JSON.stringify(startInput())]),
    stdout,
    stderr,
  });
  equal(code, 0);
  equal(stderr.text(), "");
  const created = JSON.parse(stdout.text());
  equal(created.kind, "feature-workspace-created");
  equal(created.feature_id, "FEAT-001");
  equal(created.acceptance_effect, null);
  equal(created.canonical_memory_write, false);
});

test("CLI feature records use durable vault configuration when the process environment missed the vault", async () => {
  const fixture = await makeFixture();
  const configPath = join(fixture.root, "brain-config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, vault_root: fixture.vault })}\n`, "utf8");
  const stdout = new Capture();
  const stderr = new Capture();
  const code = await runFeatureWorkCli({
    arguments_: ["start", "--project", fixture.project_id, "--feature", "FEAT-001", "--input", "-"],
    cwd: fixture.root,
    environment: { AI_BRAIN_CONFIG: configPath },
    stdin: Readable.from([JSON.stringify(startInput())]),
    stdout,
    stderr,
  });
  equal(code, 0, stderr.text());
  equal(JSON.parse(stdout.text()).feature_id, "FEAT-001");
});

test("feature helper has no executor, provider, network-client, or parallel-worker import", async () => {
  const sources = await Promise.all([
    "feature-work.mjs",
    "feature/service.mjs",
    "feature/task-records.mjs",
  ].map((path) => readFile(join(repositoryRoot, "src", "delivery", ...path.split("/")), "utf8")));
  const cli = await readFile(join(repositoryRoot, "src", "delivery", "cli.mjs"), "utf8");
  const combined = `${sources.join("\n")}\n${cli}`;
  equal(/node:child_process|node:worker_threads|node:cluster|from\s+["'](?:https?|undici|axios|openai|@anthropic-ai)/u.test(combined), false);
  equal(/\bfetch\s*\(/u.test(combined), false);
});
