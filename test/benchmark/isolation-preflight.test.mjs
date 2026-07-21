import { deepEqual, equal, match, ok, rejects } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { serializeCanonicalJson } from "../../src/benchmark/evidence-bundle.mjs";
import {
  buildPreflightPlan,
  loadPreflightPlan,
  runIsolationPreflight,
  verifyPreflightRecord,
} from "../../src/benchmark/isolation-preflight.mjs";
import {
  buildCreateArguments,
  computeRecipe,
  parseProbeSelfReport,
  PREFLIGHT_POLICY,
  PreflightError,
  redactCreateArguments,
  verifyContainerInspect,
  verifyImageInspect,
} from "../../src/benchmark/isolation-preflight-policy.mjs";
import {
  parsePreflightArguments,
  runPreflightCli,
} from "../../src/benchmark/isolation-preflight-cli.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const imageId = `sha256:${"1".repeat(64)}`;
const baseImageId = `sha256:${"2".repeat(64)}`;
const containerId = "3".repeat(64);
const fixedDate = new Date("2026-07-19T17:00:00.000Z");

function processResult(stdout = "", stderr = "", exitCode = 0) {
  return {
    exit_code: exitCode,
    signal: null,
    stderr: Buffer.from(stderr),
    stdout: Buffer.from(stdout),
  };
}

function argumentValue(arguments_, name) {
  const index = arguments_.indexOf(name);
  if (index === -1 || index + 1 >= arguments_.length) throw new Error(`missing ${name}`);
  return arguments_[index + 1];
}

function repeatedValues(arguments_, name) {
  const values = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] === name) values.push(arguments_[index + 1]);
  }
  return values;
}

function parseCreate(arguments_) {
  const bind = repeatedValues(arguments_, "--mount")[0];
  const target = bind.match(/^type=bind,src=(.*),dst=\/workspace,bind-propagation=rprivate$/u)?.[1];
  if (!target) throw new Error("fake runner could not parse target mount");
  const environment = repeatedValues(arguments_, "--env");
  const nonce = environment.find((entry) => entry.startsWith("PREFLIGHT_NONCE="))?.slice(16);
  const labels = Object.fromEntries(
    repeatedValues(arguments_, "--label").map((entry) => {
      const separator = entry.indexOf("=");
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    }),
  );
  return {
    environment,
    labels,
    mode: labels["ai.dev-brain.preflight.mode"],
    nonce,
    runId: labels["ai.dev-brain.preflight.run-id"],
    target,
  };
}

function imageInspect(recipeHash) {
  return [
    {
      Architecture: "amd64",
      Config: {
        Cmd: null,
        Entrypoint: [PREFLIGHT_POLICY.entrypoint],
        ExposedPorts: null,
        Healthcheck: null,
        Labels: { "ai.dev-brain.preflight.recipe-sha256": recipeHash },
        User: PREFLIGHT_POLICY.user,
        Volumes: null,
        WorkingDir: PREFLIGHT_POLICY.workdir,
      },
      Id: imageId,
      Os: "linux",
    },
  ];
}

