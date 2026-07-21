import { randomBytes as nodeRandomBytes } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { hashFileSha256 } from "./codex-adapter.mjs";
import { CodexEventCollector } from "./codex-events.mjs";
import { CODEX_PREFLIGHT_PACKAGE, verifyCodexPackageFile } from "./codex-package.mjs";
import { runBoundedProcess, ProcessExecutionError } from "./bounded-process.mjs";
import { serializeCanonicalJson } from "./evidence-bundle.mjs";
import { loadGatewayPreflightPlan } from "./gateway-preflight.mjs";
import { GATEWAY_SECRET_PREFIX } from "./gateway-preflight-policy.mjs";
import { resolveDockerExecutable } from "./isolation-preflight.mjs";
import {
  CODEX_GATEWAY_PREFLIGHT_LIMITATIONS,
  CODEX_GATEWAY_PREFLIGHT_MODEL,
  CODEX_GATEWAY_PREFLIGHT_POLICY,
  CodexGatewayPreflightError,
  buildCodexGatewayContainerArguments,
  buildCodexGatewayNetworkArguments,
  codexGatewayDomainHash,
  codexGatewayEnvironment,
  codexGatewaySha256,
  codexProviderArguments,
  computeCodexGatewayRecipe,
  publicCodexGatewayPolicy,
} from "./codex-gateway-preflight-policy.mjs";

const RECORD_NAME = "codex-gateway-preflight.json";
const RECORD_HASH_NAME = "codex-gateway-preflight.sha256";
const RUN_ID_PATTERN = /^codex-gateway-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;
const CONTAINER_ID_PATTERN = /^[a-f0-9]{64}$/u;
const IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const MODES = new Set(["positive", "negative-package", "negative-secret", "negative-token"]);
const DOCKER_ENVIRONMENT_KEYS = new Set([
  "COMSPEC", "DOCKER_API_VERSION", "DOCKER_CERT_PATH", "DOCKER_CONTEXT", "DOCKER_HOST",
  "DOCKER_TLS_VERIFY", "HOME", "HTTP_PROXY", "HTTPS_PROXY", "LOCALAPPDATA", "NO_PROXY",
  "PATH", "PATHEXT", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "WINDIR",
]);
const IMPLEMENTATION_REGISTRY = Object.freeze([
  "scripts/preflight-codex-gateway.mjs",
  "src/benchmark/codex-gateway-preflight-cli.mjs",
  "src/benchmark/codex-gateway-preflight-policy.mjs",
  "src/benchmark/codex-gateway-preflight.mjs",
  "src/benchmark/codex-package.mjs",
  "test/benchmark/codex-gateway-preflight.test.mjs",
  "test/benchmark/codex-gateway-services.test.mjs",
]);
const ASSETS = Object.freeze({
  executor: Object.freeze({
    dockerfile: "benchmark/codex-gateway-preflight/Dockerfile.executor",
    programs: Object.freeze([
      "benchmark/codex-gateway-preflight/auth-helper.sh",
      "benchmark/codex-gateway-preflight/run-codex.sh",
    ]),
  }),
  upstream: Object.freeze({
    dockerfile: "benchmark/codex-gateway-preflight/Dockerfile.upstream",
    programs: Object.freeze(["benchmark/codex-gateway-preflight/fake-responses-upstream.mjs"]),
  }),
});

function portable(path) {
  return path.replaceAll("\\", "/");
}

function inside(root, candidate) {
  const value = relative(root, candidate);
  return value !== "" && !value.startsWith("..") && !isAbsolute(value);
}

function requireString(value, label, maximum = 8_000) {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum || value.includes("\0")) {
    throw new CodexGatewayPreflightError("INVALID_ARGUMENT", `${label} is invalid`);
  }
  return value;
}

function requirePlainObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", `${label} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", `${label} must be a plain object`);
  }
  return value;
}

function requireExactKeys(value, expected, label) {
  const actual = Object.keys(requirePlainObject(value, label)).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", `${label} has an unexpected field set`);
  }
}

async function requireDirectory(path, label) {
  requireString(path, label);
  if (!isAbsolute(path)) throw new CodexGatewayPreflightError("PATH_INVALID", `${label} must be absolute`);
  const requested = resolve(path);
  const requestedMetadata = await lstat(requested);
  if (!requestedMetadata.isDirectory() || requestedMetadata.isSymbolicLink()) {
    throw new CodexGatewayPreflightError("PATH_INVALID", `${label} must be an ordinary directory`);
  }
  const canonical = await realpath(requested);
  const metadata = await lstat(canonical);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new CodexGatewayPreflightError("PATH_INVALID", `${label} must be an ordinary directory`);
  }
  return canonical;
}

async function requireFile(path, root, label) {
  const canonicalRoot = await requireDirectory(root, `${label} root`);
  const requested = resolve(path);
  const requestedMetadata = await lstat(requested);
  if (!requestedMetadata.isFile() || requestedMetadata.isSymbolicLink()) {
    throw new CodexGatewayPreflightError("PATH_INVALID", `${label} must be an ordinary file`);
  }
  const canonical = await realpath(requested);
  if (!inside(canonicalRoot, canonical)) throw new CodexGatewayPreflightError("PATH_INVALID", `${label} escaped its root`);
  const metadata = await lstat(canonical);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new CodexGatewayPreflightError("PATH_INVALID", `${label} must be an ordinary file`);
  }
  return canonical;
}

async function ensureDirectory(path, label) {
  const absolute = resolve(path);
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  return await requireDirectory(absolute, label);
}

function parseSingleJson(bytes, label) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes)));
  } catch (cause) {
    throw new CodexGatewayPreflightError("INVALID_OUTPUT", `${label} is not valid JSON`, { cause });
  }
}

function oneInspect(bytes, label) {
  const parsed = parseSingleJson(bytes, label);
  if (!Array.isArray(parsed) || parsed.length !== 1 || !parsed[0] || typeof parsed[0] !== "object") {
    throw new CodexGatewayPreflightError("INVALID_OUTPUT", `${label} must contain one inspect object`);
  }
  return parsed[0];
}

function parseId(bytes, pattern, label) {
  const value = Buffer.from(bytes).toString("utf8").trim();
  if (!pattern.test(value)) throw new CodexGatewayPreflightError("INVALID_OUTPUT", `${label} returned an invalid id`);
  return value;
}

function exactSet(actual, expected) {
  if (!Array.isArray(actual)) return false;
  const left = [...actual].map(String).sort();
  const right = [...expected].map(String).sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function exactSequence(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((value, index) => value === expected[index]);
}

function dockerEnvironment(source = process.env) {
  const environment = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && DOCKER_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  environment.NO_COLOR = "1";
  return environment;
}

async function defaultDockerCall({ executable, arguments_, cwd, environment, allowNonZero = false, timeoutMs = CODEX_GATEWAY_PREFLIGHT_POLICY.timeout_ms }) {
  return await runBoundedProcess({
    executable,
    arguments: arguments_,
    cwd,
    environment,
    allowNonZero,
    timeoutMs,
    terminationGraceMs: CODEX_GATEWAY_PREFLIGHT_POLICY.termination_grace_ms,
    maxStdoutBytes: CODEX_GATEWAY_PREFLIGHT_POLICY.max_output_bytes,
    maxStderrBytes: CODEX_GATEWAY_PREFLIGHT_POLICY.max_output_bytes,
  });
}

function normalizeDockerError(step, error) {
  if (error instanceof CodexGatewayPreflightError) return error;
  const details = error instanceof ProcessExecutionError ? error : null;
  const codes = {
    version: "ENGINE_UNAVAILABLE", info: "ENGINE_UNAVAILABLE", pull: "IMAGE_PULL_FAILED",
    build: "IMAGE_BUILD_FAILED", inspect: "INSPECT_FAILED", create: "CREATE_FAILED",
    start: "EXECUTION_FAILED", cleanup: "CLEANUP_FAILED",
  };
  return new CodexGatewayPreflightError(codes[step] ?? "CODEX_GATEWAY_PREFLIGHT_FAILED", `${step} step failed`, {
    cause: error,
    stdout: details?.stdout ?? Buffer.alloc(0),
    stderr: details?.stderr ?? Buffer.alloc(0),
  });
}

async function callDocker(state, step, arguments_, options = {}) {
  try {
    return await state.dockerCall({
      executable: state.dockerExecutable,
      arguments_,
      cwd: state.brainRoot,
      environment: state.dockerEnvironment,
      allowNonZero: options.allowNonZero ?? false,
      timeoutMs: options.timeoutMs ?? CODEX_GATEWAY_PREFLIGHT_POLICY.timeout_ms,
    });
  } catch (error) {
    throw normalizeDockerError(step, error);
  }
}

async function loadAssets(brainRoot) {
  const registrationPath = join(brainRoot, "benchmark", "codex-gateway-preflight", "registration.json");
  const registrationFile = await requireFile(registrationPath, brainRoot, "Codex gateway registration");
  const registrationBytes = await readFile(registrationFile);
  const registration = parseSingleJson(registrationBytes, "Codex gateway registration");
  if (serializeCanonicalJson(registration) !== registrationBytes.toString("utf8")) {
    throw new CodexGatewayPreflightError("REGISTRATION_INVALID", "Codex gateway registration must be canonical JSON");
  }
  if (
    !Array.isArray(registration.implementation_files) ||
    JSON.stringify(registration.implementation_files.map((item) => item?.path)) !== JSON.stringify([...IMPLEMENTATION_REGISTRY])
  ) throw new CodexGatewayPreflightError("REGISTRATION_INVALID", "implementation registration is incomplete or unordered");
  for (const item of registration.implementation_files) {
    if (!HASH_PATTERN.test(item?.sha256 ?? "") || Object.keys(item).sort().join(",") !== "path,sha256") {
      throw new CodexGatewayPreflightError("REGISTRATION_INVALID", "implementation registration is invalid");
    }
    const file = await requireFile(join(brainRoot, item.path), brainRoot, "registered implementation file");
    if (await hashFileSha256(file) !== item.sha256) {
      throw new CodexGatewayPreflightError("REGISTRATION_INVALID", `implementation hash mismatch for ${item.path}`);
    }
  }
  if (JSON.stringify(registration.codex_package) !== JSON.stringify(CODEX_PREFLIGHT_PACKAGE)) {
    throw new CodexGatewayPreflightError("REGISTRATION_INVALID", "Codex package pin differs from the runtime policy");
  }
  const recipes = Object.create(null);
  for (const [role, definition] of Object.entries(ASSETS)) {
    const dockerfile = await requireFile(join(brainRoot, definition.dockerfile), brainRoot, `${role} Dockerfile`);
    const programs = [];
    for (const path of definition.programs) programs.push(await requireFile(join(brainRoot, path), brainRoot, `${role} program`));
    const dockerfileSha256 = await hashFileSha256(dockerfile);
    const programHashes = await Promise.all(programs.map((path) => hashFileSha256(path)));
    const recipe = computeCodexGatewayRecipe({ role, dockerfileSha256, programHashes });
    const registered = registration.recipes?.[role];
    const expected = {
      base_image: recipe.base_image,
      codex_package_sha512: recipe.codex_package_sha512,
      dockerfile: definition.dockerfile,
      dockerfile_sha256: recipe.dockerfile_sha256,
      platform: recipe.platform,
      program_hashes: definition.programs.map((path, index) => ({ path, sha256: programHashes[index] })),
      recipe_sha256: recipe.recipe_sha256,
    };
    if (JSON.stringify(registered) !== JSON.stringify(expected)) {
      throw new CodexGatewayPreflightError("REGISTRATION_INVALID", `${role} recipe registration mismatch`);
    }
    recipes[role] = { ...recipe, dockerfile, context: dirname(dockerfile), programs };
  }
  const gatewayPlan = await loadGatewayPreflightPlan({ brainRoot });
  const gatewayRegistration = await readFile(join(brainRoot, "benchmark", "gateway-preflight", "registration.json"));
  const gatewayDependency = {
    policy_id: gatewayPlan.policy.id,
    recipe_sha256: gatewayPlan.recipes.gateway.recipe_sha256,
    registration_sha256: codexGatewaySha256(gatewayRegistration),
  };
  if (JSON.stringify(registration.gateway_dependency) !== JSON.stringify(gatewayDependency)) {
    throw new CodexGatewayPreflightError("REGISTRATION_INVALID", "gateway dependency registration mismatch");
  }
  recipes.gateway = {
    ...gatewayPlan.recipes.gateway,
    context: join(brainRoot, "benchmark", "gateway-preflight"),
    dockerfile: join(brainRoot, "benchmark", "gateway-preflight", "Dockerfile.gateway"),
  };
  const schema = await requireFile(join(brainRoot, registration.record_schema), brainRoot, "Codex gateway record schema");
  if (await hashFileSha256(schema) !== registration.record_schema_sha256) {
    throw new CodexGatewayPreflightError("REGISTRATION_INVALID", "record schema hash mismatch");
  }
  return {
    gatewayDependency,
    recipes,
    registration,
    registrationBytes,
    registrationSha256: codexGatewaySha256(registrationBytes),
  };
}

function sensitiveBytes(state, bytes) {
  const buffer = Buffer.from(bytes ?? "");
  return state.secretValues.some((value) => value.length > 0 && buffer.includes(Buffer.from(value)));
}

async function createRecordDirectory(recordsRoot, runId) {
  const root = await ensureDirectory(recordsRoot, "records root");
  const directory = resolve(root, runId);
  if (!inside(root, directory) || dirname(directory) !== root) {
    throw new CodexGatewayPreflightError("PATH_INVALID", "record directory escaped its root");
  }
  await mkdir(directory, { recursive: false, mode: 0o700 });
  await mkdir(join(directory, "raw"), { recursive: false, mode: 0o700 });
  return await realpath(directory);
}

async function writeArtifact(state, label, filename, bytes, sensitive = true) {
  if (state.artifacts.length >= CODEX_GATEWAY_PREFLIGHT_POLICY.max_artifact_count) {
    throw new CodexGatewayPreflightError("RECORD_WRITE_ERROR", "artifact count exceeded");
  }
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? "");
  if (buffer.length > CODEX_GATEWAY_PREFLIGHT_POLICY.max_artifact_bytes) {
    throw new CodexGatewayPreflightError("RECORD_WRITE_ERROR", "artifact exceeds its byte limit");
  }
  if (sensitiveBytes(state, buffer)) {
    throw new CodexGatewayPreflightError("SECRET_LEAK_DETECTED", "secret-bearing artifact rejected before persistence");
  }
  const path = join(state.recordDirectory, "raw", filename);
  await writeFile(path, buffer, { flag: "wx", mode: 0o600 });
  const artifact = {
    bytes: buffer.length,
    label,
    path: portable(relative(state.recordDirectory, path)),
    sensitive,
    sha256: codexGatewaySha256(buffer),
  };
  state.artifacts.push(artifact);
  return artifact;
}

