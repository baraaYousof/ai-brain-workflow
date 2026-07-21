const ROOT_KEYS = new Set(["status", "summary", "changes", "checks", "risks"]);
const CHANGE_KEYS = new Set(["path", "description"]);
const CHECK_KEYS = new Set(["command", "status", "exit_code"]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function stringLength(value) {
  return Array.from(value).length;
}

function validateString(value, path, errors, { min = 1, max }) {
  if (typeof value !== "string") {
    errors.push({ path, code: "TYPE", message: "must be a string" });
    return;
  }
  const length = stringLength(value);
  if (length < min || length > max) {
    errors.push({
      path,
      code: "LENGTH",
      message: `must contain between ${min} and ${max} Unicode characters`,
    });
  }
}

function rejectExtraKeys(value, allowed, path, errors) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      errors.push({ path: `${path}/${key}`, code: "EXTRA_PROPERTY", message: "is not allowed" });
    }
  }
}

function validateChanges(value, errors) {
  if (!Array.isArray(value)) {
    errors.push({ path: "/changes", code: "TYPE", message: "must be an array" });
    return;
  }
  if (value.length > 200) {
    errors.push({ path: "/changes", code: "ITEM_LIMIT", message: "must have at most 200 items" });
  }
  value.forEach((change, index) => {
    const path = `/changes/${index}`;
    if (!isPlainObject(change)) {
      errors.push({ path, code: "TYPE", message: "must be an object" });
      return;
    }
    rejectExtraKeys(change, CHANGE_KEYS, path, errors);
    validateString(change.path, `${path}/path`, errors, { max: 1_000 });
    validateString(change.description, `${path}/description`, errors, { max: 2_000 });
  });
}

function validateChecks(value, errors) {
  if (!Array.isArray(value)) {
    errors.push({ path: "/checks", code: "TYPE", message: "must be an array" });
    return;
  }
  if (value.length > 200) {
    errors.push({ path: "/checks", code: "ITEM_LIMIT", message: "must have at most 200 items" });
  }
  value.forEach((check, index) => {
    const path = `/checks/${index}`;
    if (!isPlainObject(check)) {
      errors.push({ path, code: "TYPE", message: "must be an object" });
      return;
    }
    rejectExtraKeys(check, CHECK_KEYS, path, errors);
    validateString(check.command, `${path}/command`, errors, { max: 4_000 });
    if (!new Set(["passed", "failed", "not_run"]).has(check.status)) {
      errors.push({
        path: `${path}/status`,
        code: "ENUM",
        message: "must be passed, failed, or not_run",
      });
    }
    if (
      Object.hasOwn(check, "exit_code") &&
      check.exit_code !== null &&
      !Number.isInteger(check.exit_code)
    ) {
      errors.push({
        path: `${path}/exit_code`,
        code: "TYPE",
        message: "must be an integer or null",
      });
    }
  });
}

function validateRisks(value, errors) {
  if (!Array.isArray(value)) {
    errors.push({ path: "/risks", code: "TYPE", message: "must be an array" });
    return;
  }
  if (value.length > 100) {
    errors.push({ path: "/risks", code: "ITEM_LIMIT", message: "must have at most 100 items" });
  }
  value.forEach((risk, index) =>
    validateString(risk, `/risks/${index}`, errors, { max: 2_000 }),
  );
}

export function validateExecutorResultText(text) {
  if (typeof text !== "string" || text === "") {
    return {
      valid: false,
      value: null,
      errors: [{ path: "", code: "MISSING", message: "executor result text is missing" }],
    };
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return {
      valid: false,
      value: null,
      errors: [{ path: "", code: "INVALID_JSON", message: "executor result is not valid JSON" }],
    };
  }

  const errors = [];
  if (!isPlainObject(value)) {
    errors.push({ path: "", code: "TYPE", message: "executor result must be an object" });
  } else {
    rejectExtraKeys(value, ROOT_KEYS, "", errors);
    if (!new Set(["completed", "blocked", "failed"]).has(value.status)) {
      errors.push({
        path: "/status",
        code: "ENUM",
        message: "must be completed, blocked, or failed",
      });
    }
    validateString(value.summary, "/summary", errors, { max: 4_000 });
    validateChanges(value.changes, errors);
    validateChecks(value.checks, errors);
    validateRisks(value.risks, errors);
  }

  return {
    valid: errors.length === 0,
    value: errors.length === 0 ? structuredClone(value) : null,
    errors,
  };
}
