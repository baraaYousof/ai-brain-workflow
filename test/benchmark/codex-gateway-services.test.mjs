import { deepEqual, equal, match, ok, rejects } from "node:assert/strict";
import { request as httpRequest } from "node:http";
import test from "node:test";

import { createGatewayServer } from "../../benchmark/gateway-preflight/gateway.mjs";
import {
  createCodexFakeUpstreamServer,
} from "../../benchmark/codex-gateway-preflight/fake-responses-upstream.mjs";

const token = "a".repeat(64);
const credential = `brain-upstream-secret-v1-${"b".repeat(64)}`;
const nonce = "c".repeat(64);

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

function call({ port, authorization = `Bearer ${token}`, value }) {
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
        contentType: response.headers["content-type"],
        status: response.statusCode,
      }));
    });
    request.once("error", reject);
    request.end(body);
  });
}

async function fixture(context) {
  const upstreamLogs = [];
  const gatewayLogs = [];
  const upstream = createCodexFakeUpstreamServer({
    nonce,
    upstreamCredential: credential,
    writeLog: (line) => upstreamLogs.push(JSON.parse(line)),
  });
  const upstreamPort = await listen(upstream.server);
  const gateway = createGatewayServer({
    attemptToken: token,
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
  return { gateway, gatewayLogs, gatewayPort, upstream, upstreamLogs };
}

test("bounded fake Responses stream crosses the one-request gateway without forwarding caller headers", async (context) => {
  const state = await fixture(context);
  const result = await call({
    port: state.gatewayPort,
    value: { input: `nonce=${nonce}`, model: "gpt-5.6-sol", stream: true },
  });
  equal(result.status, 200);
  equal(result.contentType, "text/event-stream");
  match(result.body, /event: response\.output_text\.delta/u);
  match(result.body, new RegExp(`CODEX_GATEWAY_PROOF_${nonce}`, "u"));
  match(result.body, /event: response\.completed/u);
  equal(state.gateway.snapshot().forwarded, 1);
  equal(state.upstream.snapshot().acceptedRequests, 1);
  const accepted = state.upstreamLogs.find((event) => event.event === "upstream-accepted");
  ok(accepted);
  deepEqual(
    accepted.received_header_names.filter((name) => !["connection", "host"].includes(name)),
    ["authorization", "content-length", "content-type"],
  );
  equal(state.gatewayLogs.find((event) => event.event === "response-forwarded").content_type, "text/event-stream");
});

test("fake upstream rejects requests that are not nonce-bound and invalid configuration fails closed", async (context) => {
  const upstream = createCodexFakeUpstreamServer({ nonce, upstreamCredential: credential, writeLog: () => {} });
  const port = await listen(upstream.server);
  context.after(() => close(upstream.server));
  equal((await call({
    port,
    authorization: `Bearer ${credential}`,
    value: { input: "wrong", model: "gpt-5.6-sol", stream: true },
  })).status, 422);
  await rejects(async () => createCodexFakeUpstreamServer({ nonce }), /invalid credential/u);
  await rejects(async () => createCodexFakeUpstreamServer({ upstreamCredential: credential }), /invalid nonce/u);
});
