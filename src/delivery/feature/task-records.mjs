import { createHash } from "node:crypto";

export const TASK_RECORD_VERSION = 1;
export const TASK_FIELDS = Object.freeze([
  "acceptance_ids",
  "constitution_rule_ids",
  "depends_on",
  "enabling_reason",
  "id",
  "intended_paths",
  "intended_symbols",
  "outcome",
  "risk",
]);

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function normalize(value) {
  if (typeof value === "string") {
    return value.replaceAll("\r\n", "\n").replaceAll("\r", "\n").normalize("NFC");
  }
  if (Array.isArray(value)) {
    return value.map(normalize).sort((left, right) => compareText(JSON.stringify(left), JSON.stringify(right)));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort(compareText).map((key) => [normalize(key), normalize(value[key])]));
  }
  return value;
}

export function canonicalRecordJson(value) {
  return JSON.stringify(normalize(value));
}

export function recordSha256(value) {
  return createHash("sha256").update(canonicalRecordJson(value)).digest("hex");
}

export function canonicalTaskPayload(task) {
  return Object.fromEntries(TASK_FIELDS.map((field) => [field, task[field]]));
}

export function taskPayloadSha256(task) {
  return recordSha256(canonicalTaskPayload(task));
}

export function taskNoteName(featureId, taskId) {
  return `42 ${featureId} ${taskId}.md`;
}

export function buildTaskManifest(featureId, tasks) {
  const entries = tasks.map((task) => ({
    id: task.id,
    note: taskNoteName(featureId, task.id),
    payload_sha256: taskPayloadSha256(task),
  }));
  return {
    version: TASK_RECORD_VERSION,
    count: entries.length,
    tasks: entries,
    tasks_set_sha256: recordSha256(entries),
  };
}

export function emptyImplementationPlan() {
  return {
    revision: 0,
    recorded_at: null,
    recorded_by: null,
    recorded_by_type: null,
    task_order: [],
    task_execution: [],
    checks: [],
  };
}

export function composePlanView(tasks, implementationPlan) {
  const executionByTask = new Map((implementationPlan.task_execution ?? []).map((entry) => [entry.task_id, entry]));
  const orderedTasks = (implementationPlan.task_order?.length > 0
    ? implementationPlan.task_order.map((id) => tasks.find((task) => task.id === id)).filter(Boolean)
    : tasks
  ).map((task) => {
    const execution = executionByTask.get(task.id) ?? { steps: [], check_ids: [] };
    return { ...task, steps: execution.steps, check_ids: execution.check_ids };
  });
  return {
    revision: implementationPlan.revision,
    recorded_at: implementationPlan.recorded_at,
    recorded_by: implementationPlan.recorded_by,
    recorded_by_type: implementationPlan.recorded_by_type,
    tasks: orderedTasks,
    checks: implementationPlan.checks,
  };
}

export function implementationFromLegacyPlan(plan) {
  return {
    revision: plan.revision,
    recorded_at: plan.recorded_at,
    recorded_by: plan.recorded_by,
    recorded_by_type: plan.recorded_by_type,
    task_order: plan.tasks.map((task) => task.id),
    task_execution: plan.tasks.map((task) => ({
      task_id: task.id,
      steps: task.steps,
      check_ids: task.check_ids,
    })),
    checks: plan.checks,
  };
}

export function taskFromLegacyPlan(task) {
  return {
    id: task.id,
    outcome: task.outcome,
    depends_on: task.depends_on,
    acceptance_ids: task.acceptance_ids,
    constitution_rule_ids: task.constitution_rule_ids ?? [],
    enabling_reason: task.enabling_reason,
    intended_paths: task.intended_paths,
    intended_symbols: task.intended_symbols,
    risk: task.risk,
  };
}
