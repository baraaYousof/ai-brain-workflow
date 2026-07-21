import {
  deepEqual,
  equal,
  match,
  ok,
  rejects,
  throws,
} from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  link,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { parseProjectDraftArguments } from "../../src/planning/cli.mjs";
import {
  PROJECT_DRAFT_LIMITS,
  ProjectDraftError,
  createProjectDraftService,
  normalizePlanningText,
  validateProjectSlug,
} from "../../src/planning/project-draft.mjs";
import { createVaultAccess } from "../../src/brain/vault-access.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const canonicalVault = join(repositoryRoot, "vault");
const executable = join(repositoryRoot, "scripts", "project-draft.mjs");
const templateNames = [
  "Project Intake.md",
  "Architecture Draft.md",
  "Engineering Constitution.md",
  "Critical Review.md",
  "Specification Draft.md",
];

async function writeNote(root, path, content) {
  const target = join(root, ...path.split("/"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  return target;
}

function deterministicIds() {
  let counter = 0;
  return () => {
    counter += 1;
    return counter.toString(16).padStart(8, "0");
  };
}

async function makeFixture() {
  const vault = await mkdtemp(join(tmpdir(), "ai-brain-planning-vault-"));
  const repository = await mkdtemp(join(tmpdir(), "ai-brain-planning-repository-"));
  await writeNote(vault, "Home.md", "---\nid: home\nscope: global\n---\n# Brain\n");
  await writeNote(
    vault,
    "00 System/Memory Contract.md",
    "---\nid: memory-contract\nscope: global\n---\n# Memory Contract\n\nOnly the Curator promotes proposals.\n",
  );
  await mkdir(join(vault, "30 Proposals", "Projects"), { recursive: true });
  for (const name of templateNames) {
    await writeNote(vault, `20 Templates/${name}`, await readFile(join(canonicalVault, "20 Templates", name), "utf8"));
  }
  const service = await createProjectDraftService({
    vaultRoot: vault,
    idFactory: deterministicIds(),
    clock: () => new Date("2026-07-19T10:00:00.000Z"),
  });
  return { repository, service, vault };
}

async function startDraft(fixture, idea = "Build a fast local developer assistant.") {
  return fixture.service.start({
    title: "Local Developer Assistant",
    slug: "local-assistant",
    idea,
    repository: fixture.repository,
  });
}

async function replaceTokens(path, replacements) {
  let content = await readFile(path, "utf8");
  for (const [token, replacement] of Object.entries(replacements)) {
    ok(content.includes(token), `${path} should contain ${token}`);
    content = content.replaceAll(token, replacement);
  }
  await writeFile(path, content, "utf8");
}

function noteBody(content) {
  const normalized = normalizePlanningText(content);
  const end = normalized.indexOf("\n---\n", 4);
  return normalized.slice(end + 5);
}

async function completeDraft(workspace, { features, scenarios, clarificationRounds = [] } = {}) {
  const intakePath = join(workspace, "00 Intake.md");
  const architecturePath = join(workspace, "10 Architecture Draft.md");
  const constitutionPath = join(workspace, "15 Engineering Constitution.md");
  const specificationPath = join(workspace, "30 Specification Draft.md");
  const featureList = features ?? [
    { id: "FEAT-001", name: "Retrieve context", outcome: "The developer receives bounded relevant context." },
  ];
  const scenarioList = scenarios ?? [
    {
      id: "AC-001",
      feature_ids: ["FEAT-001"],
      given: "A registered local repository",
      when: "The developer requests project context",
      then: "The assistant returns a bounded local packet",
    },
  ];

  await replaceTokens(intakePath, {
    "{{FIELD:USERS_AND_PROBLEM}}": "Software developers lose time rebuilding project context.",
    "{{FIELD:DESIRED_OUTCOMES}}": "Relevant context is recovered quickly with explicit provenance.",
    "{{FIELD:SCOPE_BOUNDARIES}}": "Local planning support only; no autonomous implementation.",
    "{{FIELD:CONSTRAINTS}}": "Dependency-free, bounded, and proposal-only.",
    "{{FIELD:SUCCESS_EVIDENCE}}": "Deterministic checks and held-out workflow tests.",
    "{{FIELD:CLARIFICATION_RECORD_JSON}}": JSON.stringify(clarificationRounds, null, 2),
    "{{FIELD:ASSUMPTIONS}}": "The repository and vault remain locally available.",
    "{{FIELD:OPEN_PRODUCT_QUESTIONS}}": "None.",
    "{{FIELD:HUMAN_DECISIONS}}": "The human selected local-first operation.",
  });
  const intake = await readFile(intakePath, "utf8");
  await writeFile(
    intakePath,
    intake.replace("question_rounds: 0", `question_rounds: ${clarificationRounds.length}`),
    "utf8",
  );

  await replaceTokens(architecturePath, {
    "{{FIELD:CONTEXT_AND_GOALS}}": "Recover project context without creating canonical claims.",
    "{{FIELD:QUALITY_ATTRIBUTES}}": "Deterministic, safe, portable, and token-bounded.",
    "{{FIELD:SYSTEM_BOUNDARY}}": "A local CLI reads pinned drafts and writes only proposal review records.",
    "{{FIELD:COMPONENTS}}": "A proposal service, strict CLI, templates, and structural validator.",
    "{{FIELD:DATA_FLOW}}": "Idea to intake to architecture to review packet to specification.",
    "{{FIELD:CONTROL_FLOW}}": "The human controls clarification and the final readiness decision.",
    "{{FIELD:INTERFACES}}": "JSON stdout, JSON stderr, and Obsidian Markdown notes.",
    "{{FIELD:SECURITY_PRIVACY}}": "No network imports; external review requires explicit consent.",
    "{{FIELD:FAILURE_RECOVERY}}": "Create-only writes fail closed; Git or Obsidian history restores edits.",
    "{{FIELD:ALTERNATIVES}}": "A database was rejected because the vault is the inspectable interface.",
    "{{FIELD:ARCHITECTURE_DECISIONS_JSON}}": JSON.stringify([
      {
        id: "DEC-001",
        owner: "human",
        disposition: "chosen",
        decision: "Use a local proposal-only CLI.",
        rationale: "It preserves the memory authority boundary.",
      },
    ], null, 2),
    "{{FIELD:VERIFICATION_STRATEGY}}": "Unit, adversarial, CLI, and vault validation tests.",
    "{{FIELD:ROLLBACK_EVOLUTION}}": "Delete the isolated proposal or revert its Git commit.",
    "{{FIELD:ARCHITECTURE_RISKS}}": "Semantic quality still requires human and critic judgment.",
  });

  await replaceTokens(constitutionPath, {
    "{{FIELD:TECHNOLOGY_STACK}}": "Node.js 22 with dependency-free ECMAScript modules and Obsidian Markdown records.",
    "{{FIELD:REPOSITORY_LAYOUT_JSON}}": JSON.stringify({
      version: 1,
      technology_stack: [{ name: "Node.js", role: "CLI runtime", version_policy: ">=22" }],
      reviewer_files: ["README.md", "AGENTS.md", "PROJECT_CONSTITUTION.md", "docs/architecture.md"],
      source_roots: ["src"],
      test_roots: ["test"],
      frontend: { applicable: false, root: null, not_applicable_reason: "The product is a local CLI with no user-interface runtime." },
      backend: { applicable: false, root: null, not_applicable_reason: "The product has no server; local CLI modules are declared in source_roots." },
      architecture_map: "docs/architecture.md",
      entrypoints: [{ name: "CLI", path: "src/index.mjs", purpose: "Run the local workflow." }],
      commands: [
        { kind: "structure", applicable: true, command: "npm run check:structure", not_applicable_reason: null },
        { kind: "test", applicable: true, command: "npm test", not_applicable_reason: null },
        { kind: "lint", applicable: false, command: null, not_applicable_reason: "The dependency-free fixture has no linter." },
      ],
    }, null, 2),
    "{{FIELD:MODULE_BOUNDARIES}}": "Planning, delivery, navigation, and tests remain separate modules.",
    "{{FIELD:NAMING_RULES}}": "Use descriptive kebab-case files and stable exported names.",
    "{{FIELD:TESTING_QUALITY_GATES}}": "Structure and regression commands must pass before review.",
    "{{FIELD:ERRORS_OBSERVABILITY}}": "Return typed bounded errors without leaking local content.",
    "{{FIELD:SECURITY_CONFIGURATION}}": "No network clients or embedded credentials; configuration is explicit.",
    "{{FIELD:REVIEWER_ENTRYPOINTS}}": "README, AGENTS, project constitution, and architecture map are required.",
    "{{FIELD:MAINTENANCE_EVOLUTION}}": "Preserve module boundaries, tests, rollback, and maintainer entrypoints.",
    "{{FIELD:CONSTITUTION_RULES_JSON}}": JSON.stringify([
      { id: "CONST-001", category: "architecture", requirement: "Keep responsibilities in declared modules.", applies_to: ["src"], enforcement: "both" },
      { id: "CONST-002", category: "documentation", requirement: "Keep reviewer entrypoints current.", applies_to: ["README.md", "AGENTS.md", "PROJECT_CONSTITUTION.md", "docs/architecture.md"], enforcement: "review" },
      { id: "CONST-003", category: "errors-observability", requirement: "Return typed bounded failures.", applies_to: ["src"], enforcement: "both" },
      { id: "CONST-004", category: "maintenance", requirement: "Record rollback and extension points.", applies_to: ["src", "test"], enforcement: "review" },
      { id: "CONST-005", category: "naming", requirement: "Use descriptive portable names.", applies_to: ["src", "test"], enforcement: "review" },
      { id: "CONST-006", category: "security-configuration", requirement: "Keep secrets and hidden network behavior out of source.", applies_to: ["src"], enforcement: "both" },
      { id: "CONST-007", category: "testing", requirement: "Run declared structure and regression checks.", applies_to: ["test"], enforcement: "automated" },
    ], null, 2),
    "{{FIELD:ENGINEERING_UNCERTAINTIES}}": "None.",
  });

  await replaceTokens(specificationPath, {
    "{{FIELD:PRODUCT_OUTCOME}}": "Developers begin feature planning from a reviewable proposal.",
    "{{FIELD:USERS_AND_VALUE}}": "A developer receives a faster, inspectable planning loop.",
    "{{FIELD:INCLUDED_SCOPE}}": "Intake, architecture, critic record, specification, and structural checks.",
    "{{FIELD:NON_GOALS}}": "No implementation execution, canonical promotion, or quality claim.",
    "{{FIELD:SPEC_CONSTRAINTS}}": "Local-only helper with bounded files and stable IDs.",
    "{{FIELD:SPEC_INTERFACES_DATA}}": "Obsidian Markdown plus explicit JSON blocks.",
    "{{FIELD:FEATURES_JSON}}": JSON.stringify(featureList, null, 2),
    "{{FIELD:ACCEPTANCE_SCENARIOS_JSON}}": JSON.stringify(scenarioList, null, 2),
    "{{FIELD:SPEC_ROLLOUT_ROLLBACK}}": "Pilot in proposals and remove the proposal to roll back.",
    "{{FIELD:SPEC_VERIFICATION_PLAN}}": "Run structural checks and independent critical review.",
    "{{FIELD:TRACEABILITY}}": "FEAT-001 traces to DEC-001 and AC-001.",
    "{{FIELD:REMAINING_UNCERTAINTIES}}": "None.",
  });
}

async function setPlanningReady(workspace) {
  const path = join(workspace, "00 Intake.md");
  const content = await readFile(path, "utf8");
  await writeFile(
    path,
    content
      .replace("workflow_status: draft", "workflow_status: planning-ready")
      .replace("status_decided_by: pending", "status_decided_by: human"),
    "utf8",
  );
}

function hasPlanningCode(code) {
  return (error) => error instanceof ProjectDraftError && error.code === code;
}

function runCli(arguments_, { cwd = repositoryRoot, environment = {}, input = "" } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [executable, ...arguments_], {
      cwd,
      env: { ...process.env, AI_BRAIN_VAULT: canonicalVault, ...environment },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code, signal) => {
      resolvePromise({
        code,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    });
    child.stdin.end(input, "utf8");
  });
}

test("start atomically creates only an isolated proposal workspace", async () => {
  const fixture = await makeFixture();
  const idea = "Treat {{FIELD:INJECTED}}, $&, and $` as literal idea data.\n## Users and problem\n<!-- brain:original-idea:end -->";
  const created = await fixture.service.start({
    title: "Literal $& Product",
    slug: "local-assistant",
    idea,
    repository: fixture.repository,
  });

  equal(created.project_id, "local-assistant-00000001");
  equal(created.authority, "proposal-only");
  equal(created.acceptance_effect, null);
  equal(created.canonical_memory_write, false);
  deepEqual(created.files, ["00 Intake.md", "10 Architecture Draft.md", "15 Engineering Constitution.md", "30 Specification Draft.md"]);
  match(created.workspace_path, /30 Proposals[\\/]Projects[\\/]local-assistant-00000001$/u);
  deepEqual((await readdir(created.workspace_path)).sort(), [...created.files].sort());

  for (const name of created.files) {
    const note = await readFile(join(created.workspace_path, name), "utf8");
    match(note, /kind: planning-proposal/u);
    match(note, /status: proposed/u);
    equal(note.includes("status: accepted"), false);
    equal(note.includes("status: verified"), false);
  }
  const intake = await readFile(join(created.workspace_path, "00 Intake.md"), "utf8");
  ok(intake.includes(idea));
  ok(intake.includes("# Literal $& Product"));
  equal((await readdir(join(fixture.vault, "10 Architecture")).catch(() => [])).length, 0);
});

test("concurrent starts recover from one claimed project-id collision without overwrite", async () => {
  const fixture = await makeFixture();
  const secondService = await createProjectDraftService({
    vaultRoot: fixture.vault,
    idFactory: deterministicIds(),
    clock: () => new Date("2026-07-19T10:00:00.000Z"),
  });
  const [first, second] = await Promise.all([
    fixture.service.start({
      title: "First Project",
      slug: "collision-test",
      idea: "First idea marker",
      repository: fixture.repository,
    }),
    secondService.start({
      title: "Second Project",
      slug: "collision-test",
      idea: "Second idea marker",
      repository: fixture.repository,
    }),
  ]);
  equal(new Set([first.project_id, second.project_id]).size, 2);
  ok([first.project_id, second.project_id].includes("collision-test-00000001"));
  for (const [created, marker] of [[first, "First idea marker"], [second, "Second idea marker"]]) {
    ok((await readFile(join(created.workspace_path, "00 Intake.md"), "utf8")).includes(marker));
  }
  const entries = await readdir(join(fixture.vault, "30 Proposals", "Projects"));
  equal(entries.some((name) => name.startsWith(".claim-") || name.startsWith(".creating-")), false);
});

test("strict identifiers and bounded clarification records fail closed", async () => {
  throws(() => validateProjectSlug("Upper Case"), hasPlanningCode("INVALID_ARGUMENT"));
  throws(() => validateProjectSlug("con"), hasPlanningCode("INVALID_ARGUMENT"));
  throws(() => validateProjectSlug("a".repeat(PROJECT_DRAFT_LIMITS.maxSlugChars + 1)), hasPlanningCode("INVALID_ARGUMENT"));

  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  await rejects(
    () => fixture.service.check({ projectId: `${"a".repeat(PROJECT_DRAFT_LIMITS.maxSlugChars + 1)}-00000001` }),
    hasPlanningCode("INVALID_PROJECT_ID"),
  );
  const tooManyQuestions = [{
    round: 1,
    questions: Array.from({ length: 4 }, (_, index) => ({
      question: `Question ${index + 1}`,
      answer: "Answer",
      decision_impact: "Impact",
    })),
  }];
  await completeDraft(created.workspace_path, { clarificationRounds: tooManyQuestions });
  const checked = await fixture.service.check({ projectId: created.project_id });
  ok(checked.blockers.some((blocker) => blocker.code === "INVALID_CLARIFICATION_ROUND"));
  equal(checked.planning_ready_structural, false);
});

test("a draft cannot report readiness while placeholders, review, or human approval are missing", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  const initial = await fixture.service.check({ projectId: created.project_id });
  ok(initial.blocker_count > 10);
  ok(initial.blockers.some((blocker) => blocker.code === "UNRESOLVED_FIELD"));
  ok(initial.blockers.some((blocker) => blocker.code === "MISSING_REVIEW"));
  equal(initial.semantic_quality_verified, false);
  equal(initial.planning_ready_structural, false);

  await completeDraft(created.workspace_path);
  const packet = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await fixture.service.recordReview({
    projectId: created.project_id,
    packetSha256: packet.packet_sha256,
    critic: "independent-critic",
    output: JSON.stringify({ verdict: "go", summary: "No structural issue found.", findings: [] }),
  });
  const withoutApproval = await fixture.service.check({ projectId: created.project_id });
  equal(withoutApproval.blocker_count, 0);
  equal(withoutApproval.content_ready, true);
  equal(withoutApproval.planning_ready_structural, false);
  match(withoutApproval.next_action, /explicit human/u);

  await setPlanningReady(created.workspace_path);
  const ready = await fixture.service.check({ projectId: created.project_id });
  equal(ready.blocker_count, 0);
  equal(ready.planning_ready_structural, true);
  equal(ready.semantic_quality_verified, false);
  equal(ready.authority, "structural-only");
});

