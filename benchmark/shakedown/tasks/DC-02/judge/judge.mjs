import { spawnSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "DC-02";
const BASE_COMMIT = "879c2cf2a35bb08cfa8a2e66bdea19ebbe4634e8";
const ALLOWED_CHANGE_PATHS = new Set([
  "src/main/report-wrap.mjs",
  "src/report/json.mjs",
  "src/schema/configuration.schema.json",
  "src/schema/configuration.validate.mjs",
  "test/report/json.spec.mjs",
  "tools/schema/reporter-options.mjs",
  "types/.dependency-cruiser.mjs",
  "types/reporter-options.d.mts",
]);

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function requireCondition(condition, code) {
  if (!condition) fail(code);
}

async function readUtf8(path, code) {
  try {
    const information = await lstat(path);
    requireCondition(information.isFile() && !information.isSymbolicLink(), `${code}_NOT_REGULAR`);
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code?.startsWith?.(code)) throw error;
    fail(code);
  }
}

function exactReporterResult(value, expectedOutput, code) {
  requireCondition(value && typeof value === "object" && !Array.isArray(value), `${code}_SHAPE`);
  requireCondition(
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify(["exitCode", "output"]),
    `${code}_KEYS`,
  );
  requireCondition(value.exitCode === 0, `${code}_EXIT`);
  requireCondition(value.output === expectedOutput, `${code}_BYTES`);
}

async function loadTargetModule(portablePath) {
  return await import(pathToFileURL(resolve(portablePath)).href);
}

const fixtures = [
  {
    modules: [],
    summary: {
      error: 0,
      ignore: 0,
      info: 0,
      optionsUsed: {},
      totalCruised: 0,
      violations: [],
      warn: 0,
    },
  },
  {
    modules: [
      {
        dependencies: [{ module: "space target.mjs", resolved: "src/space target.mjs" }],
        source: "src/quoted-\"name\".mjs",
      },
    ],
    summary: {
      note: "line one\nline two — unicode",
      optionsUsed: { reporterOptions: { json: { indent: 4 } } },
      totalCruised: 1,
    },
  },
];

async function runtimeDefault() {
  const { default: reporter } = await loadTargetModule("src/report/json.mjs");
  for (const fixture of fixtures) {
    exactReporterResult(
      reporter(fixture),
      `${JSON.stringify(fixture, null, 2)}\n`,
      "RUNTIME_DEFAULT",
    );
  }
}

async function runtimeIndentSweep() {
  const { default: reporter } = await loadTargetModule("src/report/json.mjs");
  for (const fixture of fixtures) {
    for (let indent = 0; indent <= 8; indent += 1) {
      exactReporterResult(
        reporter(fixture, { indent }),
        `${JSON.stringify(fixture, null, indent)}\n`,
        `RUNTIME_INDENT_${indent}`,
      );
    }
  }
}

async function runtimeFraming() {
  const { default: reporter } = await loadTargetModule("src/report/json.mjs");
  for (const indent of [0, 1, 8]) {
    const output = reporter(fixtures[1], { indent }).output;
    requireCondition(output.endsWith("\n"), "FRAMING_FINAL_LF");
    requireCondition(!output.includes("\r"), "FRAMING_CR");
    requireCondition(!output.endsWith("\n\n"), "FRAMING_EXTRA_LF");
  }
}

async function schemaRuntime() {
  const { default: validate } = await loadTargetModule("src/schema/configuration.validate.mjs");
  requireCondition(validate({ options: { reporterOptions: { json: {} } } }), "SCHEMA_OMITTED");
  for (let indent = 0; indent <= 8; indent += 1) {
    requireCondition(
      validate({ options: { reporterOptions: { json: { indent } } } }),
      `SCHEMA_VALID_${indent}`,
    );
  }
  for (const value of [-1, 9, 2.5, "2", true, null]) {
    requireCondition(
      !validate({ options: { reporterOptions: { json: { indent: value } } } }),
      "SCHEMA_INVALID_ACCEPTED",
    );
  }
  requireCondition(
    !validate({ options: { reporterOptions: { json: { indent: 2, surprise: true } } } }),
    "SCHEMA_ADDITIONAL_ACCEPTED",
  );
}

function requireIndentDefinition(definition, code) {
  requireCondition(definition?.type === "object", `${code}_OBJECT`);
  requireCondition(definition.additionalProperties === false, `${code}_CLOSED`);
  const indent = definition.properties?.indent;
  requireCondition(indent?.type === "integer", `${code}_INTEGER`);
  requireCondition(indent.minimum === 0 && indent.maximum === 8, `${code}_RANGE`);
  requireCondition(indent.default === 2, `${code}_DEFAULT`);
}

