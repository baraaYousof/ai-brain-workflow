import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const CREDENTIAL_PATTERN = /^brain-upstream-secret-v1-[a-f0-9]{64}$/u;
const JSON_CONTENT_TYPE = "application/json";
const MAX_BODY_BYTES = 65_536;

function respond(response, statusCode, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-length": String(body.length),
    "content-type": JSON_CONTENT_TYPE,
  });
  response.end(body);
}

export function createFakeUpstreamServer({
  upstreamCredential,
  writeLog = (line) => process.stdout.write(line),
} = {}) {
  if (!CREDENTIAL_PATTERN.test(upstreamCredential ?? "")) throw new Error("invalid credential");
  const credentialSha256 = createHash("sha256").update(upstreamCredential).digest("hex");
  let acceptedRequests = 0;
  const server = createServer(async (request, response) => {
    const reject = (status, code) => {
      writeLog(`${JSON.stringify({ code, event: "upstream-rejected", status })}\n`);
      respond(response, status, { error: { code }, kind: "fake-upstream-error" });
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
    if (declared > MAX_BODY_BYTES) return reject(413, "BODY_TOO_LARGE");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES || bytes > declared) return reject(413, "BODY_TOO_LARGE");
      chunks.push(chunk);
    }
    if (bytes !== declared) return reject(400, "BODY_LENGTH_MISMATCH");
    try {
      const value = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
      if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error();
    } catch {
      return reject(400, "BODY_INVALID");
    }
    acceptedRequests += 1;
    writeLog(
      `${JSON.stringify({
        accepted_requests: acceptedRequests,
        credential_sha256: credentialSha256,
        event: "upstream-accepted",
        received_header_names: Object.keys(request.headers).sort(),
      })}\n`,
    );
    respond(response, 200, {
      id: "fake-response",
      kind: "fake-model-response",
      ok: true,
    });
  });
  return { server, snapshot: () => ({ acceptedRequests, credentialSha256 }) };
}

export async function startFakeUpstreamFromEnvironment({
  environment = process.env,
  writeLog = (line) => process.stdout.write(line),
} = {}) {
  const upstreamCredential = (
    await readFile(environment.UPSTREAM_CREDENTIAL_FILE, "utf8")
  ).replace(/\n$/u, "");
  if (!CREDENTIAL_PATTERN.test(upstreamCredential)) throw new Error("credential file is invalid");
  const runId = environment.UPSTREAM_RUN_ID;
  if (!/^gateway-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u.test(runId ?? "")) {
    throw new Error("run id is invalid");
  }
  const upstream = createFakeUpstreamServer({ upstreamCredential, writeLog });
  await new Promise((resolve, reject) => {
    upstream.server.once("error", reject);
    upstream.server.listen(8090, "0.0.0.0", resolve);
  });
  writeLog(
    `${JSON.stringify({
      credential_sha256: upstream.snapshot().credentialSha256,
      event: "upstream-ready",
      run_id: runId,
    })}\n`,
  );
  const stop = () => upstream.server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return upstream;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startFakeUpstreamFromEnvironment().catch(() => {
    process.stderr.write('{"error":"upstream configuration failed"}\n');
    process.exitCode = 78;
  });
}
