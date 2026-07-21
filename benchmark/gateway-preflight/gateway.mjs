import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";

export const GATEWAY_MAX_BODY_BYTES = 65_536;
export const GATEWAY_RESPONSE_BYTES = 65_536;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/u;
const CREDENTIAL_PATTERN = /^brain-upstream-secret-v1-[a-f0-9]{64}$/u;
const JSON_CONTENT_TYPE = "application/json";
const SSE_CONTENT_TYPE = "text/event-stream";
const MAX_REQUEST_BUDGET = 2;

function safeLog(writeLog, value) {
  writeLog(`${JSON.stringify(value)}\n`);
}

function respond(response, statusCode, code, body = null) {
  const bytes = Buffer.from(
    JSON.stringify(body ?? { error: { code }, kind: "gateway-preflight-error" }),
  );
  respondBytes(response, statusCode, JSON_CONTENT_TYPE, bytes);
}

function respondBytes(response, statusCode, contentType, bytes) {
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-length": String(bytes.length),
    "content-type": contentType,
  });
  response.end(bytes);
}

function allowedUpstreamContentType(value) {
  if (typeof value !== "string") return null;
  const normalized = value.split(";", 1)[0].trim().toLowerCase();
  return new Set([JSON_CONTENT_TYPE, SSE_CONTENT_TYPE]).has(normalized) ? normalized : null;
}

function exactContentLength(request, maximum) {
  if (request.headers["transfer-encoding"] !== undefined) return { error: "TRANSFER_ENCODING" };
  const raw = request.headers["content-length"];
  if (typeof raw !== "string" || !/^(?:0|[1-9][0-9]*)$/u.test(raw)) {
    return { error: "CONTENT_LENGTH_REQUIRED" };
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > maximum) return { error: "BODY_TOO_LARGE" };
  return { value };
}

async function readBoundedBody(request, declaredLength, maximum) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maximum || bytes > declaredLength) throw new Error("BODY_TOO_LARGE");
    chunks.push(buffer);
  }
  if (bytes !== declaredLength) throw new Error("CONTENT_LENGTH_MISMATCH");
  return Buffer.concat(chunks, bytes);
}

function validateRequestBudget(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_REQUEST_BUDGET) {
    throw new Error(`request budget must be an integer from 1 to ${MAX_REQUEST_BUDGET}`);
  }
  return value;
}

function validateConfiguration({ attemptToken, upstreamCredential, requestBudget }) {
  if (!TOKEN_PATTERN.test(attemptToken ?? "")) throw new Error("invalid attempt token");
  if (!CREDENTIAL_PATTERN.test(upstreamCredential ?? "")) {
    throw new Error("invalid upstream credential");
  }
  validateRequestBudget(requestBudget);
}

