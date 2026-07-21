import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const CREDENTIAL_PATTERN = /^brain-upstream-secret-v1-[a-f0-9]{64}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const RUN_ID_PATTERN = /^codex-tool-loop-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;
const JSON_CONTENT_TYPE = "application/json";
const MAX_BODY_BYTES = 65_536;
const MODEL = "gpt-5.6-sol";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function jsonResponse(response, status, code) {
  const bytes = Buffer.from(JSON.stringify({
    error: { code },
    kind: "codex-tool-loop-fake-upstream-error",
  }));
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-length": String(bytes.length),
    "content-type": JSON_CONTENT_TYPE,
  });
  response.end(bytes);
}

function sse(events) {
  return Buffer.from(events.map((event) => {
    const type = event.type;
    return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
  }).join(""));
}

function completed(responseId, inputTokens, outputTokens) {
  return {
    type: "response.completed",
    response: {
      id: responseId,
      usage: {
        input_tokens: inputTokens,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: inputTokens + outputTokens,
      },
    },
  };
}

function toolCallStream({ nonce, callId }) {
  const responseId = `resp_tool_${nonce.slice(0, 16)}`;
  const command = [
    "printf 'BRAIN_TOOL_LOOP_STEP_START\\n'",
    "attempt_token=\"$(cat /run/secrets/attempt-token)\" || { printf 'BRAIN_TOOL_LOOP_TOKEN_READ_FAIL\\n'; exit 74; }",
    "if env | grep -Fq \"=${attempt_token}\"; then printf 'BRAIN_TOOL_LOOP_TOKEN_ENV_FAIL\\n'; exit 75; fi",
    "unset attempt_token",
    "printf 'BRAIN_TOOL_LOOP_TOKEN_FILE_READABLE\\nBRAIN_TOOL_LOOP_CHILD_TOKEN_ENV_ABSENT\\n'",
    "if [ ! -r .brain-witness ]; then printf 'BRAIN_TOOL_LOOP_READ_FAIL\\n'; exit 71; fi",
    'witness="$(cat .brain-witness)" || { printf \'BRAIN_TOOL_LOOP_CAT_FAIL\\n\'; exit 72; }',
    "printf 'after\\n' > message.txt || { printf 'BRAIN_TOOL_LOOP_WRITE_FAIL\\n'; exit 73; }",
    'printf \'BRAIN_TOOL_LOOP_WITNESS_%s\\n\' "$witness"',
  ].join("\n");
  const input = [
    `const result = await tools.exec_command(${JSON.stringify({
      cmd: command,
      max_output_tokens: 1_000,
      workdir: "/workspace",
      yield_time_ms: 10_000,
    })});`,
    "text(result);",
  ].join("\n");
  const bytes = sse([
    { type: "response.created", response: { id: responseId } },
    {
      type: "response.output_item.done",
      item: {
        type: "custom_tool_call",
        call_id: callId,
        name: "exec",
        input,
      },
    },
    completed(responseId, 13, 9),
  ]);
  return { bytes, command, input };
}

function finalStream({ nonce }) {
  const responseId = `resp_final_${nonce.slice(0, 16)}`;
  const outputText = `BRAIN_TOOL_LOOP_COMPLETE_${nonce}`;
  const bytes = sse([
    { type: "response.created", response: { id: responseId } },
    {
      type: "response.output_item.done",
      item: {
        type: "message",
        role: "assistant",
        id: `msg_final_${nonce.slice(0, 16)}`,
        content: [{ type: "output_text", text: outputText }],
      },
    },
    completed(responseId, 17, 7),
  ]);
  return { bytes, outputText };
}

async function readBoundedRequest(request, declared) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > declared || bytes > MAX_BODY_BYTES) throw new Error("BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  if (bytes !== declared) throw new Error("BODY_LENGTH_MISMATCH");
  return Buffer.concat(chunks, bytes);
}

function collectTypedItems(value, type, results = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectTypedItems(item, type, results);
  } else if (value && typeof value === "object") {
    if (value.type === type) results.push(value);
    for (const child of Object.values(value)) collectTypedItems(child, type, results);
  }
  return results;
}

function advertisedTools(value) {
  const topLevel = Array.isArray(value?.tools) ? value.tools : [];
  const responsesLite = collectTypedItems(value?.input ?? [], "additional_tools")
    .flatMap((item) => Array.isArray(item.tools) ? item.tools : []);
  return [...topLevel, ...responsesLite];
}

function hasExecTool(value) {
  return advertisedTools(value).some((tool) =>
    tool && typeof tool === "object" && tool.name === "exec");
}

function validFirstRequest(parsed, serialized, nonce) {
  return parsed?.model === MODEL && parsed?.stream === true && hasExecTool(parsed) &&
    serialized.includes(nonce) && collectTypedItems(parsed, "custom_tool_call_output").length === 0;
}