test("engineering constitution rejects unexplained component boundaries and missing rule categories", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  await completeDraft(created.workspace_path);
  const path = join(created.workspace_path, "15 Engineering Constitution.md");
  const constitution = await readFile(path, "utf8");
  const weakened = constitution
    .replace('"not_applicable_reason": "The product is a local CLI with no user-interface runtime."', '"not_applicable_reason": ""')
    .replace('"category": "testing"', '"category": "architecture"');
  await writeFile(path, weakened, "utf8");

  const checked = await fixture.service.check({ projectId: created.project_id });
  ok(checked.blockers.some((blocker) => blocker.code === "UNEXPLAINED_COMPONENT_NA" && blocker.field === "frontend"));
  ok(checked.blockers.some((blocker) => blocker.code === "MISSING_CONSTITUTION_CATEGORY" && blocker.field === "testing"));
  equal(checked.planning_ready_structural, false);
});

test("review packets are normalized, self-hashed, complete, bounded, and local-only", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  const first = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  equal(first.complete, true);
  equal(first.note_count, 3);
  equal(first.external_transmission_requires_user_consent, true);
  equal(first.canonical_memory_write, false);
  match(first.packet_sha256, /^[a-f0-9]{64}$/u);
  ok(first.notes.every((note) => !note.content.startsWith("---")));
  const { packet_sha256: packetSha256, ...withoutHash } = first;
  equal(createHash("sha256").update(JSON.stringify(withoutHash)).digest("hex"), packetSha256);

  for (const name of ["00 Intake.md", "10 Architecture Draft.md", "15 Engineering Constitution.md"]) {
    const path = join(created.workspace_path, name);
    const content = await readFile(path, "utf8");
    await writeFile(path, `\uFEFF${content.replaceAll("\n", "\r\n")}`, "utf8");
  }
  const normalized = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  deepEqual(normalized, first);

  const architecture = join(created.workspace_path, "10 Architecture Draft.md");
  await writeFile(architecture, `${await readFile(architecture, "utf8")}\n${"x".repeat(8_000)}`, "utf8");
  await rejects(
    () => fixture.service.packet({ projectId: created.project_id, maxBytes: PROJECT_DRAFT_LIMITS.minPacketBytes }),
    hasPlanningCode("OUTPUT_LIMIT"),
  );
});