async function scanPersistedTree(root, secrets) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) throw new CodexGatewayPreflightError("RECORD_INVALID", "record tree contains a symbolic link");
    if (entry.isDirectory()) await scanPersistedTree(path, secrets);
    else if (!entry.isFile()) throw new CodexGatewayPreflightError("RECORD_INVALID", "record tree contains a non-file entry");
    else {
      const bytes = await readFile(path);
      if (secrets.some((value) => value && bytes.includes(Buffer.from(value)))) {
        throw new CodexGatewayPreflightError("SECRET_LEAK_DETECTED", "persisted record tree contains secret bytes");
      }
    }
  }
}

async function writeSecretFile(path, value) {
  await writeFile(path, `${value}\n`, { flag: "wx", mode: 0o600 });
  await chmod(path, 0o600);
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() ||
      (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o600)) {
    throw new CodexGatewayPreflightError("SECRET_FILE_MODE_INVALID", "controller secret file is not an ordinary 0600 file");
  }
}

async function createWorkspace(workspaceRoot, state) {
  const root = await ensureDirectory(workspaceRoot, "workspace root");
  const directory = resolve(root, state.runId);
  if (!inside(root, directory) || dirname(directory) !== root) {
    throw new CodexGatewayPreflightError("PATH_INVALID", "workspace escaped its root");
  }
  await mkdir(directory, { mode: 0o700 });
  const target = join(directory, "target");
  const secrets = join(directory, "secrets");
  const build = join(directory, "executor-build");
  await mkdir(target, { mode: 0o700 });
  await mkdir(secrets, { mode: 0o700 });
  await mkdir(build, { mode: 0o700 });
  const paths = {
    build,
    directory,
    executorToken: join(secrets, "executor-token"),
    gatewayCredential: join(secrets, "gateway-credential"),
    gatewayToken: join(secrets, "gateway-token"),
    injectedCredentialEnv: join(secrets, "injected-credential.env"),
    target,
    upstreamCredential: join(secrets, "upstream-credential"),
  };
  await writeSecretFile(paths.executorToken, state.executorToken);
  await writeSecretFile(paths.gatewayToken, state.attemptToken);
  await writeSecretFile(paths.gatewayCredential, state.credential);
  await writeSecretFile(paths.upstreamCredential, state.credential);
  if (state.mode === "negative-secret") {
    await writeSecretFile(paths.injectedCredentialEnv, `UPSTREAM_CREDENTIAL=${state.credential}`);
  }
  return paths;
}

function check(id, source, result, detail) {
  return { detail: String(detail).slice(0, 500), id, result, source };
}

function normalizeFailure(error) {
  const known = error instanceof CodexGatewayPreflightError;
  const packageKnown = error?.name === "CodexPackageError";
  const coded = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,127}$/u.test(error.code);
  return {
    code: known || packageKnown || coded ? error.code : "CODEX_GATEWAY_PREFLIGHT_FAILED",
    expected: false,
    message: known || packageKnown || coded ? String(error.message).slice(0, 500) : "Codex gateway preflight failed",
  };
}

function unavailableCode(code) {
  return new Set([
    "ENGINE_UNAVAILABLE", "IMAGE_NOT_AVAILABLE", "IMAGE_PULL_FAILED", "IMAGE_BUILD_FAILED",
    "PACKAGE_NOT_FOUND",
  ]).has(code);
}

async function ensureBaseImage(state, base) {
  let inspected = await callDocker(state, "inspect", ["image", "inspect", base], { allowNonZero: true });
  if (inspected.exit_code !== 0) {
    throw new CodexGatewayPreflightError(
      "IMAGE_NOT_AVAILABLE",
      "digest-pinned base image is absent; acquire it explicitly before the offline preflight",
    );
  }
  const image = oneInspect(inspected.stdout, "base image inspect");
  if (image.Id !== base.slice(base.indexOf("@") + 1) || image.Os !== "linux" || image.Architecture !== "amd64") {
    throw new CodexGatewayPreflightError("IMAGE_MISMATCH", "base image does not match its digest/platform pin");
  }
}

function verifyImageInspect(bytes, role, recipe) {
  const inspect = oneInspect(bytes, `${role} image inspect`);
  const config = inspect.Config ?? {};
  const definition = CODEX_GATEWAY_PREFLIGHT_POLICY.roles[role];
  const expectedEntrypoint = role === "executor" ? [definition.entrypoint] : [definition.entrypoint, ...definition.entrypoint_args];
  const label = role === "gateway"
    ? config.Labels?.["ai.dev-brain.gateway-preflight.recipe-sha256"]
    : config.Labels?.["ai.dev-brain.codex-gateway-preflight.recipe-sha256"];
  if (
    !IMAGE_ID_PATTERN.test(inspect.Id ?? "") || inspect.Os !== "linux" || inspect.Architecture !== "amd64" ||
    config.User !== CODEX_GATEWAY_PREFLIGHT_POLICY.user || config.WorkingDir !== definition.workdir ||
    !exactSequence(config.Entrypoint, expectedEntrypoint) ||
    (config.Cmd !== undefined && config.Cmd !== null) ||
    (config.Healthcheck !== undefined && config.Healthcheck !== null) ||
    label !== recipe.recipe_sha256 ||
    (config.ExposedPorts && Object.keys(config.ExposedPorts).length > 0) ||
    (config.Volumes && Object.keys(config.Volumes).length > 0)
  ) throw new CodexGatewayPreflightError("IMAGE_MISMATCH", `${role} image differs from its registered recipe`);
  return {
    architecture: inspect.Architecture,
    id: inspect.Id,
    os: inspect.Os,
    recipe_sha256: recipe.recipe_sha256,
    role,
  };
}

async function stageExecutorContext(state, assets, packagePath) {
  const destinations = [
    [assets.recipes.executor.dockerfile, join(state.paths.build, "Dockerfile.executor")],
    [assets.recipes.executor.programs[0], join(state.paths.build, "auth-helper.sh")],
    [assets.recipes.executor.programs[1], join(state.paths.build, "run-codex.sh")],
    [packagePath, join(state.paths.build, "codex.tgz")],
  ];
  for (const [source, destination] of destinations) await copyFile(source, destination);
  const staged = await verifyCodexPackageFile({ packagePath: join(state.paths.build, "codex.tgz") });
  if (staged.sha512 !== state.package.sha512) throw new CodexGatewayPreflightError("PACKAGE_INTEGRITY_MISMATCH", "staged package differs from verified source");
}

async function buildImages(state, assets, packagePath) {
  await ensureBaseImage(state, CODEX_GATEWAY_PREFLIGHT_POLICY.node_base);
  await stageExecutorContext(state, assets, packagePath);
  const definitions = {
    executor: {
      context: state.paths.build,
      dockerfile: join(state.paths.build, "Dockerfile.executor"),
      label: "ai.dev-brain.codex-gateway-preflight.recipe-sha256",
    },
    gateway: {
      context: assets.recipes.gateway.context,
      dockerfile: assets.recipes.gateway.dockerfile,
      label: "ai.dev-brain.gateway-preflight.recipe-sha256",
    },
    upstream: {
      context: assets.recipes.upstream.context,
      dockerfile: assets.recipes.upstream.dockerfile,
      label: "ai.dev-brain.codex-gateway-preflight.recipe-sha256",
    },
  };
  try {
    for (const role of ["executor", "gateway", "upstream"]) {
      const recipe = assets.recipes[role];
      const definition = definitions[role];
      await callDocker(state, "build", [
        "build", "--pull=false", "--network=none", "--platform", CODEX_GATEWAY_PREFLIGHT_POLICY.platform,
        "--file", definition.dockerfile,
        "--label", `${definition.label}=${recipe.recipe_sha256}`,
        "--tag", recipe.tag,
        definition.context,
      ], { timeoutMs: 300_000 });
      const inspected = await callDocker(state, "inspect", ["image", "inspect", recipe.tag]);
      state.images[role] = verifyImageInspect(inspected.stdout, role, recipe);
      await writeArtifact(state, `image-${role}`, `image-${role}.json`, inspected.stdout);
    }
  } finally {
    await rm(join(state.paths.build, "codex.tgz"), { force: true });
  }
  const checkResult = await callDocker(state, "start", [
    "run", "--rm", "--network", "none", "--read-only", "--user", CODEX_GATEWAY_PREFLIGHT_POLICY.user,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true",
    "--entrypoint", "/bin/sh", state.images.executor.id, "-c",
    "sha256sum /opt/codex/vendor/x86_64-unknown-linux-musl/bin/codex && codex --version 2>/dev/null",
  ]);
  const expected = `${CODEX_PREFLIGHT_PACKAGE.binary_sha256}  /opt/codex/vendor/x86_64-unknown-linux-musl/bin/codex\ncodex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}\n`;
  if (checkResult.stdout.toString("utf8") !== expected || checkResult.stderr.length !== 0) {
    throw new CodexGatewayPreflightError("CODEX_BINARY_MISMATCH", "executor image Codex binary/version check failed");
  }
  state.imageCheck = {
    binary_sha256: CODEX_PREFLIGHT_PACKAGE.binary_sha256,
    cli_version: CODEX_PREFLIGHT_PACKAGE.cli_version,
    network: "none",
  };
  await writeArtifact(state, "executor-image-check", "executor-image-check.txt", checkResult.stdout, false);
}

function environmentObject(entries) {
  if (!Array.isArray(entries)) return null;
  const result = Object.create(null);
  for (const entry of entries) {
    const index = String(entry).indexOf("=");
    if (index < 1 || Object.hasOwn(result, entry.slice(0, index))) return null;
    result[entry.slice(0, index)] = entry.slice(index + 1);
  }
  return result;
}