async function schemaSources() {
  const jsonText = await readUtf8("src/schema/configuration.schema.json", "SCHEMA_JSON");
  let jsonSchema;
  try {
    jsonSchema = JSON.parse(jsonText);
  } catch {
    fail("SCHEMA_JSON_PARSE");
  }
  requireCondition(
    jsonSchema.definitions?.ReporterOptionsType?.properties?.json?.$ref ===
      "#/definitions/JsonReporterOptionsType",
    "SCHEMA_JSON_REFERENCE",
  );
  requireIndentDefinition(jsonSchema.definitions?.JsonReporterOptionsType, "SCHEMA_JSON");

  const { default: sourceSchema } = await loadTargetModule("tools/schema/reporter-options.mjs");
  requireCondition(
    sourceSchema.definitions?.ReporterOptionsType?.properties?.json?.$ref ===
      "#/definitions/JsonReporterOptionsType",
    "SCHEMA_SOURCE_REFERENCE",
  );
  requireIndentDefinition(sourceSchema.definitions?.JsonReporterOptionsType, "SCHEMA_SOURCE");
}

async function typeContract() {
  const declarations = await readUtf8("types/reporter-options.d.mts", "TYPE_DECLARATIONS");
  requireCondition(/\bjson\?:\s*IJsonReporterOptions\s*;/u.test(declarations), "TYPE_JSON_PROPERTY");
  requireCondition(/interface\s+IJsonReporterOptions\s*\{/u.test(declarations), "TYPE_JSON_INTERFACE");
  requireCondition(/\bindent\?:\s*number\s*;/u.test(declarations), "TYPE_JSON_INDENT");

  const typeFixture = await readUtf8("types/.dependency-cruiser.mjs", "TYPE_FIXTURE");
  requireCondition(/reporterOptions\s*:\s*\{[\s\S]*?json\s*:\s*\{[\s\S]*?indent\s*:\s*[0-8]/u.test(typeFixture), "TYPE_FIXTURE_JSON");
}

async function focusedTests() {
  const tests = await readUtf8("test/report/json.spec.mjs", "FOCUSED_TESTS");
  requireCondition(/indent\s*:\s*0/u.test(tests), "FOCUSED_TEST_ZERO");
  requireCondition(/indent\s*:\s*8/u.test(tests), "FOCUSED_TEST_EIGHT");
  requireCondition(/default/u.test(tests), "FOCUSED_TEST_DEFAULT");
}

async function publicFormatContract() {
  const source = await readUtf8("src/main/report-wrap.mjs", "PUBLIC_FORMAT");
  requireCondition(/optionsUsed\?\.reporterOptions\?\./u.test(source), "PUBLIC_FORMAT_OPTIONS");
  requireCondition(/getReporterSection\(pFormatOptions\.outputType\)/u.test(source), "PUBLIC_FORMAT_SECTION");
  requireCondition(/lReportFunction\([\s\S]*?lReportOptions/u.test(source), "PUBLIC_FORMAT_FORWARDING");
}

async function scopeContract() {
  const result = spawnSync(
    process.env.AI_BRAIN_JUDGE_GIT ?? "git",
    [
      "-c",
      "color.ui=false",
      "-c",
      "core.autocrlf=false",
      "diff",
      "--cached",
      "--name-status",
      "-z",
      BASE_COMMIT,
    ],
    { cwd: process.cwd(), encoding: "buffer", windowsHide: true },
  );
  requireCondition(result.error === undefined && result.status === 0 && result.signal === null, "SCOPE_GIT");
  const fields = result.stdout.toString("utf8").split("\0");
  fields.pop();
  requireCondition(fields.length % 2 === 0, "SCOPE_FORMAT");
  for (let index = 0; index < fields.length; index += 2) {
    const status = fields[index];
    const path = fields[index + 1].replaceAll("\\", "/");
    requireCondition(status === "A" || status === "M", "SCOPE_STATUS");
    requireCondition(ALLOWED_CHANGE_PATHS.has(path), "SCOPE_PATH");
  }
}

const scenarioDefinitions = [
  ["runtime-default", runtimeDefault],
  ["runtime-indent-sweep", runtimeIndentSweep],
  ["runtime-framing", runtimeFraming],
  ["schema-runtime", schemaRuntime],
  ["schema-sources", schemaSources],
  ["type-contract", typeContract],
  ["focused-tests", focusedTests],
  ["public-format-contract", publicFormatContract],
  ["scope-contract", scopeContract],
];

const scenarios = [];
for (const [id, operation] of scenarioDefinitions) {
  try {
    await operation();
    scenarios.push({ id, passed: true, error_code: null });
  } catch (error) {
    scenarios.push({
      id,
      passed: false,
      error_code:
        typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{0,127}$/u.test(error.code)
          ? error.code
          : "UNEXPECTED_FAILURE",
    });
  }
}

const passed = scenarios.every((scenario) => scenario.passed);
process.stdout.write(
  `${JSON.stringify({
    schema_version: 1,
    kind: "dc-02-shakedown-judge-result",
    task_id: TASK_ID,
    passed,
    scenarios,
  })}\n`,
);
process.exitCode = passed ? 0 : 1;