test("phase packets carry exact bounded records into fresh sessions without summaries", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  await completeDraft(created.workspace_path);

  const expectedPaths = new Map([
    ["intake", ["00 Intake.md"]],
    ["architecture", ["00 Intake.md", "10 Architecture Draft.md"]],
    ["constitution", ["00 Intake.md", "10 Architecture Draft.md", "15 Engineering Constitution.md"]],
  ]);
  for (const [phase, paths] of expectedPaths) {
    const packet = await fixture.service.phasePacket({
      projectId: created.project_id,
      phase,
      maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
    });
    equal(packet.kind, "planning-phase-packet");
    equal(packet.phase, phase);
    equal(packet.complete, true);
    equal(packet.session_contract.fresh_session_required, true);
    equal(packet.session_contract.prior_conversation_required, false);
    equal(packet.session_contract.summaries_allowed, false);
    equal(packet.session_contract.truncation_allowed, false);
    deepEqual(packet.notes.map((note) => note.path), paths);
    for (const note of packet.notes) {
      equal(note.content, noteBody(await readFile(join(created.workspace_path, note.path), "utf8")));
      equal(note.bytes, Buffer.byteLength(note.content));
    }
    const { packet_sha256: packetSha256, ...withoutHash } = packet;
    equal(createHash("sha256").update(JSON.stringify(withoutHash)).digest("hex"), packetSha256);
  }

  const reviewPacket = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  deepEqual(await fixture.service.phasePacket({
    projectId: created.project_id,
    phase: "review",
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  }), reviewPacket);
  await fixture.service.recordReview({
    projectId: created.project_id,
    packetSha256: reviewPacket.packet_sha256,
    critic: "bounded-critic",
    output: JSON.stringify({ verdict: "go", summary: "The exact records are coherent.", findings: [] }),
  });
  const specification = await fixture.service.phasePacket({
    projectId: created.project_id,
    phase: "specification",
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  deepEqual(specification.notes.map((note) => note.path), [
    "00 Intake.md",
    "10 Architecture Draft.md",
    "15 Engineering Constitution.md",
    "20 Critical Review 01.md",
    "30 Specification Draft.md",
  ]);
  equal(specification.notes.some((note) => Object.hasOwn(note, "summary")), false);

  await rejects(
    () => fixture.service.phasePacket({
      projectId: created.project_id,
      phase: "specification",
      maxBytes: PROJECT_DRAFT_LIMITS.minPacketBytes,
    }),
    hasPlanningCode("OUTPUT_LIMIT"),
  );
  await rejects(
    () => fixture.service.phasePacket({ projectId: created.project_id, phase: "invented" }),
    hasPlanningCode("INVALID_ARGUMENT"),
  );
});

test("context profiles quantify avoidable packet replay without inventing token claims", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  await completeDraft(created.workspace_path);
  const reviewPacket = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await fixture.service.recordReview({
    projectId: created.project_id,
    packetSha256: reviewPacket.packet_sha256,
    critic: "bounded-critic",
    output: JSON.stringify({ verdict: "go", summary: "Ready for specification.", findings: [] }),
  });

  const profile = await fixture.service.contextProfile({ projectId: created.project_id });
  equal(profile.kind, "planning-context-profile");
  equal(profile.token_usage_measured, false);
  equal(profile.semantic_quality_verified, false);
  deepEqual(profile.phases.map((phase) => phase.phase), [
    "intake",
    "architecture",
    "constitution",
    "review",
    "specification",
  ]);
  ok(profile.phases.every((phase) => phase.within_limit));
  ok(profile.packet_only_model.same_session_replay_bytes_lower_bound > profile.packet_only_model.isolated_phase_bytes);
  ok(profile.packet_only_model.avoidable_replay_bytes_lower_bound > 0);
  ok(profile.packet_only_model.avoidable_replay_percent_lower_bound > 0);
  match(profile.packet_only_model.limitation, /model tokens/u);
});