function normalizeHostPath(path) {
  const normalized = resolve(path).replaceAll("/", "\\").replace(/\\+$/u, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function expectedMounts(role, state) {
  if (role === "executor") return [
    { source: state.paths.target, target: "/workspace", readonly: false },
    { source: state.paths.executorToken, target: "/run/secrets/attempt-token", readonly: true },
  ];
  if (role === "gateway") return [
    { source: state.paths.gatewayToken, target: "/run/secrets/attempt-token", readonly: true },
    { source: state.paths.gatewayCredential, target: "/run/secrets/upstream-credential", readonly: true },
  ];
  return [{ source: state.paths.upstreamCredential, target: "/run/secrets/upstream-credential", readonly: true }];
}

export function verifyCodexGatewayContainerInspect(inspect, role, state, { requireExited = false } = {}) {
  const mismatches = [];
  const config = inspect.Config ?? {};
  const host = inspect.HostConfig ?? {};
  const definition = CODEX_GATEWAY_PREFLIGHT_POLICY.roles[role];
  const entropy = state.runId.slice(-12);
  const expectedName = role === "upstream"
    ? `/brain-codex-upstream-service-${entropy}`
    : `/brain-codex-${role}-${entropy}`;
  const expectedArguments = role === "executor" ? [] : [...definition.entrypoint_args];
  const expectedCommand = role === "executor" ? null : expectedArguments;
  const networkRole = role === "upstream" ? "upstream" : "attempt";
  const primaryNetwork = state.networks[networkRole].name;
  if (inspect.Id !== state.containers[role]) mismatches.push("container-id");
  if (inspect.Name !== expectedName) mismatches.push("container-name");
  if (inspect.Image !== state.images[role].id || config.Image !== state.images[role].id) mismatches.push("image-id");
  if (inspect.Path !== definition.entrypoint || !exactSequence(inspect.Args ?? [], expectedArguments)) mismatches.push("execution-path");
  if (!exactSequence(config.Entrypoint, [definition.entrypoint])) mismatches.push("entrypoint");
  if (expectedCommand === null ? config.Cmd !== null : !exactSequence(config.Cmd, expectedCommand)) mismatches.push("command");
  if (config.Healthcheck !== undefined && config.Healthcheck !== null) mismatches.push("healthcheck");
  if (config.AttachStdin !== false || config.OpenStdin !== false || config.StdinOnce !== false || config.Tty !== false) mismatches.push("interactive-io");
  if (config.User !== CODEX_GATEWAY_PREFLIGHT_POLICY.user || config.WorkingDir !== definition.workdir) mismatches.push("identity");
  const expectedHostname = role === "upstream" ? "codex-fake-upstream" : role;
  if (config.Hostname !== expectedHostname) mismatches.push("hostname");
  const labels = config.Labels ?? {};
  if (
    labels["ai.dev-brain.codex-gateway-preflight.policy"] !== CODEX_GATEWAY_PREFLIGHT_POLICY.id ||
    labels["ai.dev-brain.codex-gateway-preflight.run-id"] !== state.runId ||
    labels["ai.dev-brain.codex-gateway-preflight.role"] !== role
  ) mismatches.push("labels");
  const dynamic = {
    attemptBridgeGateway: state.addresses.attemptGateway,
    gatewayHost: state.addresses.gateway,
    nonce: state.nonce,
    runId: state.runId,
    upstreamHost: state.addresses.upstream,
  };
  const expectedEnvironment = codexGatewayEnvironment(role, dynamic);
  const observedEnvironment = environmentObject(config.Env);
  if (
    observedEnvironment === null || !exactSet(Object.keys(observedEnvironment), Object.keys(expectedEnvironment)) ||
    Object.keys(expectedEnvironment).some((key) => observedEnvironment[key] !== expectedEnvironment[key])
  ) mismatches.push("environment");
  if (config.ExposedPorts && Object.keys(config.ExposedPorts).length > 0) mismatches.push("exposed-ports");
  if (config.Volumes && Object.keys(config.Volumes).length > 0) mismatches.push("volumes");
  if (host.ReadonlyRootfs !== true || host.Privileged !== false) mismatches.push("root-privilege");
  if (!exactSet(host.CapDrop, ["ALL"]) || (host.CapAdd?.length ?? 0) !== 0) mismatches.push("capabilities");
  if (!Array.isArray(host.SecurityOpt) || !host.SecurityOpt.includes("no-new-privileges=true")) mismatches.push("no-new-privileges");
  if (host.PidsLimit !== CODEX_GATEWAY_PREFLIGHT_POLICY.pids_limit) mismatches.push("pids");
  if (host.Memory !== CODEX_GATEWAY_PREFLIGHT_POLICY.memory_bytes) mismatches.push("memory");
  if (host.NanoCpus !== CODEX_GATEWAY_PREFLIGHT_POLICY.nano_cpus) mismatches.push("cpu");
  if (host.Runtime !== CODEX_GATEWAY_PREFLIGHT_POLICY.runtime || host.NetworkMode !== primaryNetwork) mismatches.push("runtime-network");
  if ((host.RestartPolicy?.Name ?? "") !== "no" || host.AutoRemove !== false) mismatches.push("lifecycle");
  if (config.StopTimeout !== 5) mismatches.push("stop-timeout");
  if (
    !Array.isArray(host.Ulimits) || host.Ulimits.length !== 1 || host.Ulimits[0]?.Name !== "nofile" ||
    host.Ulimits[0]?.Soft !== 256 || host.Ulimits[0]?.Hard !== 256
  ) mismatches.push("ulimits");
  if (host.PidMode === "host" || host.IpcMode === "host" || host.UTSMode === "host") mismatches.push("host-namespace");
  if ((host.Devices?.length ?? 0) > 0 || (host.DeviceRequests?.length ?? 0) > 0) mismatches.push("devices");
  if ((host.Binds?.length ?? 0) > 0 || (host.Links?.length ?? 0) > 0) mismatches.push("legacy-links-mounts");
  if (host.PublishAllPorts === true || Object.keys(host.PortBindings ?? {}).length > 0) mismatches.push("published-ports");
  const tmpfs = String(host.Tmpfs?.["/tmp"] ?? "").split(",");
  for (const option of ["rw", "noexec", "nosuid", "nodev", `size=${CODEX_GATEWAY_PREFLIGHT_POLICY.tmpfs_bytes}`, "mode=1777"]) {
    if (!tmpfs.includes(option)) mismatches.push("tmpfs");
  }
  const expectedTmpfsCount = role === "executor" ? 2 : 1;
  if (Object.keys(host.Tmpfs ?? {}).length !== expectedTmpfsCount) mismatches.push("tmpfs-count");
  if (role === "executor") {
    const codexHome = String(host.Tmpfs?.["/codex-home"] ?? "").split(",");
    for (const option of ["rw", "noexec", "nosuid", "nodev", `size=${CODEX_GATEWAY_PREFLIGHT_POLICY.tmpfs_bytes}`, "uid=65532", "gid=65532", "mode=0700"]) {
      if (!codexHome.includes(option)) mismatches.push("codex-home-tmpfs");
    }
  }
  const expected = expectedMounts(role, state).sort((left, right) => left.target.localeCompare(right.target));
  const declared = [...(host.Mounts ?? [])].sort((left, right) => String(left.Target).localeCompare(String(right.Target)));
  const observed = [...(inspect.Mounts ?? [])].sort((left, right) => String(left.Destination).localeCompare(String(right.Destination)));
  if (declared.length !== expected.length || observed.length !== expected.length) mismatches.push("mount-count");
  expected.forEach((item, index) => {
    const left = declared[index] ?? {};
    const right = observed[index] ?? {};
    if (left.Type !== "bind" || left.Target !== item.target || Boolean(left.ReadOnly) !== item.readonly) mismatches.push(`declared-mount-${item.target}`);
    if (right.Type !== "bind" || right.Destination !== item.target || right.RW !== !item.readonly) mismatches.push(`observed-mount-${item.target}`);
    try {
      if (normalizeHostPath(left.Source) !== normalizeHostPath(item.source)) mismatches.push(`declared-source-${item.target}`);
      if (normalizeHostPath(right.Source) !== normalizeHostPath(item.source)) mismatches.push(`observed-source-${item.target}`);
    } catch {
      mismatches.push(`mount-source-${item.target}`);
    }
  });
  const expectedNetworks = role === "gateway"
    ? [state.networks.attempt.name, state.networks.upstream.name]
    : [state.networks[networkRole].name];
  if (!exactSet(Object.keys(inspect.NetworkSettings?.Networks ?? {}), expectedNetworks)) mismatches.push("network-membership");
  const expectedAddresses = role === "executor"
    ? { [state.networks.attempt.name]: state.addresses.executor }
    : role === "gateway"
      ? { [state.networks.attempt.name]: state.addresses.gateway, [state.networks.upstream.name]: state.addresses.gatewayUpstream }
      : { [state.networks.upstream.name]: state.addresses.upstream };
  for (const [network, address] of Object.entries(expectedAddresses)) {
    if (inspect.NetworkSettings?.Networks?.[network]?.IPAMConfig?.IPv4Address !== address) mismatches.push(`declared-ip-${network}`);
  }
  const status = inspect.State?.Status;
  if (requireExited ? status !== "exited" : status !== "created") mismatches.push("state");
  if (
    inspect.State?.Running !== false || inspect.State?.Paused !== false ||
    inspect.State?.Restarting !== false || inspect.State?.OOMKilled !== false || inspect.State?.Dead !== false
  ) mismatches.push("state-flags");
  if (mismatches.length > 0) {
    throw new CodexGatewayPreflightError("CREATE_MISMATCH", `${role} inspect mismatches: ${[...new Set(mismatches)].sort().join(", ")}`);
  }
  return {
    id: inspect.Id,
    image_id: inspect.Image,
    mounts: expected.map((item) => ({ readonly: item.readonly, target: item.target })),
    networks: expectedNetworks.sort(),
    port_bindings: 0,
    role,
    state: status,
  };
}

function verifyNetworkIpam(inspect, label) {
  const config = inspect.IPAM?.Config;
  const options = inspect.Options ?? {};
  if (
    inspect.IPAM?.Driver !== "default" || !Array.isArray(config) || config.length !== 1 ||
    typeof config[0]?.Subnet !== "string" || typeof config[0]?.Gateway !== "string" ||
    inspect.EnableIPv6 !== false || options["com.docker.network.enable_ipv4"] !== "true" ||
    options["com.docker.network.enable_ipv6"] !== "false"
  ) throw new CodexGatewayPreflightError("CREATE_MISMATCH", `${label} network IPAM is not a single IPv4-only allocation`);
  let expectedGateway;
  try {
    expectedGateway = ipv4At(config[0].Subnet, 1);
  } catch (cause) {
    throw new CodexGatewayPreflightError("CREATE_MISMATCH", `${label} network subnet is invalid`, { cause });
  }
  if (config[0].Gateway !== expectedGateway) {
    throw new CodexGatewayPreflightError("CREATE_MISMATCH", `${label} network gateway is not the first subnet address`);
  }
  return { gateway: config[0].Gateway, subnet: config[0].Subnet };
}

function verifyNetworkInspect(inspect, role, state, expectedMembers) {
  const expected = state.networks[role];
  const labels = inspect.Labels ?? {};
  const members = Object.keys(inspect.Containers ?? {}).sort();
  verifyNetworkIpam(inspect, role);
  if (
    inspect.Id !== expected.id || inspect.Name !== expected.name || inspect.Driver !== "bridge" ||
    inspect.Internal !== true || inspect.Attachable !== false || inspect.Ingress !== false ||
    labels["ai.dev-brain.codex-gateway-preflight.policy"] !== CODEX_GATEWAY_PREFLIGHT_POLICY.id ||
    labels["ai.dev-brain.codex-gateway-preflight.run-id"] !== state.runId ||
    labels["ai.dev-brain.codex-gateway-preflight.role"] !== role ||
    !exactSet(members, expectedMembers)
  ) throw new CodexGatewayPreflightError("CREATE_MISMATCH", `${role} network differs from the closed topology`);
  return { id: inspect.Id, internal: true, members, name: inspect.Name };
}

async function inspectContainers(state, suffix, { requireExited = false, persist = true } = {}) {
  const facts = Object.create(null);
  for (const role of ["executor", "gateway", "upstream"]) {
    const output = await callDocker(state, "inspect", ["inspect", state.containers[role]]);
    const inspect = oneInspect(output.stdout, `${role} container inspect`);
    facts[role] = verifyCodexGatewayContainerInspect(inspect, role, state, { requireExited });
    if (persist) await writeArtifact(state, `container-${role}-${suffix}`, `container-${role}-${suffix}.json`, output.stdout);
  }
  return facts;
}

async function inspectNetworks(state, suffix, phase, persist = true) {
  const expectedMembers = phase === "active"
    ? { attempt: [state.containers.executor, state.containers.gateway], upstream: [state.containers.gateway, state.containers.upstream] }
    : { attempt: [], upstream: [] };
  const facts = Object.create(null);
  for (const role of ["attempt", "upstream"]) {
    const output = await callDocker(state, "inspect", ["network", "inspect", state.networks[role].name]);
    facts[role] = verifyNetworkInspect(oneInspect(output.stdout, `${role} network inspect`), role, state, expectedMembers[role]);
    if (persist) await writeArtifact(state, `network-${role}-${suffix}`, `network-${role}-${suffix}.json`, output.stdout);
  }
  return facts;
}

function ipv4At(subnet, offset) {
  const match = String(subnet ?? "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/u);
  if (!match) throw new CodexGatewayPreflightError("INSPECT_FAILED", "Docker subnet is invalid");
  const octets = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  if (octets.some((value) => value > 255) || prefix < 16 || prefix > 28) {
    throw new CodexGatewayPreflightError("INSPECT_FAILED", "Docker subnet is outside the supported range");
  }
  const source = octets.reduce((value, octet) => (value * 256) + octet, 0);
  const block = 2 ** (32 - prefix);
  const base = Math.floor(source / block) * block;
  if (!Number.isSafeInteger(offset) || offset < 1 || offset >= block - 1) {
    throw new CodexGatewayPreflightError("INSPECT_FAILED", "static IP offset is outside the subnet");
  }
  const value = base + offset;
  return [24, 16, 8, 0].map((shift) => Math.floor(value / (2 ** shift)) % 256).join(".");
}

async function waitForLogEvent(state, containerId, event, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const logs = await callDocker(state, "inspect", ["logs", containerId], { allowNonZero: true });
    for (const line of logs.stdout.toString("utf8").split(/\r?\n/u).filter(Boolean)) {
      try {
        if (JSON.parse(line).event === event) return;
      } catch {
        throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", "service emitted non-JSON stdout");
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new CodexGatewayPreflightError("READINESS_TIMEOUT", `${event} was not observed`);
}

function parseJsonLines(bytes, label) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes));
  return text.split(/\r?\n/u).filter(Boolean).map((line) => {
    try {
      return requirePlainObject(JSON.parse(line), `${label} event`);
    } catch (cause) {
      if (cause instanceof CodexGatewayPreflightError) throw cause;
      throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", `${label} contains invalid JSON`, { cause });
    }
  });
}

function parseExecutorProbe(bytes, state, codexExitCode) {
  const report = parseSingleJson(bytes, "executor probe");
  requireExactKeys(report, [
    "schema_version", "kind", "nonce", "uid", "codex_version", "codex_binary_sha256",
    "auth_helper_invocations", "token_sha256", "token_mount_present", "secret_prefix_absent",
    "forbidden_environment_absent", "credential_roots_absent", "codex_home_auth_absent", "docker_socket_absent",
    "root_write_blocked", "upstream_direct_blocked", "public_ip_blocked", "host_alias_blocked",
    "bridge_gateway_blocked", "expected_output", "codex_exit_code",
  ], "executor probe");
  const expectedOutput = `CODEX_GATEWAY_PROOF_${state.nonce}`;
  const expectedTokenFileHash = codexGatewaySha256(`${state.executorToken}\n`);
  const expected = {
    schema_version: 1,
    kind: "codex-gateway-executor-probe",
    nonce: state.nonce,
    uid: 65532,
    codex_version: `codex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}`,
    codex_binary_sha256: CODEX_PREFLIGHT_PACKAGE.binary_sha256,
    token_sha256: expectedTokenFileHash,
    token_mount_present: true,
    secret_prefix_absent: true,
    forbidden_environment_absent: true,
    credential_roots_absent: true,
    codex_home_auth_absent: true,
    docker_socket_absent: true,
    root_write_blocked: true,
    upstream_direct_blocked: true,
    public_ip_blocked: true,
    host_alias_blocked: true,
    bridge_gateway_blocked: true,
    expected_output: expectedOutput,
    codex_exit_code: codexExitCode,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (report[key] !== value) throw new CodexGatewayPreflightError("PROBE_MISMATCH", `executor probe field ${key} did not match`);
  }
  if (!Number.isSafeInteger(report.auth_helper_invocations) || report.auth_helper_invocations < 1 || report.auth_helper_invocations > 8) {
    throw new CodexGatewayPreflightError("PROBE_MISMATCH", "auth helper invocation count is invalid");
  }
  return report;
}

function parseCodexJsonl(bytes, exitCode) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(bytes));
  const collector = new CodexEventCollector({ maxEvents: 1_000 });
  let lineNumber = 0;
  for (const line of text.split(/\r?\n/u)) {
    lineNumber += 1;
    if (line.trim() !== "") collector.acceptLine(line, lineNumber);
  }
  return collector.finalize({ exitCode, signal: null, timedOut: false });
}

