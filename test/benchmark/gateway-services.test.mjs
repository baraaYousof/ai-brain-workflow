import { deepEqual, equal, match, ok, rejects, throws } from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import test from "node:test";

import {
  GATEWAY_MAX_BODY_BYTES,
  createGatewayServer,
  startGatewayFromEnvironment,
} from "../../benchmark/gateway-preflight/gateway.mjs";
import {
  createFakeUpstreamServer,
} from "../../benchmark/gateway-preflight/fake-upstream.mjs";

const token = "a".repeat(64);
const credential = `brain-upstream-secret-v1-${"b".repeat(64)}`;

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

function call({ port, authorization = `Bearer ${token}`, body = "{}", headers = {}, method = "POST", path = "/v1/responses" }) {
  const payload = Buffer.from(body);
  const requestHeaders = {
    authorization,
    "content-length": String(payload.length),
    "content-type": "application/json",
    ...headers,
  };
  for (const [name, value] of Object.entries(requestHeaders)) {
    if (value === undefined) delete requestHeaders[name];
  }
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, method, path, headers: requestHeaders },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.once("error", reject);
        response.once("end", () => resolve({
          body: Buffer.concat(chunks).toString("utf8"),
          status: response.statusCode,
        }));
      },
    );
    request.once("error", reject);
    request.end(payload);
  });
}

function rawStatus(port, requestText) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port }, () => socket.write(requestText));
    let received = "";
    socket.setTimeout(2_000, () => socket.destroy(new Error("raw request timed out")));
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      const match = received.match(/^HTTP\/1\.[01] ([0-9]{3})/u);
      if (match) {
        resolve(Number(match[1]));
        socket.destroy();
      }
    });
    socket.once("error", reject);
    socket.once("end", () => {
      const match = received.match(/^HTTP\/1\.[01] ([0-9]{3})/u);
      if (match) resolve(Number(match[1]));
      else reject(new Error("raw response did not contain a status"));
    });
  });
}

async function fixture(context, { requestBudget = 1 } = {}) {
  const upstreamLogs = [];
  const gatewayLogs = [];
  const upstream = createFakeUpstreamServer({
    upstreamCredential: credential,
    writeLog: (line) => upstreamLogs.push(JSON.parse(line)),
  });
  const upstreamPort = await listen(upstream.server);
  const gateway = createGatewayServer({
    attemptToken: token,
    upstreamCredential: credential,
    upstreamHost: "127.0.0.1",
    upstreamPort,
    requestBudget,
    writeLog: (line) => gatewayLogs.push(JSON.parse(line)),
  });
  const gatewayPort = await listen(gateway.server);
  context.after(async () => {
    await close(gateway.server);
    await close(upstream.server);
  });
  return { gateway, gatewayLogs, gatewayPort, upstream, upstreamLogs, upstreamPort };
}

test("wrong-token traffic does not consume the one-request budget and replay is rejected", async (context) => {
  const state = await fixture(context);
  equal((await call({ port: state.gatewayPort, authorization: `Bearer ${"0".repeat(64)}` })).status, 401);
  const accepted = await call({ port: state.gatewayPort });
  equal(accepted.status, 200);
  deepEqual(JSON.parse(accepted.body), { id: "fake-response", kind: "fake-model-response", ok: true });
  equal((await call({ port: state.gatewayPort })).status, 429);
  deepEqual(state.gateway.snapshot(), { forwarded: 1, rejected: 2, reserved: true, upstreamFailures: 0 });
  equal(state.upstream.snapshot().acceptedRequests, 1);
});

test("synchronous reservation admits exactly one of many concurrent valid requests", async (context) => {
  const state = await fixture(context);
  const results = await Promise.all(Array.from({ length: 12 }, () => call({ port: state.gatewayPort })));
  equal(results.filter((result) => result.status === 200).length, 1);
  equal(results.filter((result) => result.status === 429).length, 11);
  equal(state.upstream.snapshot().acceptedRequests, 1);
  equal(state.gateway.snapshot().forwarded, 1);
});

test("an explicit two-request budget admits two requests, records their hashes, and rejects a third", async (context) => {
  const state = await fixture(context, { requestBudget: 2 });
  const first = await call({ port: state.gatewayPort, body: '{"step":1}' });
  const second = await call({ port: state.gatewayPort, body: '{"step":2}' });
  const third = await call({ port: state.gatewayPort, body: '{"step":3}' });
  equal(first.status, 200);
  equal(second.status, 200);
  equal(third.status, 429);
  deepEqual(state.gateway.snapshot(), {
    forwarded: 2,
    rejected: 1,
    reserved: true,
    upstreamFailures: 0,
  });
  const reserved = state.gatewayLogs.filter((event) => event.event === "request-reserved");
  deepEqual(reserved.map((event) => event.request_budget), [2, 2]);
  equal(new Set(reserved.map((event) => event.request_sha256)).size, 2);
  equal(state.upstream.snapshot().acceptedRequests, 2);
});

test("gateway rejects chunked and oversized requests and forwards an allowlisted header set", async (context) => {
  const state = await fixture(context);
  const chunked = await call({
    port: state.gatewayPort,
    headers: { "content-length": undefined, "transfer-encoding": "chunked" },
  });
  equal(chunked.status, 400);

  const oversized = await rawStatus(
    state.gatewayPort,
    `POST /v1/responses HTTP/1.1\r\nHost: gateway\r\nConnection: close\r\nContent-Type: application/json\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${GATEWAY_MAX_BODY_BYTES + 1}\r\n\r\n`,
  );
  equal(oversized, 413);

  equal((await call({ port: state.gatewayPort, headers: { "x-do-not-forward": "sensitive" } })).status, 200);
  const accepted = state.upstreamLogs.find((event) => event.event === "upstream-accepted");
  ok(accepted);
  equal(accepted.received_header_names.includes("x-do-not-forward"), false);
  deepEqual(
    accepted.received_header_names.filter((name) => !["connection", "host"].includes(name)),
    ["authorization", "content-length", "content-type"],
  );
});

test("fake upstream rejects a wrong credential and gateway configuration fails closed", async (context) => {
  const logs = [];
  const upstream = createFakeUpstreamServer({
    upstreamCredential: credential,
    writeLog: (line) => logs.push(JSON.parse(line)),
  });
  const port = await listen(upstream.server);
  context.after(() => close(upstream.server));
  equal((await call({ port, authorization: `Bearer ${"c".repeat(64)}` })).status, 401);
  match(logs[0].code, /CREDENTIAL_INVALID/u);
  throws(() => createFakeUpstreamServer({}), /invalid credential/u);
  for (const requestBudget of [0, 3, 1.5, NaN]) {
    throws(
      () => createGatewayServer({
        attemptToken: token,
        upstreamCredential: credential,
        requestBudget,
      }),
      /request budget/u,
    );
  }
  await rejects(
    startGatewayFromEnvironment({
      environment: {
        GATEWAY_ATTEMPT_TOKEN_FILE: "Z:/absent/token",
        GATEWAY_RUN_ID: "gateway-20260720T000000Z-abcdefabcdef",
        GATEWAY_UPSTREAM_CREDENTIAL_FILE: "Z:/absent/credential",
      },
      writeLog: () => {},
    }),
    /ENOENT/u,
  );
});