test("draft checks expose a stable fingerprint and the earliest lossless resume phase", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  let checked = await fixture.service.check({ projectId: created.project_id });
  equal(checked.next_phase, "intake");
  match(checked.source_fingerprint, /^[a-f0-9]{64}$/u);
  const firstFingerprint = checked.source_fingerprint;
  equal((await fixture.service.check({ projectId: created.project_id })).source_fingerprint, firstFingerprint);
  const intakePath = join(created.workspace_path, "00 Intake.md");
  await writeFile(intakePath, `${await readFile(intakePath, "utf8")}\n`, "utf8");
  ok((await fixture.service.check({ projectId: created.project_id })).source_fingerprint !== firstFingerprint);

  await completeDraft(created.workspace_path);
  checked = await fixture.service.check({ projectId: created.project_id });
  equal(checked.next_phase, "review");
  const packet = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await fixture.service.recordReview({
    projectId: created.project_id,
    packetSha256: packet.packet_sha256,
    critic: "bounded-critic",
    output: JSON.stringify({ verdict: "go", summary: "No findings.", findings: [] }),
  });
  checked = await fixture.service.check({ projectId: created.project_id });
  equal(checked.next_phase, "readiness");
  await setPlanningReady(created.workspace_path);
  checked = await fixture.service.check({ projectId: created.project_id });
  equal(checked.next_phase, "complete");
});