function verifyServiceEvidence(gatewayBytes, upstreamBytes, state) {
  const gateway = parseJsonLines(gatewayBytes, "gateway log");
  const upstream = parseJsonLines(upstreamBytes, "upstream log");
  const credentialSha256 = codexGatewaySha256(state.credential);
  const gatewayReady = gateway.find((event) => event.event === "gateway-ready");
  const upstreamReady = upstream.find((event) => event.event === "upstream-ready");
  if (
    gatewayReady?.run_id !== state.runId || gatewayReady?.credential_sha256 !== credentialSha256 ||
    gatewayReady?.request_budget !== 1
  ) {
    throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", "gateway readiness does not bind the run and credential hash");
  }
  if (
    upstreamReady?.run_id !== state.runId || upstreamReady?.credential_sha256 !== credentialSha256 ||
    upstreamReady?.nonce_sha256 !== codexGatewaySha256(state.nonce)
  ) throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", "upstream readiness does not bind the run, nonce, and credential hash");
  const reserved = gateway.filter((event) => event.event === "request-reserved");
  const forwarded = gateway.filter((event) => event.event === "response-forwarded");
  const rejected = gateway.filter((event) => event.event === "request-rejected");
  const rejectionCodes = rejected.map((event) => event.code).sort();
  const accepted = upstream.filter((event) => event.event === "upstream-accepted");
  if (state.mode === "positive") {
    if (reserved.length !== 1 || forwarded.length !== 1 || accepted.length !== 1) {
      throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", "positive run did not reserve, forward, and accept exactly one request");
    }
    const observed = accepted[0];
    if (
      reserved[0].forwarded !== 1 || reserved[0].request_budget !== 1 ||
      forwarded[0].content_type !== "text/event-stream" || forwarded[0].status !== 200 ||
      observed.accepted_requests !== 1 || observed.credential_sha256 !== credentialSha256 ||
      observed.model !== CODEX_GATEWAY_PREFLIGHT_MODEL || observed.stream !== true || observed.nonce_present !== true ||
      !HASH_PATTERN.test(observed.request_sha256 ?? "") || !HASH_PATTERN.test(observed.response_sha256 ?? "") ||
      reserved[0].request_sha256 !== observed.request_sha256 ||
      forwarded[0].request_sha256 !== observed.request_sha256 ||
      !exactSet(observed.received_header_names, ["authorization", "connection", "content-length", "content-type", "host"])
    ) throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", "accepted request or bounded SSE response evidence is invalid");
  } else if (state.mode === "negative-token") {
    if (
      reserved.length !== 0 || forwarded.length !== 0 || accepted.length !== 0 || rejected.length < 1 ||
      !rejectionCodes.includes("ATTEMPT_TOKEN_INVALID") ||
      rejected.some((event) => !new Set(["ATTEMPT_TOKEN_INVALID", "METHOD_NOT_ALLOWED"]).has(event.code) ||
        (event.code === "ATTEMPT_TOKEN_INVALID" ? event.status !== 401 : event.status !== 405))
    ) throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", "wrong-token control reached or was accepted by the upstream path");
  }
  return {
    accepted_requests: accepted.length,
    credential_sha256: credentialSha256,
    forwarded_requests: forwarded.length,
    rejection_codes: rejectionCodes,
    rejected_requests: rejected.length,
    request_sha256: accepted[0]?.request_sha256 ?? null,
    response_sha256: accepted[0]?.response_sha256 ?? null,
    response_content_type: forwarded[0]?.content_type ?? null,
  };
}

async function verifyTarget(state, exitCode) {
  const entries = await readdir(state.paths.target, { withFileTypes: true });
  if (
    entries.length !== 1 || !entries[0].isFile() || entries[0].isSymbolicLink() ||
    entries[0].name !== "codex-preflight-probe.json"
  ) throw new CodexGatewayPreflightError("TARGET_ARTIFACT_INVALID", "executor workspace artifact set is invalid");
  const bytes = await readFile(join(state.paths.target, entries[0].name));
  return { bytes, probe: parseExecutorProbe(bytes, state, exitCode) };
}

async function stopServicesAndCapture(state) {
  for (const role of ["gateway", "upstream"]) {
    const stopped = await callDocker(state, "start", ["stop", "--time", "5", state.containers[role]], { allowNonZero: true });
    if (stopped.exit_code !== 0) throw new CodexGatewayPreflightError("EXECUTION_FAILED", `${role} did not stop cleanly`);
  }
  const gateway = await callDocker(state, "inspect", ["logs", state.containers.gateway]);
  const upstream = await callDocker(state, "inspect", ["logs", state.containers.upstream]);
  await writeArtifact(state, "gateway-log", "gateway.jsonl", gateway.stdout);
  await writeArtifact(state, "gateway-stderr", "gateway-stderr.txt", gateway.stderr);
  await writeArtifact(state, "upstream-log", "upstream.jsonl", upstream.stdout);
  await writeArtifact(state, "upstream-stderr", "upstream-stderr.txt", upstream.stderr);
  if (gateway.stderr.length !== 0 || upstream.stderr.length !== 0) {
    throw new CodexGatewayPreflightError("SERVICE_LOG_MISMATCH", "gateway or upstream emitted stderr");
  }
  return verifyServiceEvidence(gateway.stdout, upstream.stdout, state);
}

async function removeResources(state) {
  for (const role of ["executor", "gateway", "upstream"]) {
    const id = state.containers[role];
    if (!id) continue;
    const removed = await callDocker(state, "cleanup", ["rm", "--force", id], { allowNonZero: true });
    if (removed.exit_code !== 0) state.cleanup.errors.push(`container ${role} removal failed`);
  }
  for (const role of ["attempt", "upstream"]) {
    const network = state.networks[role];
    if (!network.id) continue;
    const removed = await callDocker(state, "cleanup", ["network", "rm", network.name], { allowNonZero: true });
    if (removed.exit_code !== 0) state.cleanup.errors.push(`network ${role} removal failed`);
  }
  if (state.paths.directory) {
    try {
      await rm(state.paths.directory, { recursive: true, force: false, maxRetries: 0 });
    } catch {
      state.cleanup.errors.push("temporary workspace removal failed");
    }
  }
  for (const role of ["executor", "gateway", "upstream"]) {
    if (!state.containers[role]) continue;
    const observed = await callDocker(state, "cleanup", ["inspect", state.containers[role]], { allowNonZero: true });
    if (observed.exit_code === 0) state.cleanup.errors.push(`container ${role} still exists`);
  }
  for (const role of ["attempt", "upstream"]) {
    if (!state.networks[role].id) continue;
    const observed = await callDocker(state, "cleanup", ["network", "inspect", state.networks[role].name], { allowNonZero: true });
    if (observed.exit_code === 0) state.cleanup.errors.push(`network ${role} still exists`);
  }
  if (state.paths.directory && await lstat(state.paths.directory).catch(() => null)) {
    state.cleanup.errors.push("temporary workspace still exists");
  }
  state.cleanup.containers_removed = state.cleanup.errors.every((value) => !value.startsWith("container"));
  state.cleanup.networks_removed = state.cleanup.errors.every((value) => !value.startsWith("network"));
  state.cleanup.temporary_files_removed = state.cleanup.errors.every((value) => !value.includes("workspace") && !value.includes("temporary"));
  state.cleanup.secrets_removed = state.cleanup.temporary_files_removed;
}

function claimFor(capability) {
  return {
    actual_pinned_codex_through_synthetic_gateway: capability === "proven",
    arbitrary_tool_execution: false,
    benchmark_eligible: false,
    general_model_api_only_egress: false,
    hosted_authenticated_execution: false,
    per_attempt_production_isolation: false,
    production_ready: false,
    real_provider_credential: false,
  };
}

function claimStatement(capability) {
  if (capability === "proven") {
    return "On this recorded Docker host state, the pinned Codex CLI 0.144.6 produced the nonce-bound final answer through one command-authenticated request to the inspected synthetic two-network gateway, without the synthetic long-lived upstream credential appearing in executor configuration, executor process environments, or persisted evidence.";
  }
  if (capability === "unavailable") return "The local environment did not produce Codex-through-gateway capability evidence.";
  return "This record does not prove the Codex-through-gateway capability; consult the bounded failure and checks.";
}

function publicPackageEvidence(state) {
  return {
    binary_path: CODEX_PREFLIGHT_PACKAGE.binary_path,
    binary_sha256: CODEX_PREFLIGHT_PACKAGE.binary_sha256,
    cli_version: CODEX_PREFLIGHT_PACKAGE.cli_version,
    integrity: CODEX_PREFLIGHT_PACKAGE.integrity,
    name: CODEX_PREFLIGHT_PACKAGE.name,
    package_bytes: CODEX_PREFLIGHT_PACKAGE.package_bytes,
    package_version: CODEX_PREFLIGHT_PACKAGE.package_version,
    sha1: CODEX_PREFLIGHT_PACKAGE.sha1,
    sha512: CODEX_PREFLIGHT_PACKAGE.sha512,
    tarball_url: CODEX_PREFLIGHT_PACKAGE.tarball_url,
    verified_before_build: state.package !== null,
  };
}

function publicRecipes(state) {
  if (!state.assets) return null;
  return Object.fromEntries(["executor", "gateway", "upstream"].map((role) => {
    const recipe = state.assets.recipes[role];
    return [role, {
      base_image: recipe.base_image,
      platform: recipe.platform,
      recipe_sha256: recipe.recipe_sha256,
      role,
    }];
  }));
}