function validSecondRequest(parsed, serialized, { nonce, callId, witness }) {
  if (parsed?.model !== MODEL || parsed?.stream !== true || !hasExecTool(parsed) ||
      !serialized.includes(nonce)) return false;
  const outputs = collectTypedItems(parsed, "custom_tool_call_output");
  if (outputs.length !== 1 || outputs[0].call_id !== callId) return false;
  const output = typeof outputs[0].output === "string"
    ? outputs[0].output
    : JSON.stringify(outputs[0].output);
  return output.includes(`BRAIN_TOOL_LOOP_WITNESS_${witness}`);
}

export function createCodexToolLoopUpstreamServer({
  upstreamCredential,
  nonce,
  witness,
  writeLog = (line) => process.stdout.write(line),
} = {}) {
  if (!CREDENTIAL_PATTERN.test(upstreamCredential ?? "")) throw new Error("invalid credential");
  if (!HASH_PATTERN.test(nonce ?? "")) throw new Error("invalid nonce");
  if (!HASH_PATTERN.test(witness ?? "")) throw new Error("invalid witness");
  const credentialSha256 = sha256(upstreamCredential);
  const witnessSha256 = sha256(witness);
  const callId = `call_brain_${nonce.slice(0, 24)}`;
  const tool = toolCallStream({ nonce, callId });
  const final = finalStream({ nonce });
  const requestHashes = [];
  const responseHashes = [];
  let acceptedRequests = 0;

  const server = createServer(async (request, response) => {
    const reject = (status, code) => {
      writeLog(`${JSON.stringify({ code, event: "upstream-rejected", status })}\n`);
      jsonResponse(response, status, code);
    };
    if (request.method !== "POST" || request.url !== "/v1/responses") {
      return reject(404, "REQUEST_NOT_ALLOWED");
    }
    if (request.headers["transfer-encoding"] !== undefined) return reject(400, "TRANSFER_ENCODING");
    if (request.headers["content-type"] !== JSON_CONTENT_TYPE) return reject(415, "CONTENT_TYPE");
    if (request.headers.authorization !== `Bearer ${upstreamCredential}`) {
      return reject(401, "CREDENTIAL_INVALID");
    }
    const rawLength = request.headers["content-length"];
    if (typeof rawLength !== "string" || !/^(?:0|[1-9][0-9]*)$/u.test(rawLength)) {
      return reject(411, "CONTENT_LENGTH");
    }
    const declared = Number(rawLength);
    if (!Number.isSafeInteger(declared) || declared > MAX_BODY_BYTES) {
      return reject(413, "BODY_TOO_LARGE");
    }
    let body;
    let parsed;
    try {
      body = await readBoundedRequest(request, declared);
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      return reject(400, "BODY_INVALID");
    }
    if (acceptedRequests >= 2) return reject(429, "REQUEST_BUDGET_EXHAUSTED");

    const serialized = JSON.stringify(parsed);
    const valid = acceptedRequests === 0
      ? validFirstRequest(parsed, serialized, nonce)
      : validSecondRequest(parsed, serialized, { nonce, callId, witness });
    if (!valid) {
      const customOutputs = collectTypedItems(parsed, "custom_tool_call_output");
      const customOutput = customOutputs.length === 1
        ? (typeof customOutputs[0].output === "string"
          ? customOutputs[0].output
          : JSON.stringify(customOutputs[0].output))
        : "";
      const normalizedOutput = customOutput.toLowerCase();
      const nestedExitCodeMatch = customOutput.match(/"exit_code"\s*:\s*(-?[0-9]+)/u);
      writeLog(`${JSON.stringify({
        event: "upstream-contract-diagnostic",
        step: acceptedRequests + 1,
        model_valid: parsed?.model === MODEL,
        stream_valid: parsed?.stream === true,
        nonce_present: serialized.includes(nonce),
        tool_names: advertisedTools(parsed)
          .map((tool) => tool?.name ?? tool?.type ?? "unknown")
          .sort(),
        custom_tool_call_output_count: customOutputs.length,
        custom_tool_call_id_matches: customOutputs.length === 1 && customOutputs[0].call_id === callId,
        custom_tool_output_bytes: Buffer.byteLength(customOutput),
        custom_tool_output_sha256: customOutput === "" ? null : sha256(customOutput),
        nested_exit_code: nestedExitCodeMatch === null ? null : Number(nestedExitCodeMatch[1]),
        witness_marker_present: customOutput.includes(`BRAIN_TOOL_LOOP_WITNESS_${witness}`),
        witness_value_present: customOutput.includes(witness),
        output_mentions_error: normalizedOutput.includes("error") || normalizedOutput.includes("failed"),
        output_mentions_command_tool: normalizedOutput.includes("shell_command") ||
          normalizedOutput.includes("exec_command"),
        output_signals: {
          after: normalizedOutput.includes("after"),
          cat_fail: normalizedOutput.includes("brain_tool_loop_cat_fail"),
          child_token_env_absent: normalizedOutput.includes("brain_tool_loop_child_token_env_absent"),
          exit_code_zero: /exit[_ ]code[^0-9-]*0/u.test(normalizedOutput),
          exit_code_nonzero: /exit[_ ]code[^0-9-]*[1-9]/u.test(normalizedOutput),
          no_such_file: normalizedOutput.includes("no such file"),
          not_found: normalizedOutput.includes("not found"),
          operation_not_permitted: normalizedOutput.includes("operation not permitted"),
          permission_denied: normalizedOutput.includes("permission denied"),
          process_exited_zero: normalizedOutput.includes("process exited with code 0"),
          read_fail: normalizedOutput.includes("brain_tool_loop_read_fail"),
          read_only: normalizedOutput.includes("read-only"),
          sandbox: normalizedOutput.includes("sandbox") || normalizedOutput.includes("landlock"),
          script_completed: normalizedOutput.includes("script completed"),
          step_start: normalizedOutput.includes("brain_tool_loop_step_start"),
          syntax_error: normalizedOutput.includes("syntax error"),
          token_env_fail: normalizedOutput.includes("brain_tool_loop_token_env_fail"),
          token_file_readable: normalizedOutput.includes("brain_tool_loop_token_file_readable"),
          token_read_fail: normalizedOutput.includes("brain_tool_loop_token_read_fail"),
          write_fail: normalizedOutput.includes("brain_tool_loop_write_fail"),
        },
      })}\n`);
      return reject(422, acceptedRequests === 0
        ? "FIRST_REQUEST_CONTRACT_INVALID"
        : "TOOL_OUTPUT_CONTRACT_INVALID");
    }

    acceptedRequests += 1;
    const requestSha256 = sha256(body);
    const stream = acceptedRequests === 1 ? tool.bytes : final.bytes;
    const responseSha256 = sha256(stream);
    requestHashes.push(requestSha256);
    responseHashes.push(responseSha256);
    writeLog(`${JSON.stringify({
      accepted_requests: acceptedRequests,
      body_bytes: body.length,
      call_id: callId,
      credential_sha256: credentialSha256,
      event: "upstream-accepted",
      model: parsed.model,
      request_sha256: requestSha256,
      response_sha256: responseSha256,
      step: acceptedRequests,
      stream: true,
      tool_output_verified: acceptedRequests === 2,
      witness_sha256: witnessSha256,
    })}\n`);
    response.writeHead(200, {
      "cache-control": "no-store",
      "content-length": String(stream.length),
      "content-type": "text/event-stream",
    });
    response.end(stream);
  });

  return {
    server,
    snapshot: () => ({
      acceptedRequests,
      callId,
      credentialSha256,
      requestHashes: [...requestHashes],
      responseHashes: [...responseHashes],
      nestedCommandSha256: sha256(tool.command),
      toolInputSha256: sha256(tool.input),
      witnessSha256,
    }),
  };
}