test("critic output is verbatim and create-only review recording resolves concurrent collisions", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  const packet = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await rejects(
    () => fixture.service.recordReview({
      projectId: created.project_id,
      packetSha256: packet.packet_sha256,
      critic: "critic-extra",
      output: JSON.stringify({ verdict: "go", summary: "Looks good.", findings: [], extra: true }),
    }),
    hasPlanningCode("INVALID_REVIEW"),
  );
  const raw = '{\r\n  "verdict": "revise",\r\n  "summary": "Resolve the boundary.",\r\n  "findings": []\r\n}';
  const attempts = await Promise.allSettled([
    fixture.service.recordReview({
      projectId: created.project_id,
      packetSha256: packet.packet_sha256,
      critic: "critic-one",
      output: raw,
    }),
    fixture.service.recordReview({
      projectId: created.project_id,
      packetSha256: packet.packet_sha256,
      critic: "critic-two",
      output: raw,
    }),
  ]);
  equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
  const rejected = attempts.find((attempt) => attempt.status === "rejected");
  ok(rejected.reason instanceof ProjectDraftError);
  equal(rejected.reason.code, "CREATE_CONFLICT");

  const reviews = (await readdir(created.workspace_path)).filter((name) => name.startsWith("20 Critical Review"));
  deepEqual(reviews, ["20 Critical Review 01.md"]);
  const review = await readFile(join(created.workspace_path, reviews[0]), "utf8");
  ok(review.includes(raw.replaceAll("\r\n", "\n")));
  equal(review.includes("\r"), false);
});