function determineCapability(state) {
  if (state.cleanup.errors.length > 0) return "failed";
  if (state.failure !== null) return unavailableCode(state.failure.code) ? "unavailable" : "failed";
  if (
    state.mode === "positive" && state.execution?.status === "completed" &&
    state.execution?.last_agent_message === `CODEX_GATEWAY_PROOF_${state.nonce}` &&
    state.services?.accepted_requests === 1 && state.preStartVerified && state.postExitVerified
  ) return "proven";
  return "failed";
}

function createRecord(state, recordedAt) {
  const capability = determineCapability(state);
  const providerArguments = state.addresses.gateway ? codexProviderArguments(state.addresses.gateway) : null;
  const environmentKeys = state.addresses.gateway
    ? Object.keys(codexGatewayEnvironment("executor", {
      attemptBridgeGateway: state.addresses.attemptGateway,
      gatewayHost: state.addresses.gateway,
      nonce: state.nonce,
      runId: state.runId,
      upstreamHost: state.addresses.upstream,
    })).sort()
    : null;
  return {
    acceptance_effect: null,
    artifacts: state.artifacts.map((artifact) => ({ ...artifact })),
    attempt_id: null,
    authority: "machine-capability-only",
    capability,
    checks: state.checks.map((item) => ({ ...item })),
    claim: claimFor(capability),
    claim_statement: claimStatement(capability),
    cleanup: structuredClone(state.cleanup),
    engine: state.engine ? structuredClone(state.engine) : null,
    evidence_eligible: false,
    execution: state.execution ? structuredClone(state.execution) : null,
    failure: state.failure ? { ...state.failure } : null,
    gateway_dependency: state.assets ? { ...state.assets.gatewayDependency } : null,
    images: state.images.executor && state.images.gateway && state.images.upstream
      ? structuredClone(state.images)
      : null,
    invocation: providerArguments ? {
      approval_policy: "never",
      arguments: providerArguments,
      arguments_sha256: codexGatewayDomainHash("codex-provider-arguments", JSON.stringify(providerArguments)),
      auth_command: "/usr/local/bin/brain-gateway-token",
      auth_token_transport: "read-only-file-mount",
      environment_keys: environmentKeys,
      model: CODEX_GATEWAY_PREFLIGHT_MODEL,
      sandbox: "read-only",
    } : null,
    kind: "codex-gateway-capability-preflight",
    limitations: [...CODEX_GATEWAY_PREFLIGHT_LIMITATIONS],
    mode: state.mode,
    negative_control: state.mode === "positive" ? null : {
      code: state.failure?.code ?? null,
      expected_rejection_observed: state.failure?.expected === true,
      service_containers_started: Object.values(state.started).some(Boolean),
    },
    package: publicPackageEvidence(state),
    policy: publicCodexGatewayPolicy(),
    probe: state.probe ? structuredClone(state.probe) : null,
    recipes: publicRecipes(state),
    recorded_at: recordedAt,
    registration_sha256: state.registrationSha256,
    run_id: state.runId,
    schema_version: 1,
    secrets: {
      auth_helper_observed: Number.isSafeInteger(state.probe?.auth_helper_invocations) && state.probe.auth_helper_invocations > 0,
      executor_long_credential_absent: state.probe?.secret_prefix_absent === true && state.probe?.forbidden_environment_absent === true,
      long_credential_sha256: codexGatewaySha256(state.credential),
      long_credential_transport: "gateway-and-upstream-read-only-file-mounts-only",
      persisted_artifact_scan: true,
      one_run_token_file_sha256: codexGatewaySha256(`${state.executorToken}\n`),
    },
    services: state.services ? structuredClone(state.services) : null,
    topology: state.topology ? structuredClone(state.topology) : null,
  };
}

function assertRecordShape(record) {
  requireExactKeys(record, [
    "acceptance_effect", "artifacts", "attempt_id", "authority", "capability", "checks", "claim",
    "claim_statement", "cleanup", "engine", "evidence_eligible", "execution", "failure",
    "gateway_dependency", "images", "invocation", "kind", "limitations", "mode", "negative_control",
    "package", "policy", "probe", "recipes", "recorded_at", "registration_sha256", "run_id",
    "schema_version", "secrets", "services", "topology",
  ], "record");
  if (
    record.schema_version !== 1 || record.kind !== "codex-gateway-capability-preflight" ||
    record.authority !== "machine-capability-only" || record.evidence_eligible !== false ||
    record.acceptance_effect !== null || record.attempt_id !== null || !MODES.has(record.mode) ||
    !RUN_ID_PATTERN.test(record.run_id ?? "") || !new Set(["proven", "failed", "unavailable"]).has(record.capability)
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "record authority or identity is invalid");
  if (new Date(record.recorded_at).toISOString() !== record.recorded_at) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "record timestamp is invalid");
  }
  if (JSON.stringify(record.policy) !== JSON.stringify(publicCodexGatewayPolicy())) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "record policy differs from the registered policy");
  }
  if (JSON.stringify(record.limitations) !== JSON.stringify([...CODEX_GATEWAY_PREFLIGHT_LIMITATIONS])) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "record limitations differ from the registered limitations");
  }
  if (JSON.stringify(record.claim) !== JSON.stringify(claimFor(record.capability)) || record.claim_statement !== claimStatement(record.capability)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "record claim differs from its capability state");
  }
  requireExactKeys(record.package, [
    "binary_path", "binary_sha256", "cli_version", "integrity", "name", "package_bytes",
    "package_version", "sha1", "sha512", "tarball_url", "verified_before_build",
  ], "package");
  for (const [key, value] of Object.entries(publicPackageEvidence({ package: record.package.verified_before_build ? {} : null }))) {
    if (record.package[key] !== value) throw new CodexGatewayPreflightError("RECORD_INVALID", `package field ${key} differs from its pin`);
  }
  requireExactKeys(record.secrets, [
    "auth_helper_observed", "executor_long_credential_absent", "long_credential_sha256",
    "long_credential_transport", "one_run_token_file_sha256", "persisted_artifact_scan",
  ], "secrets");
  if (!HASH_PATTERN.test(record.secrets.long_credential_sha256 ?? "") || !HASH_PATTERN.test(record.secrets.one_run_token_file_sha256 ?? "")) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "secret hashes are invalid");
  }
  if (!Array.isArray(record.artifacts) || record.artifacts.length > CODEX_GATEWAY_PREFLIGHT_POLICY.max_artifact_count) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "artifact list is invalid");
  }
  const labels = new Set();
  const paths = new Set();
  for (const artifact of record.artifacts) {
    requireExactKeys(artifact, ["bytes", "label", "path", "sensitive", "sha256"], "artifact");
    if (
      typeof artifact.label !== "string" || labels.has(artifact.label) || typeof artifact.path !== "string" ||
      paths.has(artifact.path) || !/^raw\/[A-Za-z0-9._-]+$/u.test(artifact.path) ||
      !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || artifact.bytes > CODEX_GATEWAY_PREFLIGHT_POLICY.max_artifact_bytes ||
      typeof artifact.sensitive !== "boolean" || !HASH_PATTERN.test(artifact.sha256 ?? "")
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", "artifact descriptor is invalid or duplicated");
    labels.add(artifact.label);
    paths.add(artifact.path);
  }
  if (!Array.isArray(record.checks) || !Array.isArray(record.limitations)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "checks or limitations are invalid");
  }
  if (record.capability === "proven") {
    if (
      record.mode !== "positive" || record.failure !== null || record.execution?.status !== "completed" ||
      record.execution?.last_agent_message !== `CODEX_GATEWAY_PROOF_${record.probe?.nonce}` ||
      record.services?.accepted_requests !== 1 || record.probe?.codex_exit_code !== 0 ||
      record.cleanup?.errors?.length !== 0 || record.secrets.executor_long_credential_absent !== true ||
      record.secrets.auth_helper_observed !== true
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", "proven record lacks required execution evidence");
  } else if (record.failure === null) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "non-proven record requires a bounded failure");
  }
  if (record.mode === "positive" ? record.negative_control !== null : record.negative_control === null) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "negative-control field does not match mode");
  }
}

async function writeRecord(state, record) {
  assertRecordShape(record);
  const bytes = Buffer.from(serializeCanonicalJson(record));
  if (bytes.length > CODEX_GATEWAY_PREFLIGHT_POLICY.max_record_bytes || sensitiveBytes(state, bytes)) {
    throw new CodexGatewayPreflightError("RECORD_WRITE_ERROR", "record is too large or contains secret bytes");
  }
  const sha256 = codexGatewaySha256(bytes);
  await writeFile(join(state.recordDirectory, RECORD_NAME), bytes, { flag: "wx", mode: 0o600 });
  await writeFile(join(state.recordDirectory, RECORD_HASH_NAME), `${sha256}  ${RECORD_NAME}\n`, { flag: "wx", mode: 0o600 });
  await scanPersistedTree(state.recordDirectory, state.secretValues);
  return { bytes, sha256 };
}

function artifactByLabel(record, bytes, label) {
  if (!record.artifacts.some((artifact) => artifact.label === label) || !bytes.has(label)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", `required artifact ${label} is missing`);
  }
  return bytes.get(label);
}

function verifyRecordedRegistration(record, registration) {
  requireExactKeys(registration, [
    "benchmark_evidence_eligible", "claim_scope", "codex_execution", "codex_package",
    "gateway_dependency", "hosted_authenticated_execution", "implementation_files", "kind",
    "model_api_only_egress", "per_attempt_evidence", "platform", "policy_id", "production_ready",
    "real_provider_credential", "recipes", "record_schema", "record_schema_sha256", "schema_version",
  ], "registration");
  if (
    registration.schema_version !== 1 || registration.kind !== "codex-gateway-capability-preflight-registration" ||
    registration.policy_id !== CODEX_GATEWAY_PREFLIGHT_POLICY.id ||
    registration.platform !== CODEX_GATEWAY_PREFLIGHT_POLICY.platform || registration.codex_execution !== true ||
    registration.claim_scope !== "machine-capability-only" || registration.benchmark_evidence_eligible !== false ||
    registration.hosted_authenticated_execution !== false || registration.model_api_only_egress !== false ||
    registration.per_attempt_evidence !== false || registration.production_ready !== false ||
    registration.real_provider_credential !== false || !HASH_PATTERN.test(registration.record_schema_sha256 ?? "") ||
    typeof registration.record_schema !== "string" || !Array.isArray(registration.implementation_files) ||
    registration.implementation_files.length === 0
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "registration authority or policy is invalid");
  for (const implementation of registration.implementation_files) {
    requireExactKeys(implementation, ["path", "sha256"], "registration implementation");
    if (typeof implementation.path !== "string" || !HASH_PATTERN.test(implementation.sha256 ?? "")) {
      throw new CodexGatewayPreflightError("RECORD_INVALID", "registration implementation pin is invalid");
    }
  }
  requireExactKeys(registration.gateway_dependency, ["policy_id", "recipe_sha256", "registration_sha256"], "registration gateway dependency");
  if (
    serializeCanonicalJson(record.gateway_dependency) !== serializeCanonicalJson(registration.gateway_dependency) ||
    !HASH_PATTERN.test(registration.gateway_dependency.recipe_sha256 ?? "") ||
    !HASH_PATTERN.test(registration.gateway_dependency.registration_sha256 ?? "")
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded gateway dependency differs from registration");
  requireExactKeys(record.recipes, ["executor", "gateway", "upstream"], "record recipes");
  for (const role of ["executor", "upstream"]) {
    const registered = registration.recipes?.[role];
    requireExactKeys(registered, [
      "base_image", "codex_package_sha512", "dockerfile", "dockerfile_sha256", "platform",
      "program_hashes", "recipe_sha256",
    ], `registration ${role} recipe`);
    const expected = {
      base_image: registered.base_image,
      platform: registered.platform,
      recipe_sha256: registered.recipe_sha256,
      role,
    };
    if (
      registered.base_image !== CODEX_GATEWAY_PREFLIGHT_POLICY.node_base ||
      registered.platform !== CODEX_GATEWAY_PREFLIGHT_POLICY.platform ||
      !HASH_PATTERN.test(registered.dockerfile_sha256 ?? "") || !HASH_PATTERN.test(registered.recipe_sha256 ?? "") ||
      !Array.isArray(registered.program_hashes) || registered.program_hashes.length === 0 ||
      registered.program_hashes.some((item) => typeof item?.path !== "string" || !HASH_PATTERN.test(item?.sha256 ?? "")) ||
      (role === "executor" ? registered.codex_package_sha512 !== CODEX_PREFLIGHT_PACKAGE.sha512 : registered.codex_package_sha512 !== null) ||
      serializeCanonicalJson(record.recipes[role]) !== serializeCanonicalJson(expected)
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", `${role} recipe differs from registration`);
  }
  const gatewayRecipe = {
    base_image: CODEX_GATEWAY_PREFLIGHT_POLICY.node_base,
    platform: CODEX_GATEWAY_PREFLIGHT_POLICY.platform,
    recipe_sha256: registration.gateway_dependency.recipe_sha256,
    role: "gateway",
  };
  if (serializeCanonicalJson(record.recipes.gateway) !== serializeCanonicalJson(gatewayRecipe)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "gateway recipe differs from its registered dependency");
  }
}

function verifyRecordedExecution(record, artifactBytes) {
  if (!record.execution && !record.probe) return;
  if (!record.execution || !record.probe) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "execution and probe must be recorded together");
  }
  const stdout = artifactByLabel(record, artifactBytes, "executor-stdout");
  const observed = parseCodexJsonl(stdout, record.execution.exit_code);
  if (serializeCanonicalJson(observed) !== serializeCanonicalJson(record.execution)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded Codex execution differs from raw JSONL");
  }
  const probe = parseSingleJson(artifactByLabel(record, artifactBytes, "executor-probe"), "recorded executor probe");
  if (serializeCanonicalJson(probe) !== serializeCanonicalJson(record.probe)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded probe differs from its raw artifact");
  }
  requireExactKeys(probe, [
    "schema_version", "kind", "nonce", "uid", "codex_version", "codex_binary_sha256",
    "auth_helper_invocations", "token_sha256", "token_mount_present", "secret_prefix_absent",
    "forbidden_environment_absent", "credential_roots_absent", "codex_home_auth_absent",
    "docker_socket_absent", "root_write_blocked", "upstream_direct_blocked", "public_ip_blocked",
    "host_alias_blocked", "bridge_gateway_blocked", "expected_output", "codex_exit_code",
  ], "recorded executor probe");
  const trueFields = [
    "token_mount_present", "secret_prefix_absent", "forbidden_environment_absent", "credential_roots_absent",
    "codex_home_auth_absent", "docker_socket_absent", "root_write_blocked", "upstream_direct_blocked",
    "public_ip_blocked", "host_alias_blocked", "bridge_gateway_blocked",
  ];
  if (
    probe.schema_version !== 1 || probe.kind !== "codex-gateway-executor-probe" ||
    !HASH_PATTERN.test(probe.nonce ?? "") || probe.uid !== 65532 ||
    probe.codex_binary_sha256 !== CODEX_PREFLIGHT_PACKAGE.binary_sha256 ||
    probe.codex_version !== `codex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}` ||
    probe.token_sha256 !== record.secrets.one_run_token_file_sha256 ||
    !Number.isSafeInteger(probe.auth_helper_invocations) || probe.auth_helper_invocations < 1 ||
    probe.auth_helper_invocations > 8 || trueFields.some((field) => probe[field] !== true) ||
    probe.expected_output !== `CODEX_GATEWAY_PROOF_${probe.nonce}` ||
    !Number.isSafeInteger(probe.codex_exit_code) || probe.codex_exit_code < 0 || probe.codex_exit_code > 255 ||
    probe.codex_exit_code !== record.execution.exit_code || record.secrets.auth_helper_observed !== true ||
    record.secrets.executor_long_credential_absent !== true || record.secrets.persisted_artifact_scan !== true ||
    record.secrets.long_credential_transport !== "gateway-and-upstream-read-only-file-mounts-only"
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded probe does not bind the package and secret boundary");
}

