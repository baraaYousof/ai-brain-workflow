import { deepEqual, equal } from "node:assert/strict";
import test from "node:test";
import { validateExecutorResultText } from "../../src/benchmark/executor-result.mjs";

const validResult = {
  status: "completed",
  summary: "Implemented the requested behavior.",
  changes: [{ path: "src/example.mjs", description: "Added the behavior." }],
  checks: [{ command: "npm test", status: "passed", exit_code: 0 }],
  risks: [],
};

test("executor result validator accepts the pinned structured contract", () => {
  const validation = validateExecutorResultText(JSON.stringify(validResult));
  equal(validation.valid, true);
  deepEqual(validation.value, validResult);
  deepEqual(validation.errors, []);
});

test("executor result validator rejects prose, extra properties, and invalid nested values", () => {
  equal(validateExecutorResultText("done").errors[0].code, "INVALID_JSON");

  const validation = validateExecutorResultText(
    JSON.stringify({
      ...validResult,
      trusted: true,
      changes: [{ path: "src/example.mjs" }],
      checks: [{ command: "npm test", status: "claimed" }],
    }),
  );
  equal(validation.valid, false);
  equal(validation.value, null);
  deepEqual(
    validation.errors.map((error) => [error.path, error.code]),
    [
      ["/trusted", "EXTRA_PROPERTY"],
      ["/changes/0/description", "TYPE"],
      ["/checks/0/status", "ENUM"],
    ],
  );
});

test("executor result status is a self-report and is preserved without becoming judge acceptance", () => {
  const blocked = { ...validResult, status: "blocked", summary: "Need a missing fixture." };
  const validation = validateExecutorResultText(JSON.stringify(blocked));
  equal(validation.valid, true);
  equal(validation.value.status, "blocked");
  equal(Object.hasOwn(validation, "accepted"), false);
});