test("material findings need human evidence and a current closure review", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  await completeDraft(created.workspace_path);
  let packet = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await fixture.service.recordReview({
    projectId: created.project_id,
    packetSha256: packet.packet_sha256,
    critic: "critical-party",
    output: JSON.stringify({
      verdict: "revise",
      summary: "The external transmission boundary needs an explicit decision.",
      findings: [{
        id: "F-001",
        severity: "high",
        finding: "A packet could contain secrets.",
        required_change: "Require explicit human consent and secret review.",
      }],
    }, null, 2),
  });
  let checked = await fixture.service.check({ projectId: created.project_id });
  ok(checked.blockers.some((blocker) => blocker.code === "UNRESOLVED_MATERIAL_FINDING"));

  const reviewPath = join(created.workspace_path, "20 Critical Review 01.md");
  let review = await readFile(reviewPath, "utf8");
  review = review.replace(
    /<!-- brain:dispositions:start -->[\s\S]*?<!-- brain:dispositions:end -->/u,
    `<!-- brain:dispositions:start -->\n\`\`\`json\n${JSON.stringify([{
      finding_id: "F-001",
      status: "resolved",
      decided_by: "human",
      decision: "Require per-packet consent after a secret scan.",
      evidence: "Recorded in the architecture security boundary.",
    }], null, 2)}\n\`\`\`\n<!-- brain:dispositions:end -->`,
  );
  await writeFile(reviewPath, review, "utf8");

  const architecturePath = join(created.workspace_path, "10 Architecture Draft.md");
  await writeFile(
    architecturePath,
    `${await readFile(architecturePath, "utf8")}\n\nConsent is required before any external critic receives a packet.\n`,
    "utf8",
  );
  checked = await fixture.service.check({ projectId: created.project_id });
  ok(checked.blockers.some((blocker) => blocker.code === "STALE_REVIEW"));

  packet = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await fixture.service.recordReview({
    projectId: created.project_id,
    packetSha256: packet.packet_sha256,
    critic: "critical-party",
    output: JSON.stringify({ verdict: "go", summary: "The revised boundary is explicit.", findings: [] }),
  });
  await setPlanningReady(created.workspace_path);
  checked = await fixture.service.check({ projectId: created.project_id });
  equal(checked.blocker_count, 0);
  equal(checked.planning_ready_structural, true);
});

test("lower-severity findings still need an explicit non-open disposition", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  await completeDraft(created.workspace_path);
  const packet = await fixture.service.packet({
    projectId: created.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await fixture.service.recordReview({
    projectId: created.project_id,
    packetSha256: packet.packet_sha256,
    critic: "critical-party",
    output: JSON.stringify({
      verdict: "revise",
      summary: "One maintainability issue remains.",
      findings: [{
        id: "F-001",
        severity: "medium",
        finding: "A boundary name is ambiguous.",
        required_change: "Choose one stable term.",
      }],
    }),
  });
  const checked = await fixture.service.check({ projectId: created.project_id });
  ok(checked.blockers.some((blocker) => blocker.code === "OPEN_FINDING" && blocker.field === "F-001"));
});

test("ambiguous frontmatter and non-contiguous review history fail closed", async () => {
  const duplicateFixture = await makeFixture();
  const duplicate = await startDraft(duplicateFixture);
  const intakePath = join(duplicate.workspace_path, "00 Intake.md");
  await writeFile(
    intakePath,
    (await readFile(intakePath, "utf8")).replace(
      "workflow_status: draft",
      "workflow_status: draft\nworkflow_status: abandoned",
    ),
    "utf8",
  );
  await rejects(
    () => duplicateFixture.service.check({ projectId: duplicate.project_id }),
    hasPlanningCode("INVALID_DRAFT_NOTE"),
  );

  const sequenceFixture = await makeFixture();
  const sequence = await startDraft(sequenceFixture);
  await completeDraft(sequence.workspace_path);
  const packet = await sequenceFixture.service.packet({
    projectId: sequence.project_id,
    maxBytes: PROJECT_DRAFT_LIMITS.maxPacketBytes,
  });
  await sequenceFixture.service.recordReview({
    projectId: sequence.project_id,
    packetSha256: packet.packet_sha256,
    critic: "critical-party",
    output: JSON.stringify({ verdict: "go", summary: "No finding.", findings: [] }),
  });
  await rename(
    join(sequence.workspace_path, "20 Critical Review 01.md"),
    join(sequence.workspace_path, "20 Critical Review 02.md"),
  );
  const checked = await sequenceFixture.service.check({ projectId: sequence.project_id });
  ok(checked.blockers.some((blocker) => blocker.code === "INVALID_REVIEW_SEQUENCE"));
});

test("every stable feature must have a valid acceptance scenario", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  await completeDraft(created.workspace_path, {
    features: [
      { id: "FEAT-001", name: "Retrieve context", outcome: "Return bounded context." },
      { id: "FEAT-002", name: "Record review", outcome: "Preserve critic provenance." },
    ],
    scenarios: [{
      id: "AC-001",
      feature_ids: ["FEAT-001"],
      given: "A project",
      when: "Context is requested",
      then: "A packet is returned",
    }],
  });
  const checked = await fixture.service.check({ projectId: created.project_id });
  ok(checked.blockers.some((blocker) => blocker.code === "FEATURE_WITHOUT_SCENARIO" && blocker.field === "FEAT-002"));
});

