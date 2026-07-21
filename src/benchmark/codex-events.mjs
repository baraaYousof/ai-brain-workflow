import { StringDecoder } from "node:string_decoder";

const KNOWN_USAGE_FIELDS = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
];

export class CodexProtocolError extends Error {
  constructor(code, message, details = {}) {
    super(message, details.cause ? { cause: details.cause } : undefined);
    this.name = "CodexProtocolError";
    this.code = code;
    this.lineNumber = details.lineNumber ?? null;
  }
}

function requireObject(value, code, message, lineNumber) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CodexProtocolError(code, message, { lineNumber });
  }
}

function captureUsage(usage, lineNumber, { requireKnownFields, eventType }) {
  requireObject(usage, "INVALID_USAGE", `${eventType} has an invalid usage object`, lineNumber);
  const raw = structuredClone(usage);
  const anomalies = [];
  for (const field of KNOWN_USAGE_FIELDS) {
    if (!Object.hasOwn(usage, field)) {
      if (requireKnownFields) {
        throw new CodexProtocolError(
          "INVALID_USAGE",
          `${eventType} usage.${field} is required for the pinned CLI protocol`,
          { lineNumber },
        );
      }
      continue;
    }
    const value = usage[field];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new CodexProtocolError(
        "INVALID_USAGE",
        `${eventType} usage.${field} must be a non-negative safe integer`,
        { lineNumber },
      );
    }
  }
  if (
    Number.isSafeInteger(usage.cached_input_tokens) &&
    Number.isSafeInteger(usage.input_tokens) &&
    usage.cached_input_tokens > usage.input_tokens
  ) {
    anomalies.push({
      code: "CACHED_INPUT_EXCEEDS_INPUT",
      message:
        "cached_input_tokens exceeds input_tokens; preserve both raw values until CLI semantics are pinned",
    });
  }
  return {
    raw,
    unknownFields: Object.keys(usage)
      .filter((field) => !KNOWN_USAGE_FIELDS.includes(field))
      .sort(),
    anomalies,
  };
}

export class CodexEventCollector {
  constructor({ maxEvents = 100_000 } = {}) {
    if (!Number.isInteger(maxEvents) || maxEvents < 1) {
      throw new TypeError("maxEvents must be a positive integer");
    }
    this.maxEvents = maxEvents;
    this.eventCount = 0;
    this.counts = {};
    this.threadId = null;
    this.turnStarted = false;
    this.terminalType = null;
    this.usage = null;
    this.usageUnknownFields = [];
    this.usageAnomalies = [];
    this.lastAgentMessage = null;
    this.errors = [];
    this.unknownTypes = new Set();
  }

  acceptLine(line, lineNumber) {
    if (typeof line !== "string") throw new TypeError("line must be a string");
    if (line.trim() === "") return null;

    let event;
    try {
      event = JSON.parse(line);
    } catch (cause) {
      throw new CodexProtocolError("MALFORMED_JSONL", `Invalid JSON on JSONL line ${lineNumber}`, {
        lineNumber,
        cause,
      });
    }
    this.accept(event, lineNumber);
    return event;
  }

  accept(event, lineNumber = null) {
    requireObject(event, "INVALID_EVENT", "Codex event must be a JSON object", lineNumber);
    if (typeof event.type !== "string" || event.type === "") {
      throw new CodexProtocolError("INVALID_EVENT", "Codex event is missing a string type", {
        lineNumber,
      });
    }
    if (this.terminalType) {
      throw new CodexProtocolError(
        "INVALID_SEQUENCE",
        `event ${event.type} occurred after terminal event ${this.terminalType}`,
        { lineNumber },
      );
    }
    this.eventCount += 1;
    if (this.eventCount > this.maxEvents) {
      throw new CodexProtocolError("EVENT_LIMIT", `Codex emitted more than ${this.maxEvents} events`, {
        lineNumber,
      });
    }
    this.counts[event.type] = (this.counts[event.type] ?? 0) + 1;

    switch (event.type) {
      case "thread.started":
        if (
          this.threadId !== null ||
          this.turnStarted ||
          typeof event.thread_id !== "string" ||
          event.thread_id === ""
        ) {
          throw new CodexProtocolError(
            "INVALID_SEQUENCE",
            "thread.started must occur once with a non-empty thread_id",
            { lineNumber },
          );
        }
        this.threadId = event.thread_id;
        break;
      case "turn.started":
        if (!this.threadId || this.turnStarted) {
          throw new CodexProtocolError("INVALID_SEQUENCE", "turn.started occurred out of sequence", {
            lineNumber,
          });
        }
        this.turnStarted = true;
        break;
      case "item.completed":
        if (!this.threadId || !this.turnStarted) {
          throw new CodexProtocolError(
            "INVALID_SEQUENCE",
            "item.completed occurred before thread.started and turn.started",
            { lineNumber },
          );
        }
        if (event.item?.type === "agent_message" && typeof event.item.text === "string") {
          this.lastAgentMessage = event.item.text;
        }
        break;
      case "turn.completed":
        if (!this.turnStarted || !this.threadId) {
          throw new CodexProtocolError(
            "INVALID_SEQUENCE",
            "turn.completed occurred before thread.started and turn.started",
            { lineNumber },
          );
        }
        {
          const usage = captureUsage(event.usage, lineNumber, {
            requireKnownFields: true,
            eventType: "turn.completed",
          });
          this.usage = usage.raw;
          this.usageUnknownFields = usage.unknownFields;
          this.usageAnomalies = usage.anomalies;
        }
        this.terminalType = event.type;
        break;
      case "turn.failed":
        if (!this.turnStarted || !this.threadId) {
          throw new CodexProtocolError(
            "INVALID_SEQUENCE",
            "turn.failed occurred before thread.started and turn.started",
            { lineNumber },
          );
        }
        if (event.usage !== undefined) {
          const usage = captureUsage(event.usage, lineNumber, {
            requireKnownFields: false,
            eventType: "turn.failed",
          });
          this.usage = usage.raw;
          this.usageUnknownFields = usage.unknownFields;
          this.usageAnomalies = usage.anomalies;
        }
        this.terminalType = event.type;
        break;
      case "error":
        this.errors.push(event);
        break;
      default:
        if (event.type.startsWith("item.")) {
          if (!this.threadId || !this.turnStarted) {
            throw new CodexProtocolError(
              "INVALID_SEQUENCE",
              `${event.type} occurred before thread.started and turn.started`,
              { lineNumber },
            );
          }
        } else {
          this.unknownTypes.add(event.type);
        }
    }
  }