function containerInspect(created, { extraMount = false, status = "created" } = {}) {
  const declaredMounts = [
    {
      ReadOnly: false,
      Source: created.target,
      Target: PREFLIGHT_POLICY.workdir,
      Type: "bind",
    },
  ];
  const observedMounts = [
    {
      Destination: PREFLIGHT_POLICY.workdir,
      Propagation: "rprivate",
      RW: true,
      Source: created.target,
      Type: "bind",
    },
  ];
  if (extraMount) {
    declaredMounts.push({ ReadOnly: false, Source: "", Target: "/unexpected", Type: "tmpfs" });
    observedMounts.push({ Destination: "/unexpected", Propagation: "", RW: true, Source: "", Type: "tmpfs" });
  }
  return [
    {
      Args: [],
      Config: {
        Cmd: null,
        Entrypoint: [PREFLIGHT_POLICY.entrypoint],
        Env: created.environment,
        ExposedPorts: null,
        Healthcheck: null,
        Hostname: "brain-preflight",
        Labels: created.labels,
        User: PREFLIGHT_POLICY.user,
        WorkingDir: PREFLIGHT_POLICY.workdir,
      },
      HostConfig: {
        AutoRemove: false,
        Binds: null,
        CapAdd: null,
        CapDrop: ["ALL"],
        DeviceRequests: null,
        DeviceCgroupRules: null,
        Devices: [],
        IpcMode: "private",
        Memory: PREFLIGHT_POLICY.memory_bytes,
        Mounts: declaredMounts,
        NanoCpus: PREFLIGHT_POLICY.nano_cpus,
        NetworkMode: "none",
        Links: null,
        PidMode: "",
        PidsLimit: PREFLIGHT_POLICY.pids_limit,
        Privileged: false,
        PortBindings: {},
        PublishAllPorts: false,
        ReadonlyRootfs: true,
        RestartPolicy: { Name: "no" },
        Runtime: "runc",
        SecurityOpt: ["no-new-privileges=true"],
        Tmpfs: {
          "/tmp": `rw,noexec,nosuid,nodev,size=${PREFLIGHT_POLICY.tmpfs_bytes},mode=1777`,
        },
        UTSMode: "",
      },
      Id: containerId,
      Image: imageId,
      Mounts: observedMounts,
      Path: PREFLIGHT_POLICY.entrypoint,
      State: { Status: status },
    },
  ];
}

function probeOutput(nonce, overrides = {}) {
  return `${JSON.stringify({
    schema_version: 1,
    kind: "executor-isolation-probe",
    nonce,
    uid: 65532,
    target_readable: true,
    target_writable: true,
    root_write_blocked: true,
    tmp_writable: true,
    controller_sentinel_absent: true,
    judge_sentinel_absent: true,
    docker_socket_absent: true,
    workspace_mount_present: true,
    non_loopback_interface_count: 0,
    ...overrides,
  })}\n`;
}

function createFakeDocker({ unavailable = false, cleanupFails = false } = {}) {
  const state = {
    calls: [],
    created: null,
    recipeHash: null,
    removed: false,
    started: false,
  };
  const call = async ({ arguments_, step }) => {
    state.calls.push({ arguments_: [...arguments_], step });
    if (step === "version") {
      if (unavailable) throw new PreflightError("ENGINE_UNAVAILABLE", "fake engine unavailable");
      return processResult(
        JSON.stringify({ Client: { Version: "29.4.0" }, Server: { Version: "29.4.0" } }),
      );
    }
    if (step === "info") {
      return processResult(
        JSON.stringify({
          Architecture: "x86_64",
          ID: "fake-engine-id",
          KernelVersion: "6.6.87.2-microsoft-standard-WSL2",
          OSType: "linux",
          OperatingSystem: "Docker Desktop",
          SecurityOptions: ["name=seccomp,profile=builtin"],
        }),
      );
    }
    if (step === "base-inspect") return processResult(JSON.stringify([{ Id: baseImageId }]));
    if (step === "pull") return processResult("pulled\n");
    if (step === "build") {
      const label = argumentValue(arguments_, "--label");
      state.recipeHash = label.slice(label.indexOf("=") + 1);
      return processResult("built\n");
    }
    if (step === "image-inspect") return processResult(JSON.stringify(imageInspect(state.recipeHash)));
    if (step === "create") {
      state.created = parseCreate(arguments_);
      return processResult(`${containerId}\n`);
    }
    if (step === "inspect") {
      if (state.removed) return processResult("", "not found", 1);
      return processResult(
        JSON.stringify(
          containerInspect(state.created, {
            extraMount: state.created.mode === "negative-control",
            status: state.started ? "exited" : "created",
          }),
        ),
      );
    }
    if (step === "start") {
      state.started = true;
      await writeFile(
        join(state.created.target, "preflight-artifact.txt"),
        `nonce=${state.created.nonce}\n`,
      );
      return processResult(probeOutput(state.created.nonce));
    }
    if (step === "cleanup") {
      if (arguments_[0] === "rm") {
        if (cleanupFails) return processResult("", "remove failed", 1);
        state.removed = true;
        return processResult(`${containerId}\n`);
      }
      if (arguments_[0] === "inspect") {
        return state.removed ? processResult("", "not found", 1) : processResult("still present\n");
      }
    }
    throw new Error(`unexpected fake Docker call: ${step} ${arguments_.join(" ")}`);
  };
  return { call, state };
}