test("nested workspace directories are rejected on every read-side operation", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  const nested = join(created.workspace_path, "nested");
  await mkdir(nested);
  await rejects(
    () => fixture.service.check({ projectId: created.project_id }),
    hasPlanningCode("UNSAFE_PATH"),
  );
  await rejects(
    () => fixture.service.packet({ projectId: created.project_id }),
    hasPlanningCode("UNSAFE_PATH"),
  );
});

test("workspace links and junctions are rejected on every read-side operation", async (context) => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  const linked = join(created.workspace_path, "linked-directory");
  try {
    await symlink(
      join(fixture.vault, "00 System"),
      linked,
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) {
      context.skip(`filesystem cannot create a test link: ${error.code}`);
      return;
    }
    throw error;
  }
  await rejects(
    () => fixture.service.check({ projectId: created.project_id }),
    hasPlanningCode("UNSAFE_PATH"),
  );
  await rejects(
    () => fixture.service.packet({ projectId: created.project_id }),
    hasPlanningCode("UNSAFE_PATH"),
  );
});

test("hard-linked notes cannot bypass planning workspace containment", async () => {
  const fixture = await makeFixture();
  const created = await startDraft(fixture);
  const intake = join(created.workspace_path, "00 Intake.md");
  await rm(intake);
  await link(join(fixture.vault, "00 System", "Memory Contract.md"), intake);
  await rejects(
    () => fixture.service.check({ projectId: created.project_id }),
    hasPlanningCode("UNSAFE_PATH"),
  );
  await rejects(
    () => fixture.service.packet({ projectId: created.project_id }),
    hasPlanningCode("UNSAFE_PATH"),
  );
});

test("ordinary context retrieval cannot observe proposal drafts", async () => {
  const fixture = await makeFixture();
  const marker = "proposal-only-secret-marker";
  await startDraft(fixture, marker);
  const access = await createVaultAccess({ vaultRoot: fixture.vault });
  const results = await access.search({ query: marker, workspaceRoots: [fixture.repository] });
  equal(results.result_count, 0);
  await rejects(
    () => access.read({ path: "30 Proposals/Projects/local-assistant-00000001/00 Intake.md" }),
    (error) => error?.code === "NOTE_NOT_AVAILABLE",
  );
});

test("repository resolution is read-only, scoped, and explicit about ambiguity", async () => {
  const fixture = await makeFixture();
  const first = await startDraft(fixture);
  const one = await fixture.service.resolveRepository({ repository: fixture.repository });
  equal(one.authority, "proposal-orientation-only");
  equal(one.read_only, true);
  equal(one.match_state, "one");
  deepEqual(one.matched_project_ids, [first.project_id]);
  equal(one.matches[0].workflow_status, "draft");
  deepEqual(one.matches[0].started_feature_ids, []);
  equal(one.matches[0].specification_features_available, false);

  const before = await readdir(first.workspace_path);
  const second = await fixture.service.start({
    title: "Second view of the same repository",
    slug: "second-view",
    idea: "Recover a separate proposal without selecting it implicitly.",
    repository: fixture.repository,
  });
  const ambiguous = await fixture.service.resolveRepository({ repository: fixture.repository });
  equal(ambiguous.match_state, "ambiguous");
  deepEqual(ambiguous.matched_project_ids, [first.project_id, second.project_id]);
  deepEqual(await readdir(first.workspace_path), before);

  const unrelated = await mkdtemp(join(tmpdir(), "ai-brain-unrelated-repository-"));
  const none = await fixture.service.resolveRepository({ repository: unrelated });
  equal(none.match_state, "none");
  deepEqual(none.matches, []);
});

