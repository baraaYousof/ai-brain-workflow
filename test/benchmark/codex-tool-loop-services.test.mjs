import { createHash } from "node:crypto";
import { deepEqual, equal, match, ok, throws } from "node:assert/strict";
import { request as httpRequest } from "node:http";
import test from "node:test";

import { createGatewayServer } from "../../benchmark/gateway-preflight/gateway.mjs";
import {
  createCodexToolLoopUpstreamServer,
} from "../../benchmark/codex-tool-loop-preflight/fake-tool-loop-upstream.mjs";

const token = "a".repeat(64);
const credential = `brain-upstream-secret-v1-${"b".repeat(64)}`;
const nonce = "c".repeat(64);
const witness = "d".repeat(64);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

async function close(server) {
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function call({ port, value, authorization = `Bearer ${token}` }) {
  const body = Buffer.from(JSON.stringify(value));
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/v1/responses",
      headers: {
        authorization,
        "content-length": String(body.length),
        "content-type": "application/json",
      },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({
        body: Buffer.concat(chunks).toString("utf8"),
        requestSha256: sha256(body),
        status: response.statusCode,
      }));
    });
    request.once("error", reject);
    request.end(body);
  });
}

function eventData(stream) {
  return stream.split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)));
}

async function fixture(context) {
  const upstreamLogs = [];
  const gatewayLogs = [];
  const upstream = createCodexToolLoopUpstreamServer({
    nonce,
    upstreamCredential: credential,
    witness,
    writeLog: (line) => upstreamLogs.push(JSON.parse(line)),
  });
  const upstreamPort = await listen(upstream.server);
  const gateway = createGatewayServer({
    attemptToken: token,
    requestBudget: 2,
    upstreamCredential: credential,
    upstreamHost: "127.0.0.1",
    upstreamPort,
    writeLog: (line) => gatewayLogs.push(JSON.parse(line)),
  });
  const gatewayPort = await listen(gateway.server);
  context.after(async () => {
    await close(gateway.server);
    await close(upstream.server);
  });
  return { gateway, gatewayLogs, gatewayPort, upstream, upstreamLogs, upstreamPort };
}

function firstRequest({ responsesLite = false } = {}) {
  const tool = { type: "custom", name: "exec", format: { type: "text" } };
  const request = {
    input: `attempt nonce ${nonce}`,
    model: "gpt-5.6-sol",
    stream: true,
  };
  if (!responsesLite) return { ...request, tools: [tool] };
  return {
    ...request,
    input: [
      { type: "additional_tools", role: "developer", tools: [tool] },
      { role: "user", content: `attempt nonce ${nonce}` },
    ],
  };
}

test("the bounded gateway carries one worktree-witness tool loop and rejects request three", async (context) => {
  const state = await fixture(context);
  const liteRequest = firstRequest({ responsesLite: true });
  const first = await call({ port: state.gatewayPort, value: liteRequest });
  equal(first.status, 200);
  const functionCall = eventData(first.body)
    .find((event) => event.type === "response.output_item.done")?.item;
  equal(functionCall.type, "custom_tool_call");
  equal(functionCall.name, "exec");
  match(functionCall.input, /tools\.exec_command/u);
  match(functionCall.input, /cat \.brain-witness/u);
  match(functionCall.input, /\/run\/secrets\/attempt-token/u);

  const secondValue = {
    ...liteRequest,
    input: [
      ...liteRequest.input,
      functionCall,
      {
        type: "custom_tool_call_output",
        call_id: functionCall.call_id,
        output: [
          "Chunk ID: fixture",
          "Process exited with code 0",
          "Final output:",
          "BRAIN_TOOL_LOOP_TOKEN_FILE_READABLE",
          "BRAIN_TOOL_LOOP_CHILD_TOKEN_ENV_ABSENT",
          `BRAIN_TOOL_LOOP_WITNESS_${witness}`,
          "",
        ].join("\n"),
      },
      { role: "user", content: `attempt nonce ${nonce}` },
    ],
  };
  const second = await call({ port: state.gatewayPort, value: secondValue });
  equal(second.status, 200);
  match(second.body, new RegExp(`BRAIN_TOOL_LOOP_COMPLETE_${nonce}`, "u"));
  equal((await call({ port: state.gatewayPort, value: secondValue })).status, 429);

  const upstreamState = state.upstream.snapshot();
  equal(upstreamState.acceptedRequests, 2);
  deepEqual(upstreamState.requestHashes, [first.requestSha256, second.requestSha256]);
  const gatewayHashes = state.gatewayLogs
    .filter((event) => event.event === "request-reserved")
    .map((event) => event.request_sha256);
  deepEqual(gatewayHashes, upstreamState.requestHashes);
  equal(state.upstreamLogs.at(-1).tool_output_verified, true);
  equal(state.gateway.snapshot().forwarded, 2);
});

test("the upstream withholds completion for a fabricated or mismatched tool result", async (context) => {
  const state = await fixture(context);
  const first = await call({
    port: state.upstreamPort,
    authorization: `Bearer ${credential}`,
    value: firstRequest(),
  });
  equal(first.status, 200);
  const functionCall = eventData(first.body)
    .find((event) => event.type === "response.output_item.done")?.item;
  const invalid = {
    ...firstRequest(),
    input: [{
      type: "custom_tool_call_output",
      call_id: `${functionCall.call_id}-wrong`,
      output: "BRAIN_TOOL_LOOP_WITNESS_fabricated",
    }],
  };
  const rejected = await call({
    port: state.upstreamPort,
    authorization: `Bearer ${credential}`,
    value: invalid,
  });
  equal(rejected.status, 422);
  match(rejected.body, /TOOL_OUTPUT_CONTRACT_INVALID/u);
  equal(state.upstream.snapshot().acceptedRequests, 1);
  ok(state.upstreamLogs.some((event) => event.code === "TOOL_OUTPUT_CONTRACT_INVALID"));
});

test("tool-loop upstream configuration rejects missing or malformed bindings", () => {
  throws(() => createCodexToolLoopUpstreamServer({ nonce, witness }), /credential/u);
  throws(() => createCodexToolLoopUpstreamServer({ upstreamCredential: credential, witness }), /nonce/u);
  throws(() => createCodexToolLoopUpstreamServer({ upstreamCredential: credential, nonce }), /witness/u);
});