  finalize({ exitCode, signal = null, timedOut = false }) {
    if (!Number.isInteger(exitCode) && exitCode !== null) {
      throw new TypeError("exitCode must be an integer or null");
    }
    if (timedOut) {
      return this.#summary("timed_out", exitCode, signal);
    }
    if (!this.terminalType) {
      if (this.errors.length > 0 && exitCode !== 0) {
        return this.#summary("failed", exitCode, signal);
      }
      throw new CodexProtocolError(
        "MISSING_TERMINAL_EVENT",
        "Codex exited without turn.completed, turn.failed, or a failing error event",
      );
    }
    if (this.terminalType === "turn.completed" && exitCode === 0) {
      return this.#summary("completed", exitCode, signal);
    }
    return this.#summary("failed", exitCode, signal);
  }

  #summary(status, exitCode, signal) {
    return {
      status,
      exit_code: exitCode,
      signal,
      thread_id: this.threadId,
      terminal_event: this.terminalType,
      event_count: this.eventCount,
      event_counts: { ...this.counts },
      usage: this.usage ? structuredClone(this.usage) : null,
      usage_unknown_fields: [...this.usageUnknownFields],
      usage_anomalies: this.usageAnomalies.map((anomaly) => ({ ...anomaly })),
      last_agent_message: this.lastAgentMessage,
      error_events: [...this.errors],
      unknown_event_types: Array.from(this.unknownTypes).sort(),
    };
  }
}

export class JsonlDecoder {
  constructor({ onLine, maxLineBytes = 2_000_000 } = {}) {
    if (typeof onLine !== "function") throw new TypeError("onLine callback is required");
    if (!Number.isInteger(maxLineBytes) || maxLineBytes < 1) {
      throw new TypeError("maxLineBytes must be a positive integer");
    }
    this.onLine = onLine;
    this.maxLineBytes = maxLineBytes;
    this.decoder = new StringDecoder("utf8");
    this.buffer = "";
    this.lineNumber = 0;
    this.ended = false;
  }

  push(chunk) {
    if (this.ended) throw new CodexProtocolError("STREAM_ENDED", "Cannot push after JSONL end");
    this.buffer += this.decoder.write(chunk);
    this.#drain(false);
  }

  end(chunk) {
    if (this.ended) throw new CodexProtocolError("STREAM_ENDED", "JSONL stream ended twice");
    if (chunk !== undefined) this.buffer += this.decoder.write(chunk);
    this.buffer += this.decoder.end();
    this.#drain(true);
    this.ended = true;
  }

  #drain(final) {
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const rawLine = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      this.#emit(rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine);
      newlineIndex = this.buffer.indexOf("\n");
    }
    if (Buffer.byteLength(this.buffer, "utf8") > this.maxLineBytes) {
      throw new CodexProtocolError(
        "LINE_LIMIT",
        `JSONL line exceeds ${this.maxLineBytes} bytes`,
        { lineNumber: this.lineNumber + 1 },
      );
    }
    if (final && this.buffer !== "") {
      this.#emit(this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer);
      this.buffer = "";
    }
  }

  #emit(line) {
    this.lineNumber += 1;
    if (Buffer.byteLength(line, "utf8") > this.maxLineBytes) {
      throw new CodexProtocolError(
        "LINE_LIMIT",
        `JSONL line exceeds ${this.maxLineBytes} bytes`,
        { lineNumber: this.lineNumber },
      );
    }
    this.onLine(line, this.lineNumber);
  }
}