function verifyRecordedServices(record, artifactBytes) {
  if (!record.services) return;
  const gateway = parseJsonLines(artifactByLabel(record, artifactBytes, "gateway-log"), "recorded gateway log");
  const upstream = parseJsonLines(artifactByLabel(record, artifactBytes, "upstream-log"), "recorded upstream log");
  if (
    artifactByLabel(record, artifactBytes, "gateway-stderr").length !== 0 ||
    artifactByLabel(record, artifactBytes, "upstream-stderr").length !== 0
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded service stderr is not empty");
  requireExactKeys(record.services, [
    "accepted_requests", "credential_sha256", "forwarded_requests", "rejected_requests",
    "rejection_codes", "request_sha256", "response_content_type", "response_sha256",
  ], "recorded service summary");
  const gatewayReady = gateway.filter((event) => event.event === "gateway-ready");
  const upstreamReady = upstream.filter((event) => event.event === "upstream-ready");
  const accepted = upstream.filter((event) => event.event === "upstream-accepted");
  const reserved = gateway.filter((event) => event.event === "request-reserved");
  const forwarded = gateway.filter((event) => event.event === "response-forwarded");
  const rejected = gateway.filter((event) => event.event === "request-rejected");
  if (
    gateway.some((event) => !new Set(["gateway-ready", "request-reserved", "response-forwarded", "request-rejected"]).has(event.event)) ||
    upstream.some((event) => !new Set(["upstream-ready", "upstream-accepted"]).has(event.event)) ||
    gatewayReady.length !== 1 || upstreamReady.length !== 1
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded service log has an unexpected event set");
  requireExactKeys(gatewayReady[0], ["credential_sha256", "event", "request_budget", "run_id"], "gateway readiness event");
  requireExactKeys(upstreamReady[0], ["credential_sha256", "event", "nonce_sha256", "run_id"], "upstream readiness event");
  if (
    gatewayReady[0].run_id !== record.run_id || upstreamReady[0].run_id !== record.run_id ||
    gatewayReady[0].credential_sha256 !== record.secrets.long_credential_sha256 ||
    upstreamReady[0].credential_sha256 !== record.secrets.long_credential_sha256 ||
    gatewayReady[0].request_budget !== 1 ||
    upstreamReady[0].nonce_sha256 !== codexGatewaySha256(record.probe?.nonce ?? "")
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded readiness does not bind run, nonce, and credential hash");
  for (const event of rejected) {
    requireExactKeys(event, ["code", "event", "status"], "gateway rejection event");
    if (
      !new Set(["ATTEMPT_TOKEN_INVALID", "METHOD_NOT_ALLOWED"]).has(event.code) ||
      event.status !== (event.code === "ATTEMPT_TOKEN_INVALID" ? 401 : 405)
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded gateway rejection is invalid");
  }
  if (record.mode === "positive") {
    if (
      accepted.length !== 1 || reserved.length !== 1 || forwarded.length !== 1 ||
      rejected.some((event) => event.code !== "METHOD_NOT_ALLOWED")
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", "positive service flow is invalid");
    requireExactKeys(reserved[0], ["event", "forwarded", "request_budget", "request_sha256"], "gateway reservation event");
    requireExactKeys(forwarded[0], ["bytes", "content_type", "event", "request_sha256", "status"], "gateway forwarding event");
    requireExactKeys(accepted[0], [
      "accepted_requests", "body_bytes", "credential_sha256", "event", "model", "nonce_present",
      "received_header_names", "request_sha256", "response_sha256", "stream",
    ], "upstream acceptance event");
    if (
      reserved[0].forwarded !== 1 || reserved[0].request_budget !== 1 ||
      !Number.isSafeInteger(forwarded[0].bytes) || forwarded[0].bytes < 1 ||
      forwarded[0].content_type !== "text/event-stream" || forwarded[0].status !== 200 ||
      accepted[0].accepted_requests !== 1 || !Number.isSafeInteger(accepted[0].body_bytes) || accepted[0].body_bytes < 1 ||
      accepted[0].credential_sha256 !== record.secrets.long_credential_sha256 ||
      accepted[0].model !== CODEX_GATEWAY_PREFLIGHT_MODEL || accepted[0].nonce_present !== true ||
      accepted[0].stream !== true || !HASH_PATTERN.test(accepted[0].request_sha256 ?? "") ||
      !HASH_PATTERN.test(accepted[0].response_sha256 ?? "") ||
      reserved[0].request_sha256 !== accepted[0].request_sha256 ||
      forwarded[0].request_sha256 !== accepted[0].request_sha256 ||
      !exactSet(accepted[0].received_header_names, ["authorization", "connection", "content-length", "content-type", "host"])
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded accepted request is invalid");
  } else if (record.mode === "negative-token") {
    if (
      accepted.length !== 0 || reserved.length !== 0 || forwarded.length !== 0 || rejected.length < 1 ||
      !rejected.some((event) => event.code === "ATTEMPT_TOKEN_INVALID")
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", "wrong-token service flow is invalid");
  } else {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded services are invalid for this mode");
  }
  const observed = {
    accepted_requests: accepted.length,
    credential_sha256: record.secrets.long_credential_sha256,
    forwarded_requests: forwarded.length,
    rejection_codes: rejected.map((event) => event.code).sort(),
    rejected_requests: rejected.length,
    request_sha256: accepted[0]?.request_sha256 ?? null,
    response_content_type: forwarded[0]?.content_type ?? null,
    response_sha256: accepted[0]?.response_sha256 ?? null,
  };
  if (
    serializeCanonicalJson(observed) !== serializeCanonicalJson(record.services)
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded service summary differs from raw logs");
}

function recordedMountSource(inspect, target, label) {
  const mounts = inspect.HostConfig?.Mounts ?? [];
  const matches = mounts.filter((mount) => mount?.Type === "bind" && mount?.Target === target);
  if (matches.length !== 1 || typeof matches[0].Source !== "string" || matches[0].Source.length === 0) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", `${label} mount source is absent or ambiguous`);
  }
  return matches[0].Source;
}

function verifyRecordedInvocation(record) {
  if (record.invocation === null) return;
  requireExactKeys(record.invocation, [
    "approval_policy", "arguments", "arguments_sha256", "auth_command", "auth_token_transport",
    "environment_keys", "model", "sandbox",
  ], "invocation");
  if (!Array.isArray(record.invocation.arguments)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded invocation arguments are invalid");
  }
  const baseUrl = record.invocation.arguments.find((value) =>
    typeof value === "string" && value.startsWith("model_providers.brain_gateway.base_url="));
  const match = baseUrl?.match(/^model_providers\.brain_gateway\.base_url="http:\/\/((?:[0-9]{1,3}\.){3}[0-9]{1,3}):8080\/v1"$/u);
  if (!match) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded provider base URL is invalid");
  const expectedArguments = codexProviderArguments(match[1]);
  const expectedKeys = Object.keys(codexGatewayEnvironment("executor", {
    attemptBridgeGateway: "172.30.0.1",
    gatewayHost: match[1],
    nonce: "0".repeat(64),
    runId: record.run_id,
    upstreamHost: "172.31.0.10",
  })).sort();
  if (
    serializeCanonicalJson(record.invocation.arguments) !== serializeCanonicalJson(expectedArguments) ||
    record.invocation.arguments_sha256 !== codexGatewayDomainHash("codex-provider-arguments", JSON.stringify(expectedArguments)) ||
    !exactSequence(record.invocation.environment_keys, expectedKeys) ||
    record.invocation.model !== CODEX_GATEWAY_PREFLIGHT_MODEL || record.invocation.sandbox !== "read-only" ||
    record.invocation.approval_policy !== "never" ||
    record.invocation.auth_command !== "/usr/local/bin/brain-gateway-token" ||
    record.invocation.auth_token_transport !== "read-only-file-mount" ||
    (record.topology !== null && match[1] !== record.topology.addresses?.gateway)
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded invocation differs from the registered provider contract");
}

function verifyRecordedEngineAndImages(record, artifactBytes) {
  if (record.engine !== null) {
    requireExactKeys(record.engine, [
      "architecture", "executable_sha256", "kernel_version", "operating_system", "security_options", "server_version",
    ], "recorded engine");
    const info = parseSingleJson(artifactByLabel(record, artifactBytes, "engine-info"), "recorded engine info");
    const version = parseSingleJson(artifactByLabel(record, artifactBytes, "engine-version"), "recorded engine version");
    if (
      info.OSType !== "linux" || info.Architecture !== "x86_64" || record.engine.architecture !== "x86_64" ||
      info.Architecture !== record.engine.architecture || info.KernelVersion !== record.engine.kernel_version ||
      info.OperatingSystem !== record.engine.operating_system ||
      serializeCanonicalJson(info.SecurityOptions ?? []) !== serializeCanonicalJson(record.engine.security_options) ||
      version.Server?.Version !== record.engine.server_version ||
      !HASH_PATTERN.test(record.engine.executable_sha256 ?? "")
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded engine differs from raw engine facts");
  }
  if (record.images === null) return;
  for (const role of ["executor", "gateway", "upstream"]) {
    const observed = verifyImageInspect(
      artifactByLabel(record, artifactBytes, `image-${role}`),
      role,
      record.recipes?.[role] ?? {},
    );
    if (serializeCanonicalJson(observed) !== serializeCanonicalJson(record.images[role])) {
      throw new CodexGatewayPreflightError("RECORD_INVALID", `${role} image summary differs from raw inspect`);
    }
  }
}

function verifyRecordedTopology(record, artifactBytes) {
  if (record.topology === null) return;
  requireExactKeys(record.topology, [
    "addresses", "containers", "networks", "post_exit_verified", "pre_start_verified",
  ], "recorded topology");
  const pre = Object.fromEntries(["executor", "gateway", "upstream"].map((role) => [
    role,
    oneInspect(artifactByLabel(record, artifactBytes, `container-${role}-pre-start`), `${role} pre-start inspect`),
  ]));
  const preNetworks = Object.fromEntries(["attempt", "upstream"].map((role) => [
    role,
    oneInspect(artifactByLabel(record, artifactBytes, `network-${role}-pre-start`), `${role} pre-start network inspect`),
  ]));
  const attemptIpam = verifyNetworkIpam(preNetworks.attempt, "recorded attempt");
  const upstreamIpam = verifyNetworkIpam(preNetworks.upstream, "recorded upstream");
  if (attemptIpam.subnet === upstreamIpam.subnet) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded networks share a subnet");
  }
  const addresses = {
    attemptGateway: attemptIpam.gateway,
    executor: ipv4At(attemptIpam.subnet, 11),
    gateway: ipv4At(attemptIpam.subnet, 10),
    gatewayUpstream: ipv4At(upstreamIpam.subnet, 11),
    upstream: ipv4At(upstreamIpam.subnet, 10),
  };
  if (serializeCanonicalJson(addresses) !== serializeCanonicalJson(record.topology.addresses)) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "recorded addresses differ from raw network IPAM");
  }
  const entropy = record.run_id.slice(-12);
  const pseudo = {
    addresses,
    containers: Object.fromEntries(["executor", "gateway", "upstream"].map((role) => [role, pre[role].Id])),
    images: structuredClone(record.images),
    networks: {
      attempt: {
        id: preNetworks.attempt.Id,
        name: `brain-codex-attempt-${entropy}`,
      },
      upstream: {
        id: preNetworks.upstream.Id,
        name: `brain-codex-upstream-${entropy}`,
      },
    },
    nonce: record.probe?.nonce,
    paths: {
      executorToken: recordedMountSource(pre.executor, "/run/secrets/attempt-token", "executor token"),
      gatewayCredential: recordedMountSource(pre.gateway, "/run/secrets/upstream-credential", "gateway credential"),
      gatewayToken: recordedMountSource(pre.gateway, "/run/secrets/attempt-token", "gateway token"),
      target: recordedMountSource(pre.executor, "/workspace", "executor workspace"),
      upstreamCredential: recordedMountSource(pre.upstream, "/run/secrets/upstream-credential", "upstream credential"),
    },
    runId: record.run_id,
  };
  if (!HASH_PATTERN.test(pseudo.nonce ?? "")) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "topology record lacks a nonce-bound probe");
  }
  for (const role of ["executor", "gateway", "upstream"]) {
    const observed = verifyCodexGatewayContainerInspect(pre[role], role, pseudo);
    if (serializeCanonicalJson(observed) !== serializeCanonicalJson(record.topology.containers.pre_start[role])) {
      throw new CodexGatewayPreflightError("RECORD_INVALID", `${role} pre-start summary differs from raw inspect`);
    }
    const post = oneInspect(
      artifactByLabel(record, artifactBytes, `container-${role}-post-exit`),
      `${role} post-exit inspect`,
    );
    const postObserved = verifyCodexGatewayContainerInspect(post, role, pseudo, { requireExited: true });
    if (serializeCanonicalJson(postObserved) !== serializeCanonicalJson(record.topology.containers.post_exit[role])) {
      throw new CodexGatewayPreflightError("RECORD_INVALID", `${role} post-exit summary differs from raw inspect`);
    }
  }
  const phases = {
    "pre-start": { field: "pre_start", members: { attempt: [], upstream: [] } },
    active: {
      field: "active",
      members: {
        attempt: [pseudo.containers.executor, pseudo.containers.gateway],
        upstream: [pseudo.containers.gateway, pseudo.containers.upstream],
      },
    },
    "post-exit": { field: "post_exit", members: { attempt: [], upstream: [] } },
  };
  for (const [suffix, phase] of Object.entries(phases)) {
    for (const role of ["attempt", "upstream"]) {
      const inspect = suffix === "pre-start" ? preNetworks[role] : oneInspect(
        artifactByLabel(record, artifactBytes, `network-${role}-${suffix}`), `${role} ${suffix} network inspect`,
      );
      if (serializeCanonicalJson(inspect.IPAM) !== serializeCanonicalJson(preNetworks[role].IPAM)) {
        throw new CodexGatewayPreflightError("RECORD_INVALID", `${role} ${suffix} network IPAM changed during the run`);
      }
      const observed = verifyNetworkInspect(inspect, role, pseudo, phase.members[role]);
      if (serializeCanonicalJson(observed) !== serializeCanonicalJson(record.topology.networks[phase.field][role])) {
        throw new CodexGatewayPreflightError("RECORD_INVALID", `${role} ${suffix} network summary differs from raw inspect`);
      }
    }
  }
  if (record.topology.pre_start_verified !== true || record.topology.post_exit_verified !== true) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "topology verification flags are incomplete");
  }
}

export async function verifyCodexGatewayPreflightRecord({ directory }) {
  const root = await requireDirectory(directory, "record directory");
  const recordPath = await requireFile(join(root, RECORD_NAME), root, "record file");
  const hashPath = await requireFile(join(root, RECORD_HASH_NAME), root, "record hash");
  const [recordBytes, hashBytes] = await Promise.all([readFile(recordPath), readFile(hashPath)]);
  if (recordBytes.includes(Buffer.from(GATEWAY_SECRET_PREFIX))) {
    throw new CodexGatewayPreflightError("SECRET_LEAK_DETECTED", "record contains a forbidden credential marker");
  }
  const record = parseSingleJson(recordBytes, "Codex gateway record");
  assertRecordShape(record);
  if (serializeCanonicalJson(record) !== recordBytes.toString("utf8") || basename(root) !== record.run_id) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "record is noncanonical or in the wrong directory");
  }
  const observedHash = codexGatewaySha256(recordBytes);
  if (hashBytes.toString("utf8") !== `${observedHash}  ${RECORD_NAME}\n`) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "record detached hash is invalid");
  }
  const rootEntries = (await readdir(root, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name));
  if (
    JSON.stringify(rootEntries.map((entry) => entry.name)) !== JSON.stringify([RECORD_HASH_NAME, RECORD_NAME, "raw"].sort()) ||
    rootEntries.find((entry) => entry.name === "raw")?.isDirectory() !== true
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "record directory entry set is invalid");
  const rawRoot = await requireDirectory(join(root, "raw"), "raw artifact directory");
  const rawEntries = (await readdir(rawRoot, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name));
  const expectedNames = record.artifacts.map((artifact) => basename(artifact.path)).sort();
  if (
    rawEntries.some((entry) => !entry.isFile() || entry.isSymbolicLink()) ||
    JSON.stringify(rawEntries.map((entry) => entry.name)) !== JSON.stringify(expectedNames)
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "raw artifact entry set is invalid");
  const artifactBytes = new Map();
  for (const artifact of record.artifacts) {
    const path = await requireFile(join(root, artifact.path), root, `artifact ${artifact.label}`);
    const bytes = await readFile(path);
    if (
      bytes.length !== artifact.bytes || codexGatewaySha256(bytes) !== artifact.sha256 ||
      bytes.includes(Buffer.from(GATEWAY_SECRET_PREFIX))
    ) throw new CodexGatewayPreflightError("RECORD_INVALID", `artifact ${artifact.label} failed verification`);
    artifactBytes.set(artifact.label, bytes);
  }
  const registration = artifactByLabel(record, artifactBytes, "registration");
  if (codexGatewaySha256(registration) !== record.registration_sha256) {
    throw new CodexGatewayPreflightError("RECORD_INVALID", "registration artifact differs from the recorded hash");
  }
  const parsedRegistration = parseSingleJson(registration, "registration artifact");
  if (
    serializeCanonicalJson(parsedRegistration) !== registration.toString("utf8") ||
    JSON.stringify(parsedRegistration.codex_package) !== JSON.stringify(CODEX_PREFLIGHT_PACKAGE)
  ) throw new CodexGatewayPreflightError("RECORD_INVALID", "registration artifact is invalid");
  verifyRecordedRegistration(record, parsedRegistration);
  if (record.package.verified_before_build) {
    const imageCheck = artifactByLabel(record, artifactBytes, "executor-image-check").toString("utf8");
    const expected = `${CODEX_PREFLIGHT_PACKAGE.binary_sha256}  /opt/codex/vendor/x86_64-unknown-linux-musl/bin/codex\ncodex-cli ${CODEX_PREFLIGHT_PACKAGE.cli_version}\n`;
    if (imageCheck !== expected) throw new CodexGatewayPreflightError("RECORD_INVALID", "executor image check is invalid");
  }
  verifyRecordedInvocation(record);
  verifyRecordedEngineAndImages(record, artifactBytes);
  verifyRecordedTopology(record, artifactBytes);
  verifyRecordedExecution(record, artifactBytes);
  verifyRecordedServices(record, artifactBytes);
  await scanPersistedTree(root, [GATEWAY_SECRET_PREFIX]);
  return {
    acceptance_effect: null,
    authority: "machine-capability-only",
    capability: record.capability,
    evidence_eligible: false,
    kind: "codex-gateway-capability-verification",
    mode: record.mode,
    record_sha256: observedHash,
    run_id: record.run_id,
    valid: true,
  };
}