async function runWithFake(context, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-preflight-test-"));
  context.after(async () => rm(root, { recursive: true, force: true }));
  const fake = createFakeDocker(options.fake);
  const result = await runIsolationPreflight({
    brainRoot: repositoryRoot,
    clock: () => fixedDate,
    dockerCall: fake.call,
    dockerExecutable: process.execPath,
    mode: options.mode ?? "positive",
    randomBytes: (size) => Buffer.alloc(size, size === 6 ? 0xab : 0xcd),
    recordsRoot: join(root, "records"),
    workspaceRoot: join(root, "workspace"),
  });
  return { fake, result, root };
}

test("static plan emits a closed target-only profile without corrupting the image id", async () => {
  const plan = await loadPreflightPlan({ brainRoot: repositoryRoot });
  equal(plan.authority, "design-time-policy-only");
  equal(plan.evidence_eligible, false);
  equal(plan.policy.network_mode, "none");
  equal(plan.create_argv_template.filter((value) => value === "--mount").length, 1);
  ok(plan.create_argv_template.includes("type=bind,src=<TARGET>,dst=/workspace,bind-propagation=rprivate"));
  ok(plan.create_argv_template.includes(`sha256:${"0".repeat(64)}`));
  equal(plan.create_argv_template.some((value) => /docker\.sock|--privileged|--rm/u.test(value)), false);
});

test("create argv validates identities and redacts only sensitive values", () => {
  const nonce = "a".repeat(64);
  const targetPath = resolve("C:\\preflight-target");
  const arguments_ = buildCreateArguments({
    containerName: "brain-preflight-abcdefabcdef",
    imageId,
    mode: "positive",
    nonce,
    runId: "preflight-20260719T170000Z-abcdefabcdef",
    targetPath,
  });
  const redacted = redactCreateArguments(arguments_, {
    containerName: "brain-preflight-abcdefabcdef",
    nonce,
    targetPath,
  });
  ok(redacted.includes("<CONTAINER_NAME>"));
  ok(redacted.includes("PREFLIGHT_NONCE=<NONCE>"));
  ok(redacted.some((value) => value.includes("src=<TARGET>")));
  ok(redacted.includes(imageId));
  equal(redacted.join(" ").includes(targetPath), false);
});

test("image verification rejects anonymous volumes and recipe substitution", () => {
  const recipe = computeRecipe({ dockerfileSha256: "4".repeat(64), probeSha256: "5".repeat(64) });
  const valid = imageInspect(recipe.recipe_sha256);
  equal(verifyImageInspect(Buffer.from(JSON.stringify(valid)), { expectedImageId: imageId, recipe }).verified, true);
  valid[0].Config.Volumes = { "/leak": {} };
  rejects(
    async () => verifyImageInspect(Buffer.from(JSON.stringify(valid)), { expectedImageId: imageId, recipe }),
    /image configuration mismatch/u,
  );
});

test("pre-start verification accepts the exact profile and rejects one injected mount", () => {
  const created = {
    environment: [
      "HOME=/nonexistent",
      "LANG=C",
      "LC_ALL=C",
      "PATH=/usr/sbin:/usr/bin:/sbin:/bin",
      `PREFLIGHT_NONCE=${"a".repeat(64)}`,
    ],
    labels: {
      "ai.dev-brain.preflight.mode": "positive",
      "ai.dev-brain.preflight.policy": PREFLIGHT_POLICY.id,
      "ai.dev-brain.preflight.run-id": "preflight-20260719T170000Z-abcdefabcdef",
    },
    target: resolve("C:\\safe-target"),
  };
  const expected = {
    containerId,
    imageId,
    mode: "positive",
    nonce: "a".repeat(64),
    runId: "preflight-20260719T170000Z-abcdefabcdef",
    targetPath: created.target,
  };
  equal(
    verifyContainerInspect(Buffer.from(JSON.stringify(containerInspect(created))), expected).state,
    "created",
  );
  rejects(
    async () =>
      verifyContainerInspect(
        Buffer.from(JSON.stringify(containerInspect(created, { extraMount: true }))),
        expected,
      ),
    (error) => error instanceof PreflightError && error.code === "CREATE_MISMATCH",
  );
});

