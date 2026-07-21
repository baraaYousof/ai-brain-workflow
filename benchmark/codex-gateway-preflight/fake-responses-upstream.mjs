import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const CREDENTIAL_PATTERN = /^brain-upstream-secret-v1-[a-f0-9]{64}$/u;
const NONCE_PATTERN = /^[a-f0-9]{64}$/u;
const JSON_CONTENT_TYPE = "application/json";
const MAX_BODY_BYTES = 65_536;

function jsonResponse(response, status, code) {
  const bytes = Buffer.from(JSON.stringify({ error: { code }, kind: "codex-fake-upstream-error" }));
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-length": String(bytes.length),
    "content-type": JSON_CONTENT_TYPE,
  });
  response.end(bytes);
}

function sseEvent(type, value) {
  return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
}

function responseObjects({ nonce, model }) {
  const outputText = `CODEX_GATEWAY_PROOF_${nonce}`;
  const responseId = `resp_brain_${nonce.slice(0, 16)}`;
  const messageId = `msg_brain_${nonce.slice(0, 16)}`;
  const incompleteMessage = {
    id: messageId,
    type: "message",
    status: "in_progress",
    role: "assistant",
    content: [],
  };
  const content = {
    type: "output_text",
    annotations: [],
    logprobs: [],
    text: outputText,
  };
  const message = { ...incompleteMessage, status: "completed", content: [content] };
  const base = {
    id: responseId,
    object: "response",
    created_at: 1_784_502_000,
    background: false,
    error: null,
    incomplete_details: null,
    instructions: null,
    max_output_tokens: null,
    max_tool_calls: null,
    model,
    output: [],
    parallel_tool_calls: false,
    previous_response_id: null,
    prompt_cache_key: null,
    prompt_cache_retention: null,
    reasoning: { effort: "minimal", summary: null },
    safety_identifier: null,
    service_tier: "default",
    store: false,
    temperature: null,
    text: { format: { type: "text" }, verbosity: "low" },
    tool_choice: "auto",
    tools: [],
    top_logprobs: 0,
    top_p: null,
    truncation: "disabled",
    usage: null,
    user: null,
    metadata: {},
  };
  const completed = {
    ...base,
    status: "completed",
    output: [message],
    usage: {
      input_tokens: 12,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 7,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 19,
    },
  };
  const events = [
    ["response.created", { type: "response.created", sequence_number: 0, response: { ...base, status: "in_progress" } }],
    ["response.in_progress", { type: "response.in_progress", sequence_number: 1, response: { ...base, status: "in_progress" } }],
    ["response.output_item.added", { type: "response.output_item.added", sequence_number: 2, output_index: 0, item: incompleteMessage }],
    ["response.content_part.added", { type: "response.content_part.added", sequence_number: 3, item_id: messageId, output_index: 0, content_index: 0, part: { ...content, text: "" } }],
    ["response.output_text.delta", { type: "response.output_text.delta", sequence_number: 4, item_id: messageId, output_index: 0, content_index: 0, delta: outputText, logprobs: [] }],
    ["response.output_text.done", { type: "response.output_text.done", sequence_number: 5, item_id: messageId, output_index: 0, content_index: 0, text: outputText, logprobs: [] }],
    ["response.content_part.done", { type: "response.content_part.done", sequence_number: 6, item_id: messageId, output_index: 0, content_index: 0, part: content }],
    ["response.output_item.done", { type: "response.output_item.done", sequence_number: 7, output_index: 0, item: message }],
    ["response.completed", { type: "response.completed", sequence_number: 8, response: completed }],
  ];
  return { body: Buffer.from(events.map(([type, value]) => sseEvent(type, value)).join("")), outputText };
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

export function createCodexFakeUpstreamServer({
  upstreamCredential,
  nonce,
  writeLog = (line) => process.stdout.write(line),
} = {}) {
  if (!CREDENTIAL_PATTERN.test(upstreamCredential ?? "")) throw new Error("invalid credential");
  if (!NONCE_PATTERN.test(nonce ?? "")) throw new Error("invalid nonce");
  const credentialSha256 = createHash("sha256").update(upstreamCredential).digest("hex");
  let acceptedRequests = 0;
  const server = createServer(async (request, response) => {
    const reject = (status, code) => {
      writeLog(`${JSON.stringify({ code, event: "upstream-rejected", status })}\n`);
      jsonResponse(response, status, code);
    };
    if (request.method !== "POST" || request.url !== "/v1/responses") return reject(404, "REQUEST_NOT_ALLOWED");
    if (request.headers["transfer-encoding"] !== undefined) return reject(400, "TRANSFER_ENCODING");
    if (request.headers["content-type"] !== JSON_CONTENT_TYPE) return reject(415, "CONTENT_TYPE");
    if (request.headers.authorization !== `Bearer ${upstreamCredential}`) return reject(401, "CREDENTIAL_INVALID");
    const rawLength = request.headers["content-length"];
    if (typeof rawLength !== "string" || !/^(?:0|[1-9][0-9]*)$/u.test(rawLength)) return reject(411, "CONTENT_LENGTH");
    const declared = Number(rawLength);
    if (!Number.isSafeInteger(declared) || declared > MAX_BODY_BYTES) return reject(413, "BODY_TOO_LARGE");
    let body;
    let parsed;
    try {
      body = await readBoundedRequest(request, declared);
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      return reject(400, "BODY_INVALID");
    }
    const serialized = JSON.stringify(parsed);
    if (
      parsed === null || typeof parsed !== "object" || Array.isArray(parsed) ||
      parsed.model !== "gpt-5.6-sol" || parsed.stream !== true ||
      !serialized.includes(nonce)
    ) return reject(422, "REQUEST_CONTRACT_INVALID");

    acceptedRequests += 1;
    const requestSha256 = createHash("sha256").update(body).digest("hex");
    const stream = responseObjects({ nonce, model: parsed.model });
    writeLog(`${JSON.stringify({
      accepted_requests: acceptedRequests,
      body_bytes: body.length,
      credential_sha256: credentialSha256,
      event: "upstream-accepted",
      model: parsed.model,
      nonce_present: true,
      received_header_names: Object.keys(request.headers).sort(),
      request_sha256: requestSha256,
      response_sha256: createHash("sha256").update(stream.body).digest("hex"),
      stream: true,
    })}\n`);
    response.writeHead(200, {
      "cache-control": "no-store",
      "content-length": String(stream.body.length),
      "content-type": "text/event-stream",
    });
    response.end(stream.body);
  });
  return { server, snapshot: () => ({ acceptedRequests, credentialSha256 }) };
}

export async function startCodexFakeUpstreamFromEnvironment({
  environment = process.env,
  writeLog = (line) => process.stdout.write(line),
} = {}) {
  const upstreamCredential = (await readFile(environment.UPSTREAM_CREDENTIAL_FILE, "utf8")).replace(/\n$/u, "");
  const runId = environment.CODEX_PREFLIGHT_RUN_ID;
  const nonce = environment.CODEX_PREFLIGHT_NONCE;
  if (!/^codex-gateway-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u.test(runId ?? "")) throw new Error("invalid run id");
  const upstream = createCodexFakeUpstreamServer({ upstreamCredential, nonce, writeLog });
  await new Promise((resolve, reject) => {
    upstream.server.once("error", reject);
    upstream.server.listen(8090, "0.0.0.0", resolve);
  });
  writeLog(`${JSON.stringify({
    credential_sha256: upstream.snapshot().credentialSha256,
    event: "upstream-ready",
    nonce_sha256: createHash("sha256").update(nonce).digest("hex"),
    run_id: runId,
  })}\n`);
  const stop = () => upstream.server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return upstream;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startCodexFakeUpstreamFromEnvironment().catch(() => {
    process.stderr.write('{"error":"Codex fake upstream configuration failed"}\n');
    process.exitCode = 78;
  });
}