test("the CLI requires explicit stdin, emits stable JSON, and imports no network clients", async () => {
  deepEqual(parseProjectDraftArguments([
    "start",
    "--title",
    "Example",
    "--slug",
    "example",
    "--idea",
    "-",
  ]), {
    command: "start",
    title: "Example",
    slug: "example",
    idea: "-",
    repository: undefined,
    vault: undefined,
    projectId: undefined,
    phase: undefined,
    maxBytes: undefined,
    packetSha256: undefined,
    critic: undefined,
  });
  deepEqual(parseProjectDraftArguments(["resolve", "--repo", "."]), {
    command: "resolve",
    title: undefined,
    slug: undefined,
    idea: undefined,
    repository: ".",
    vault: undefined,
    projectId: undefined,
    phase: undefined,
    maxBytes: undefined,
    packetSha256: undefined,
    critic: undefined,
  });
  throws(
    () => parseProjectDraftArguments(["record-review", "--project", "x", "--packet-sha256", "x", "--critic", "x", "--input", "file.json"]),
    /requires --input -/u,
  );
  deepEqual(parseProjectDraftArguments([
    "phase-packet",
    "--project",
    "example-00000001",
    "--phase",
    "architecture",
  ]), {
    command: "phase-packet",
    title: undefined,
    slug: undefined,
    idea: undefined,
    repository: undefined,
    vault: undefined,
    projectId: "example-00000001",
    phase: "architecture",
    maxBytes: undefined,
    packetSha256: undefined,
    critic: undefined,
  });

  const fixture = await makeFixture();
  const result = await runCli([
    "start",
    "--title",
    "CLI Project",
    "--slug",
    "cli-project",
    "--idea",
    "-",
    "--repo",
    fixture.repository,
    "--vault",
    fixture.vault,
  ], { input: "A vague CLI idea" });
  equal(result.code, 0);
  equal(result.stderr.length, 0);
  const created = JSON.parse(result.stdout.toString("utf8"));
  equal(created.authority, "proposal-only");
  equal(created.canonical_memory_write, false);

  const resumedResult = await runCli([
    "resume",
    "--project",
    created.project_id,
    "--vault",
    fixture.vault,
  ]);
  equal(resumedResult.code, 0, resumedResult.stderr.toString("utf8"));
  const resumed = JSON.parse(resumedResult.stdout.toString("utf8"));
  equal(resumed.kind, "planning-resume-packet");
  equal(resumed.fresh_session_required, true);
  equal(resumed.prior_conversation_required, false);
  equal(resumed.next_phase, "intake");
  equal(resumed.phase_packet.phase, "intake");
  equal(resumed.source_fingerprint, resumed.check.source_fingerprint);

  const resolved = await runCli([
    "resolve",
    "--repo",
    fixture.repository,
    "--vault",
    fixture.vault,
  ]);
  equal(resolved.code, 0);
  const resolution = JSON.parse(resolved.stdout.toString("utf8"));
  equal(resolution.match_state, "one");
  deepEqual(resolution.matched_project_ids, [created.project_id]);

  const invalid = await runCli(["packet", "--project", "not-generated", "--vault", fixture.vault]);
  equal(invalid.code, 2);
  equal(invalid.stdout.length, 0);
  const failure = JSON.parse(invalid.stderr.toString("utf8"));
  equal(failure.kind, "planning-cli-error");
  equal(failure.error.code, "INVALID_PROJECT_ID");
  equal(invalid.stderr.toString("utf8").includes("stack"), false);

  const source = [
    await readFile(join(repositoryRoot, "src", "planning", "project-draft.mjs"), "utf8"),
    await readFile(join(repositoryRoot, "src", "planning", "cli.mjs"), "utf8"),
  ].join("\n");
  equal(/node:(?:http|https|net|tls|dgram|dns)/u.test(source), false);
});

test("the CLI uses durable user configuration and refuses a missing configured vault", async () => {
  const fixture = await makeFixture();
  const configRoot = await mkdtemp(join(tmpdir(), "ai-brain-planning-config-"));
  const configPath = join(configRoot, "config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, vault_root: fixture.vault })}\n`, "utf8");

  const createdResult = await runCli([
    "start",
    "--title",
    "Configured Project",
    "--slug",
    "configured-project",
    "--idea",
    "-",
    "--repo",
    fixture.repository,
  ], {
    environment: { AI_BRAIN_CONFIG: configPath, AI_BRAIN_VAULT: "" },
    input: "A project that must stay outside the bundled raw vault.",
  });
  equal(createdResult.code, 0, createdResult.stderr.toString("utf8"));
  const created = JSON.parse(createdResult.stdout.toString("utf8"));
  equal(created.workspace_path.startsWith(fixture.vault), true);

  const missingResult = await runCli(["resolve", "--repo", fixture.repository], {
    environment: { AI_BRAIN_CONFIG: join(configRoot, "missing.json"), AI_BRAIN_VAULT: "" },
  });
  equal(missingResult.code, 2);
  equal(JSON.parse(missingResult.stderr.toString("utf8")).error.code, "VAULT_CONFIG_NOT_FOUND");
});