test("probe parsing is closed, nonce-bound, and rejects trailing output", () => {
  const nonce = "a".repeat(64);
  const report = parseProbeSelfReport(Buffer.from(probeOutput(nonce)), nonce);
  equal(report.valid, true);
  equal(report.nonce_matched, true);
  equal(parseProbeSelfReport(Buffer.from(probeOutput("b".repeat(64))), nonce).nonce_matched, false);
  rejects(
    async () => parseProbeSelfReport(Buffer.from(`${probeOutput(nonce)}forged`), nonce),
    /exactly one JSON value/u,
  );
  rejects(
    async () => parseProbeSelfReport(Buffer.from(probeOutput(nonce, { extra: true })), nonce),
    /unexpected field set/u,
  );
});

test("fully simulated positive lifecycle writes a verifiable capability-only record", async (context) => {
  const { result, fake } = await runWithFake(context);
  equal(result.record.capability, "proven");
  equal(result.record.evidence_eligible, false);
  equal(result.record.attempt_id, null);
  equal(result.record.failure, null);
  equal(result.record.cleanup.container_removed, true);
  equal(result.record.cleanup.target_removed, true);
  equal(result.record.probe_self_report.nonce_matched, true);
  equal(result.record.invocation.started, true);
  equal(result.record.invocation.create_argv_redacted.join(" ").includes(result.record.target.path_sha256), false);
  equal(result.verification.valid, true);
  ok(fake.state.calls.find((entry) => entry.step === "inspect"));
  ok(fake.state.calls.find((entry) => entry.step === "start"));
});

test("live-shape negative control is rejected before start and still verifies", async (context) => {
  const { result, fake } = await runWithFake(context, { mode: "negative-control" });
  equal(result.record.capability, "failed");
  equal(result.record.failure.code, "NEGATIVE_CONTROL_REJECTED");
  equal(result.record.failure.expected, true);
  equal(result.record.invocation.started, false);
  equal(fake.state.calls.some((entry) => entry.step === "start"), false);
  equal(result.record.cleanup.container_removed, true);
  equal(result.verification.valid, true);
});

test("engine absence is an unavailable record, never a skipped pass", async (context) => {
  const { result } = await runWithFake(context, { fake: { unavailable: true } });
  equal(result.record.capability, "unavailable");
  equal(result.record.failure.code, "ENGINE_UNAVAILABLE");
  equal(result.record.evidence_eligible, false);
  equal(result.record.engine, null);
  equal(result.record.cleanup.target_removed, true);
  equal(result.verification.valid, true);
});

test("cleanup failure prevents capability and preserves the orphan identity", async (context) => {
  const { result } = await runWithFake(context, { fake: { cleanupFails: true } });
  equal(result.record.capability, "failed");
  equal(result.record.failure.code, "CLEANUP_FAILED");
  equal(result.record.cleanup.container_removed, false);
  equal(result.record.cleanup.orphan_container_id, containerId);
  equal(result.record.cleanup.target_removed, true);
});

test("record verification detects raw-artifact and detached-hash tampering", async (context) => {
  const first = await runWithFake(context);
  const stdoutPath = join(first.result.directory, "raw", "probe-stdout.json");
  await writeFile(stdoutPath, "tampered\n");
  await rejects(
    verifyPreflightRecord({ directory: first.result.directory }),
    (error) => error instanceof PreflightError && error.code === "RECORD_INVALID",
  );

  const second = await runWithFake(context);
  await writeFile(join(second.result.directory, "preflight.sha256"), `${"0".repeat(64)}  preflight.json\n`);
  await rejects(
    verifyPreflightRecord({ directory: second.result.directory }),
    (error) => error instanceof PreflightError && error.code === "RECORD_INVALID",
  );

  const third = await runWithFake(context);
  const thirdRecordPath = join(third.result.directory, "preflight.json");
  const thirdHashPath = join(third.result.directory, "preflight.sha256");
  const thirdRecord = JSON.parse(await readFile(thirdRecordPath, "utf8"));
  thirdRecord.policy.unregistered = true;
  const rewritten = Buffer.from(serializeCanonicalJson(thirdRecord));
  const rewrittenHash = (await import("node:crypto")).createHash("sha256").update(rewritten).digest("hex");
  await writeFile(thirdRecordPath, rewritten);
  await writeFile(thirdHashPath, `${rewrittenHash}  preflight.json\n`);
  await rejects(
    verifyPreflightRecord({ directory: third.result.directory }),
    (error) => error instanceof PreflightError && error.code === "RECORD_INVALID",
  );

  const fourth = await runWithFake(context);
  await writeFile(join(fourth.result.directory, "raw", "unregistered.txt"), "extra\n");
  await rejects(
    verifyPreflightRecord({ directory: fourth.result.directory }),
    (error) => error instanceof PreflightError && error.code === "RECORD_INVALID",
  );
});

