import { deepEqual, equal, match, throws } from "node:assert/strict";
import test from "node:test";
import {
  CodexEventCollector,
  CodexProtocolError,
  JsonlDecoder,
} from "../../src/benchmark/codex-events.mjs";

test("collector preserves every raw usage category and does not infer success from prose", () => {
  const collector = new CodexEventCollector();
  const events = [
    { type: "thread.started", thread_id: "thread_1" },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: "I am done" } },
    { type: "future.event", value: true },
    {
      type: "turn.completed",
      usage: {
        input_tokens: 100,
        cached_input_tokens: 60,
        output_tokens: 20,
        reasoning_output_tokens: 5,
        future_token_category: 7,
      },
    },
  ];
  events.forEach((event, index) => collector.accept(event, index + 1));
  const summary = collector.finalize({ exitCode: 0 });

  equal(summary.status, "completed");
  equal(summary.last_agent_message, "I am done");
  deepEqual(summary.usage, {
    input_tokens: 100,
    cached_input_tokens: 60,
    output_tokens: 20,
    reasoning_output_tokens: 5,
    future_token_category: 7,
  });
  deepEqual(summary.usage_unknown_fields, ["future_token_category"]);
  deepEqual(summary.usage_anomalies, []);
  deepEqual(summary.unknown_event_types, ["future.event"]);
});

test("collector rejects missing known usage but records unconfirmed overlap as an anomaly", () => {
  const missing = new CodexEventCollector();
  missing.accept({ type: "thread.started", thread_id: "thread_1" });
  missing.accept({ type: "turn.started" });
  throws(
    () => missing.accept({ type: "turn.completed" }),
    (error) => error instanceof CodexProtocolError && error.code === "INVALID_USAGE",
  );

  const overlap = new CodexEventCollector();
  overlap.accept({ type: "thread.started", thread_id: "thread_2" });
  overlap.accept({ type: "turn.started" });
  overlap.accept({
    type: "turn.completed",
    usage: {
      input_tokens: 10,
      cached_input_tokens: 11,
      output_tokens: 1,
      reasoning_output_tokens: 0,
    },
  });
  const summary = overlap.finalize({ exitCode: 0 });
  deepEqual(summary.usage_anomalies.map((anomaly) => anomaly.code), [
    "CACHED_INPUT_EXCEEDS_INPUT",
  ]);
});

test("failed turns preserve optional raw usage and must follow turn.started", () => {
  const invalid = new CodexEventCollector();
  throws(
    () => invalid.accept({ type: "turn.failed" }),
    (error) => error instanceof CodexProtocolError && error.code === "INVALID_SEQUENCE",
  );

  const collector = new CodexEventCollector();
  collector.accept({ type: "thread.started", thread_id: "thread_failed" });
  collector.accept({ type: "turn.started" });
  collector.accept({ type: "turn.failed", usage: { billed_tokens: 12 } });
  const summary = collector.finalize({ exitCode: 0 });
  equal(summary.status, "failed");
  deepEqual(summary.usage, { billed_tokens: 12 });
  deepEqual(summary.usage_unknown_fields, ["billed_tokens"]);
});

test("events after a terminal event cannot replace the final agent message", () => {
  const collector = new CodexEventCollector();
  collector.accept({ type: "thread.started", thread_id: "thread_terminal" });
  collector.accept({ type: "turn.started" });
  collector.accept({ type: "item.completed", item: { type: "agent_message", text: "final" } });
  collector.accept({
    type: "turn.completed",
    usage: {
      input_tokens: 1,
      cached_input_tokens: 0,
      output_tokens: 1,
      reasoning_output_tokens: 0,
    },
  });
  throws(
    () =>
      collector.accept({
        type: "item.completed",
        item: { type: "agent_message", text: "late replacement" },
      }),
    (error) => error instanceof CodexProtocolError && error.code === "INVALID_SEQUENCE",
  );
  equal(collector.lastAgentMessage, "final");
});

test("JSONL decoder handles chunk and UTF-8 boundaries", () => {
  const lines = [];
  const decoder = new JsonlDecoder({ onLine: (line, number) => lines.push([number, line]) });
  const input = Buffer.from('{"text":"brain 🧠"}\r\n{"text":"second"}', "utf8");
  const emojiOffset = input.indexOf(Buffer.from("🧠"));
  decoder.push(input.subarray(0, emojiOffset + 1));
  decoder.push(input.subarray(emojiOffset + 1, emojiOffset + 3));
  decoder.end(input.subarray(emojiOffset + 3));

  deepEqual(lines, [
    [1, '{"text":"brain 🧠"}'],
    [2, '{"text":"second"}'],
  ]);
});

test("JSONL decoder enforces the line limit even when a full line arrives in one chunk", () => {
  const decoder = new JsonlDecoder({ onLine: () => {}, maxLineBytes: 4 });
  throws(
    () => decoder.push("12345\n"),
    (error) => error instanceof CodexProtocolError && error.code === "LINE_LIMIT",
  );
});

test("malformed JSONL and missing terminal events are protocol failures", () => {
  const collector = new CodexEventCollector();
  throws(
    () => collector.acceptLine("not-json", 7),
    (error) => {
      equal(error.code, "MALFORMED_JSONL");
      equal(error.lineNumber, 7);
      match(error.message, /line 7/);
      return true;
    },
  );
  throws(
    () => collector.finalize({ exitCode: 0 }),
    (error) => error.code === "MISSING_TERMINAL_EVENT",
  );
});

test("collector enforces its event bound", () => {
  const collector = new CodexEventCollector({ maxEvents: 1 });
  collector.accept({ type: "thread.started", thread_id: "thread_limit" });
  throws(
    () => collector.accept({ type: "turn.started" }),
    (error) => error instanceof CodexProtocolError && error.code === "EVENT_LIMIT",
  );
});