export function createGatewayServer({
  attemptToken,
  upstreamCredential,
  upstreamHost = "fake-upstream",
  upstreamPort = 8090,
  requestBudget = 1,
  requestTimeoutMs = 5_000,
  writeLog = (line) => process.stdout.write(line),
  requestUpstream = httpRequest,
} = {}) {
  validateConfiguration({ attemptToken, upstreamCredential, requestBudget });
  const state = {
    forwarded: 0,
    rejected: 0,
    reserved: false,
    upstreamFailures: 0,
  };

  const forward = (body) =>
    new Promise((resolve, reject) => {
      const upstream = requestUpstream(
        {
          family: 4,
          headers: {
            authorization: `Bearer ${upstreamCredential}`,
            "content-length": String(body.length),
            "content-type": JSON_CONTENT_TYPE,
          },
          host: upstreamHost,
          method: "POST",
          path: "/v1/responses",
          port: upstreamPort,
          timeout: requestTimeoutMs,
        },
        (upstreamResponse) => {
          const chunks = [];
          let bytes = 0;
          upstreamResponse.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > GATEWAY_RESPONSE_BYTES) {
              upstreamResponse.destroy(new Error("UPSTREAM_BODY_TOO_LARGE"));
              return;
            }
            chunks.push(chunk);
          });
          upstreamResponse.once("error", reject);
          upstreamResponse.once("end", () => {
            resolve({
              body: Buffer.concat(chunks, bytes),
              contentType: upstreamResponse.headers["content-type"],
              statusCode: upstreamResponse.statusCode,
            });
          });
        },
      );
      upstream.once("timeout", () => upstream.destroy(new Error("UPSTREAM_TIMEOUT")));
      upstream.once("error", reject);
      upstream.end(body);
    });

  const server = createServer(async (request, response) => {
    const rejectRequest = (status, code) => {
      state.rejected += 1;
      safeLog(writeLog, { code, event: "request-rejected", status });
      respond(response, status, code);
    };
    if (request.method !== "POST") return rejectRequest(405, "METHOD_NOT_ALLOWED");
    if (request.url !== "/v1/responses") return rejectRequest(404, "PATH_NOT_ALLOWED");
    if (request.headers["content-type"] !== JSON_CONTENT_TYPE) {
      return rejectRequest(415, "CONTENT_TYPE_NOT_ALLOWED");
    }
    const length = exactContentLength(request, GATEWAY_MAX_BODY_BYTES);
    if (length.error === "TRANSFER_ENCODING") return rejectRequest(400, length.error);
    if (length.error === "CONTENT_LENGTH_REQUIRED") return rejectRequest(411, length.error);
    if (length.error === "BODY_TOO_LARGE") return rejectRequest(413, length.error);
    if (request.headers.authorization !== `Bearer ${attemptToken}`) {
      return rejectRequest(401, "ATTEMPT_TOKEN_INVALID");
    }

    let body;
    try {
      body = await readBoundedBody(request, length.value, GATEWAY_MAX_BODY_BYTES);
      const parsed = JSON.parse(body.toString("utf8"));
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("BODY_NOT_OBJECT");
      }
    } catch {
      return rejectRequest(400, "BODY_INVALID");
    }

    // Reserve synchronously after complete body validation and before upstream work begins.
    if (state.forwarded >= requestBudget) return rejectRequest(429, "REQUEST_BUDGET_EXHAUSTED");
    state.forwarded += 1;
    state.reserved = state.forwarded >= requestBudget;
    const requestSha256 = createHash("sha256").update(body).digest("hex");
    safeLog(writeLog, {
      event: "request-reserved",
      forwarded: state.forwarded,
      request_budget: requestBudget,
      request_sha256: requestSha256,
    });
    try {
      const upstream = await forward(body);
      const contentType = allowedUpstreamContentType(upstream.contentType);
      if (
        upstream.statusCode !== 200 ||
        contentType === null ||
        upstream.body.length > GATEWAY_RESPONSE_BYTES
      ) {
        throw new Error("UPSTREAM_RESPONSE_INVALID");
      }
      safeLog(writeLog, {
        bytes: upstream.body.length,
        content_type: contentType,
        event: "response-forwarded",
        request_sha256: requestSha256,
        status: upstream.statusCode,
      });
      if (contentType === JSON_CONTENT_TYPE) {
        respond(response, 200, null, JSON.parse(upstream.body.toString("utf8")));
      } else {
        respondBytes(response, 200, SSE_CONTENT_TYPE, upstream.body);
      }
    } catch {
      state.upstreamFailures += 1;
      safeLog(writeLog, { event: "upstream-failure", upstream_failures: state.upstreamFailures });
      respond(response, 502, "UPSTREAM_FAILURE");
    }
  });

  return {
    server,
    snapshot() {
      return { ...state };
    },
  };
}

async function readOneLine(path, pattern, label) {
  const value = (await readFile(path, "utf8")).replace(/\n$/u, "");
  if (!pattern.test(value)) throw new Error(`${label} file is invalid`);
  return value;
}

export async function startGatewayFromEnvironment({
  environment = process.env,
  writeLog = (line) => process.stdout.write(line),
} = {}) {
  const attemptToken = await readOneLine(
    environment.GATEWAY_ATTEMPT_TOKEN_FILE,
    TOKEN_PATTERN,
    "attempt token",
  );
  const upstreamCredential = await readOneLine(
    environment.GATEWAY_UPSTREAM_CREDENTIAL_FILE,
    CREDENTIAL_PATTERN,
    "upstream credential",
  );
  const runId = environment.GATEWAY_RUN_ID;
  if (!/^(?:gateway|codex-gateway|codex-tool-loop)-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u.test(runId ?? "")) {
    throw new Error("run id is invalid");
  }
  const upstreamHost = environment.GATEWAY_UPSTREAM_HOST;
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/u.test(upstreamHost ?? "")) {
    throw new Error("upstream host is invalid");
  }
  const rawRequestBudget = environment.GATEWAY_REQUEST_BUDGET;
  const requestBudget = rawRequestBudget === undefined
    ? 1
    : validateRequestBudget(/^[0-9]+$/u.test(rawRequestBudget) ? Number(rawRequestBudget) : NaN);
  const gateway = createGatewayServer({
    attemptToken,
    upstreamCredential,
    upstreamHost,
    requestBudget,
    writeLog,
  });
  await new Promise((resolve, reject) => {
    gateway.server.once("error", reject);
    gateway.server.listen(8080, "0.0.0.0", resolve);
  });
  safeLog(writeLog, {
    credential_sha256: createHash("sha256").update(upstreamCredential).digest("hex"),
    event: "gateway-ready",
    request_budget: requestBudget,
    run_id: runId,
  });
  const stop = () => gateway.server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return gateway;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startGatewayFromEnvironment().catch(() => {
    process.stderr.write('{"error":"gateway configuration failed"}\n');
    process.exitCode = 78;
  });
}