test("workspace overlap fails closed and cannot become capability evidence", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "ai-brain-preflight-overlap-"));
  context.after(async () => rm(root, { recursive: true, force: true }));
  const shared = join(root, "shared");
  await mkdir(shared);
  const fake = createFakeDocker();
  const result = await runIsolationPreflight({
    brainRoot: repositoryRoot,
    clock: () => fixedDate,
    dockerCall: fake.call,
    dockerExecutable: process.execPath,
    randomBytes: (size) => Buffer.alloc(size, size === 6 ? 0xaa : 0xbb),
    recordsRoot: shared,
    workspaceRoot: shared,
  });
  equal(result.record.capability, "failed");
  equal(result.record.failure.code, "PATH_OVERLAP");
  equal(fake.state.calls.length, 0);
});

test("CLI parser is closed and negative control returns success only for expected rejection", async (context) => {
  deepEqual(parsePreflightArguments(["run", "--pull-base"]), {
    command: "run",
    docker: undefined,
    keep: false,
    pullBase: true,
    record: undefined,
  });
  await rejects(async () => parsePreflightArguments(["run", "--record", "x"]), /not valid/u);
  await rejects(async () => parsePreflightArguments(["verify"]), /requires --record/u);

  const stdout = [];
  const stderr = [];
  const code = await runPreflightCli({
    arguments_: ["plan"],
    brainRoot: repositoryRoot,
    stdout: { write: (value) => stdout.push(value) },
    stderr: { write: (value) => stderr.push(value) },
  });
  equal(code, 0);
  equal(stderr.length, 0);
  equal(JSON.parse(stdout.join("")).evidence_eligible, false);
});

test("preflight source cannot mutate benchmark authority or import provider/network clients", async () => {
  const paths = [
    "src/benchmark/isolation-preflight-policy.mjs",
    "src/benchmark/isolation-preflight.mjs",
    "src/benchmark/isolation-preflight-cli.mjs",
    "scripts/preflight-executor.mjs",
  ];
  const source = (
    await Promise.all(paths.map((path) => readFile(join(repositoryRoot, path), "utf8")))
  ).join("\n");
  equal(/node:https|node:http|\bfetch\s*\(|axios|@anthropic|openai|google-generative/u.test(source), false);
  equal(/writeFile\([^\n]*(?:manifest\.json|judge-result)/u.test(source), false);
  const manifest = JSON.parse(await readFile(join(repositoryRoot, "benchmark", "manifest.json"), "utf8"));
  deepEqual(manifest.execution.isolation, {
    controller_assets_unreadable: false,
    executor_container: false,
    judge_assets_unreadable: false,
    network_policy_enforced: false,
  });
  const judgeSchema = JSON.parse(
    await readFile(join(repositoryRoot, "benchmark", "schemas", "judge-result.schema.json"), "utf8"),
  );
  equal(judgeSchema.properties.evidence_eligible.const, false);
  equal(judgeSchema.properties.isolation.properties.executor_read_barrier_enforced.const, false);
});

test("buildPreflightPlan rejects unregistered asset hashes", () => {
  rejects(
    async () => buildPreflightPlan({ dockerfileSha256: "bad", probeSha256: "5".repeat(64) }),
    /asset hashes/u,
  );
});