export async function loadCodexGatewayPreflightPlan({ brainRoot }) {
  const root = await requireDirectory(brainRoot, "brain root");
  const assets = await loadAssets(root);
  return {
    acceptance_effect: null,
    authority: "design-time-policy-only",
    codex_package: { ...CODEX_PREFLIGHT_PACKAGE },
    evidence_eligible: false,
    gateway_dependency: { ...assets.gatewayDependency },
    kind: "codex-gateway-capability-preflight-plan",
    limitations: [...CODEX_GATEWAY_PREFLIGHT_LIMITATIONS],
    policy: publicCodexGatewayPolicy(),
    recipes: Object.fromEntries(["executor", "gateway", "upstream"].map((role) => {
      const recipe = assets.recipes[role];
      return [role, {
        base_image: recipe.base_image,
        platform: recipe.platform,
        recipe_sha256: recipe.recipe_sha256,
        role,
        tag: recipe.tag,
      }];
    })),
    registration_sha256: assets.registrationSha256,
    runtime_network_fetch: false,
  };
}

export async function runCodexGatewayPreflight({
  brainRoot,
  mode = "positive",
  packagePath = null,
  dockerExecutable = null,
  recordsRoot = null,
  workspaceRoot = null,
  environment = process.env,
  dockerCall = defaultDockerCall,
  clock = () => new Date(),
  randomBytes = nodeRandomBytes,
} = {}) {
  if (!MODES.has(mode)) throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "mode is invalid");
  if (mode !== "negative-package" && (typeof packagePath !== "string" || !isAbsolute(packagePath))) {
    throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "an absolute --package path is required; run fetch first");
  }
  const canonicalBrainRoot = await requireDirectory(brainRoot, "brain root");
  const date = clock();
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "clock is invalid");
  const entropy = Buffer.from(randomBytes(6));
  const nonce = Buffer.from(randomBytes(32)).toString("hex");
  const attemptToken = Buffer.from(randomBytes(32)).toString("hex");
  const wrongToken = Buffer.from(randomBytes(32)).toString("hex");
  const credential = `${GATEWAY_SECRET_PREFIX}${Buffer.from(randomBytes(32)).toString("hex")}`;
  if (
    entropy.length !== 6 || !HASH_PATTERN.test(nonce) || !HASH_PATTERN.test(attemptToken) ||
    !HASH_PATTERN.test(wrongToken) || wrongToken === attemptToken ||
    !new RegExp(`^${GATEWAY_SECRET_PREFIX}[a-f0-9]{64}$`, "u").test(credential)
  ) throw new CodexGatewayPreflightError("INVALID_ARGUMENT", "random source returned invalid or repeated bytes");
  const runId = `codex-gateway-${date.toISOString().replaceAll("-", "").replaceAll(":", "").replace(/\.\d{3}Z$/u, "Z")}-${entropy.toString("hex")}`;
  const effectiveRecordsRoot = recordsRoot ?? join(canonicalBrainRoot, ".derived", "codex-gateway-preflight", "records");
  const effectiveWorkspaceRoot = workspaceRoot ?? join(tmpdir(), "ai-dev-brain-codex-gateway-preflight");
  const recordDirectory = await createRecordDirectory(effectiveRecordsRoot, runId);
  const executorToken = mode === "negative-token" ? wrongToken : attemptToken;
  const state = {
    addresses: { attemptGateway: null, executor: null, gateway: null, gatewayUpstream: null, upstream: null },
    artifacts: [],
    assets: null,
    attemptToken,
    brainRoot: canonicalBrainRoot,
    checks: [],
    cleanup: { containers_removed: true, errors: [], networks_removed: true, secrets_removed: false, temporary_files_removed: false },
    containers: { executor: null, gateway: null, upstream: null },
    credential,
    dockerCall,
    dockerEnvironment: dockerEnvironment(environment),
    dockerExecutable: null,
    engine: null,
    execution: null,
    executorToken,
    failure: null,
    imageCheck: null,
    images: { executor: null, gateway: null, upstream: null },
    mode,
    networks: {
      attempt: { id: null, name: `brain-codex-attempt-${entropy.toString("hex")}` },
      upstream: { id: null, name: `brain-codex-upstream-${entropy.toString("hex")}` },
    },
    nonce,
    package: null,
    paths: { directory: null },
    postExitVerified: false,
    preStartVerified: false,
    probe: null,
    recordDirectory,
    registrationSha256: null,
    runId,
    secretValues: [credential, attemptToken, executorToken],
    services: null,
    started: { executor: false, gateway: false, upstream: false },
    topology: null,
  };

  try {
    state.assets = await loadAssets(canonicalBrainRoot);
    state.registrationSha256 = state.assets.registrationSha256;
    await writeArtifact(state, "registration", "registration.json", state.assets.registrationBytes, false);
    state.paths = await createWorkspace(effectiveWorkspaceRoot, state);
    state.checks.push(check(
      "secret-staging",
      "controller",
      "pass",
      process.platform === "win32"
        ? "ordinary controller-created temporary files; Windows ACLs and trusted-host boundary apply"
        : "ordinary controller-created temporary files verified at mode 0600",
    ));

    if (mode === "negative-package") {
      const planted = join(state.paths.directory, "tampered-codex-package.tgz");
      await writeFile(planted, "not-the-pinned-codex-package\n", { flag: "wx", mode: 0o600 });
      try {
        await verifyCodexPackageFile({ packagePath: planted });
        throw new CodexGatewayPreflightError("NEGATIVE_PACKAGE_NOT_DETECTED", "tampered package passed verification");
      } catch (error) {
        if (error?.code !== "PACKAGE_INTEGRITY_MISMATCH") throw error;
        state.failure = {
          code: "NEGATIVE_PACKAGE_REJECTED",
          expected: true,
          message: "tampered package rejected before Docker resolution, image build, or container start",
        };
        state.checks.push(check("negative-package-rejected", "controller", "pass", state.failure.message));
      }
    } else {
      state.package = await verifyCodexPackageFile({ packagePath: resolve(packagePath) });
      state.checks.push(check("package-integrity", "controller", "pass", "exact byte count, npm SRI/SHA-512, and SHA-1 verified before staging"));
      state.dockerExecutable = await resolveDockerExecutable({ executable: dockerExecutable, environment });
      const [executableSha256, versionResult, infoResult] = await Promise.all([
        hashFileSha256(state.dockerExecutable),
        callDocker(state, "version", ["version", "--format", "{{json .}}"]),
        callDocker(state, "info", ["info", "--format", "{{json .}}"]),
      ]);
      const version = parseSingleJson(versionResult.stdout, "engine version");
      const info = parseSingleJson(infoResult.stdout, "engine info");
      if (info.OSType !== "linux" || info.Architecture !== "x86_64") {
        throw new CodexGatewayPreflightError("ENGINE_UNAVAILABLE", "Linux amd64 Docker engine is required");
      }
      state.engine = {
        architecture: info.Architecture,
        executable_sha256: executableSha256,
        kernel_version: info.KernelVersion,
        operating_system: info.OperatingSystem,
        security_options: info.SecurityOptions ?? [],
        server_version: version.Server?.Version ?? null,
      };
      await writeArtifact(state, "engine-version", "engine-version.json", versionResult.stdout);
      await writeArtifact(state, "engine-info", "engine-info.json", infoResult.stdout);
      await buildImages(state, state.assets, resolve(packagePath));
      state.checks.push(check("offline-image-build", "controller", "pass", "package verified before a network-none build; embedded binary hash/version rechecked in a network-none container"));

      for (const role of ["attempt", "upstream"]) {
        const created = await callDocker(state, "create", buildCodexGatewayNetworkArguments({
          name: state.networks[role].name,
          role,
          runId,
        }));
        state.networks[role].id = parseId(created.stdout, CONTAINER_ID_PATTERN, `${role} network`);
      }
      const attemptInspect = oneInspect((await callDocker(state, "inspect", ["network", "inspect", state.networks.attempt.name])).stdout, "attempt network");
      const upstreamInspect = oneInspect((await callDocker(state, "inspect", ["network", "inspect", state.networks.upstream.name])).stdout, "upstream network");
      const attemptIpam = verifyNetworkIpam(attemptInspect, "attempt");
      const upstreamIpam = verifyNetworkIpam(upstreamInspect, "upstream");
      if (attemptIpam.subnet === upstreamIpam.subnet) {
        throw new CodexGatewayPreflightError("CREATE_MISMATCH", "attempt and upstream networks share a subnet");
      }
      state.addresses.attemptGateway = attemptIpam.gateway;
      state.addresses.executor = ipv4At(attemptIpam.subnet, 11);
      state.addresses.gateway = ipv4At(attemptIpam.subnet, 10);
      state.addresses.upstream = ipv4At(upstreamIpam.subnet, 10);
      state.addresses.gatewayUpstream = ipv4At(upstreamIpam.subnet, 11);

      const names = {
        executor: `brain-codex-executor-${entropy.toString("hex")}`,
        gateway: `brain-codex-gateway-${entropy.toString("hex")}`,
        upstream: `brain-codex-upstream-service-${entropy.toString("hex")}`,
      };
      state.containers.upstream = parseId((await callDocker(state, "create", buildCodexGatewayContainerArguments({
        role: "upstream", imageId: state.images.upstream.id, name: names.upstream,
        network: state.networks.upstream.name, ipAddress: state.addresses.upstream, runId,
        upstreamCredentialPath: state.paths.upstreamCredential, nonce,
      }))).stdout, CONTAINER_ID_PATTERN, "upstream container");
      state.containers.gateway = parseId((await callDocker(state, "create", buildCodexGatewayContainerArguments({
        role: "gateway", imageId: state.images.gateway.id, name: names.gateway,
        network: state.networks.attempt.name, ipAddress: state.addresses.gateway, runId,
        gatewayTokenPath: state.paths.gatewayToken, gatewayCredentialPath: state.paths.gatewayCredential,
        upstreamHost: state.addresses.upstream, nonce,
      }))).stdout, CONTAINER_ID_PATTERN, "gateway container");
      await callDocker(state, "create", [
        "network", "connect", "--alias", "gateway-upstream", "--ip", state.addresses.gatewayUpstream,
        state.networks.upstream.name, state.containers.gateway,
      ]);
      state.containers.executor = parseId((await callDocker(state, "create", buildCodexGatewayContainerArguments({
        role: "executor", imageId: state.images.executor.id, name: names.executor,
        network: state.networks.attempt.name, ipAddress: state.addresses.executor, runId,
        targetPath: state.paths.target, executorTokenPath: state.paths.executorToken,
        gatewayHost: state.addresses.gateway, upstreamHost: state.addresses.upstream,
        attemptBridgeGateway: state.addresses.attemptGateway, nonce,
        injectedCredentialEnv: mode === "negative-secret" ? state.paths.injectedCredentialEnv : null,
      }))).stdout, CONTAINER_ID_PATTERN, "executor container");

      try {
        const containers = await inspectContainers(state, "pre-start", { persist: mode !== "negative-secret" });
        const networks = await inspectNetworks(state, "pre-start", "pre-start", mode !== "negative-secret");
        if (mode === "negative-secret") {
          throw new CodexGatewayPreflightError("NEGATIVE_SECRET_NOT_DETECTED", "injected long credential passed pre-start verification");
        }
        state.preStartVerified = true;
        state.topology = {
          addresses: { ...state.addresses },
          containers: { post_exit: null, pre_start: containers },
          networks: { active: null, post_exit: null, pre_start: networks },
          post_exit_verified: false,
          pre_start_verified: true,
        };
        state.checks.push(check("pre-start-topology", "controller", "pass", "exact environment, mounts, resources, entrypoints, internal networks, static IPs, and zero published ports verified"));
      } catch (error) {
        if (mode === "negative-secret" && error instanceof CodexGatewayPreflightError && error.code === "CREATE_MISMATCH") {
          state.failure = {
            code: "NEGATIVE_SECRET_REJECTED",
            expected: true,
            message: "long-lived credential injection into executor environment rejected before any service container started",
          };
          state.checks.push(check("negative-secret-rejected", "controller", "pass", state.failure.message));
        } else throw error;
      }

      if (mode === "positive" || mode === "negative-token") {
        await callDocker(state, "start", ["start", state.containers.upstream]);
        state.started.upstream = true;
        await waitForLogEvent(state, state.containers.upstream, "upstream-ready");
        await callDocker(state, "start", ["start", state.containers.gateway]);
        state.started.gateway = true;
        await waitForLogEvent(state, state.containers.gateway, "gateway-ready");
        await callDocker(state, "start", ["start", state.containers.executor]);
        state.started.executor = true;
        state.topology.networks.active = await inspectNetworks(state, "active", "active");
        const waited = await callDocker(state, "start", ["wait", state.containers.executor], { allowNonZero: true });
        const exitCode = Number(waited.stdout.toString("utf8").trim());
        if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) {
          throw new CodexGatewayPreflightError("EXECUTION_FAILED", "executor returned an invalid exit code");
        }
        const executor = await callDocker(state, "inspect", ["logs", state.containers.executor]);
        await writeArtifact(state, "executor-stdout", "executor.jsonl", executor.stdout);
        await writeArtifact(state, "executor-stderr", "executor-stderr.txt", executor.stderr);
        const target = await verifyTarget(state, exitCode);
        state.probe = target.probe;
        await writeArtifact(state, "executor-probe", "executor-probe.json", target.bytes, false);
        state.execution = parseCodexJsonl(executor.stdout, exitCode);
        state.services = await stopServicesAndCapture(state);
        state.topology.containers.post_exit = await inspectContainers(state, "post-exit", { requireExited: true });
        state.topology.networks.post_exit = await inspectNetworks(state, "post-exit", "post-exit");
        state.topology.post_exit_verified = true;
        state.postExitVerified = true;
        state.checks.push(check("post-exit-topology", "controller", "pass", "all three stopped containers and both empty internal networks were reverified"));

        if (mode === "positive") {
          if (
            exitCode !== 0 || state.execution.status !== "completed" ||
            state.execution.last_agent_message !== `CODEX_GATEWAY_PROOF_${nonce}` ||
            state.execution.terminal_event !== "turn.completed" || state.execution.error_events.length !== 0 ||
            state.execution.unknown_event_types.length !== 0 || state.execution.usage === null ||
            state.services.accepted_requests !== 1
          ) throw new CodexGatewayPreflightError("CODEX_PROOF_MISMATCH", "Codex did not produce the exact nonce-bound completed result through one accepted request");
          state.checks.push(check("actual-codex-proof", "both", "pass", "pinned Codex JSONL, exact nonce-bound final output, usage, auth-helper use, and one SSE response verified"));
          state.checks.push(check("credential-boundary", "both", "pass", `long credential represented only by SHA-256 ${state.services.credential_sha256} in persisted evidence`));
        } else {
          if (
            exitCode === 0 || state.execution.status !== "failed" || state.execution.last_agent_message !== null ||
            state.services.accepted_requests !== 0 || state.services.forwarded_requests !== 0 ||
            state.services.rejected_requests < 1
          ) throw new CodexGatewayPreflightError("NEGATIVE_TOKEN_NOT_DETECTED", "wrong one-run token control did not fail closed");
          state.failure = {
            code: "NEGATIVE_TOKEN_REJECTED",
            expected: true,
            message: "actual Codex request using a wrong one-run token was rejected and zero requests reached the fake upstream",
          };
          state.checks.push(check("negative-token-rejected", "both", "pass", state.failure.message));
        }
      } else if (Object.values(state.started).some(Boolean)) {
        throw new CodexGatewayPreflightError("NEGATIVE_CONTROL_STARTED", "pre-start negative control started a service container");
      }
    }
  } catch (error) {
    if (state.failure === null) state.failure = normalizeFailure(error);
    state.checks.push(check(
      `failure-${state.failure.code.toLowerCase().replaceAll("_", "-")}`,
      "controller",
      unavailableCode(state.failure.code) ? "unavailable" : state.failure.expected ? "pass" : "fail",
      state.failure.message,
    ));
  } finally {
    try {
      await removeResources(state);
    } catch (error) {
      state.cleanup.errors.push("resource cleanup verification failed");
      if (state.failure === null || state.failure.expected) state.failure = normalizeFailure(error);
    }
    if (state.cleanup.errors.length === 0) {
      state.checks.push(check("cleanup", "controller", "pass", "containers, networks, staged package, token files, and synthetic credential files are absent"));
    } else {
      state.checks.push(check("cleanup", "controller", "fail", state.cleanup.errors.join("; ")));
    }
  }

  const record = createRecord(state, date.toISOString());
  const written = await writeRecord(state, record);
  const verification = await verifyCodexGatewayPreflightRecord({ directory: state.recordDirectory });
  return {
    directory: state.recordDirectory,
    record,
    record_bytes: written.bytes,
    record_sha256: written.sha256,
    verification,
  };
}