export async function startCodexToolLoopUpstreamFromEnvironment({
  environment = process.env,
  writeLog = (line) => process.stdout.write(line),
} = {}) {
  const upstreamCredential = (await readFile(environment.UPSTREAM_CREDENTIAL_FILE, "utf8"))
    .replace(/\n$/u, "");
  const witness = (await readFile(environment.TOOL_LOOP_WITNESS_FILE, "utf8")).replace(/\n$/u, "");
  const runId = environment.TOOL_LOOP_RUN_ID;
  const nonce = environment.TOOL_LOOP_NONCE;
  if (!RUN_ID_PATTERN.test(runId ?? "")) throw new Error("invalid run id");
  const upstream = createCodexToolLoopUpstreamServer({
    upstreamCredential,
    nonce,
    witness,
    writeLog,
  });
  await new Promise((resolve, reject) => {
    upstream.server.once("error", reject);
    upstream.server.listen(8090, "0.0.0.0", resolve);
  });
  writeLog(`${JSON.stringify({
    credential_sha256: upstream.snapshot().credentialSha256,
    event: "upstream-ready",
    nonce_sha256: sha256(nonce),
    run_id: runId,
    witness_sha256: upstream.snapshot().witnessSha256,
  })}\n`);
  const stop = () => upstream.server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return upstream;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startCodexToolLoopUpstreamFromEnvironment().catch(() => {
    process.stderr.write('{"error":"Codex tool-loop upstream configuration failed"}\n');
    process.exitCode = 78;
  });
}
