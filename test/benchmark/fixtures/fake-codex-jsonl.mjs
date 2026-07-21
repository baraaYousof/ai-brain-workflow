const mode = process.argv[2] ?? "success";
let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;

if (mode === "success") {
  process.stdout.write('{"type":"thread.started","thread_id":"thread_fixture"}\n');
  process.stdout.write('{"type":"turn.started"}\n');
  process.stdout.write(
    `${JSON.stringify({
      type: "item.completed",
      item: { id: "item_1", type: "agent_message", text: `received:${prompt.length}` },
    })}\n`,
  );
  process.stdout.write(
    '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":20,"reasoning_output_tokens":5}}\n',
  );
  process.stderr.write("fixture diagnostic\n");
} else if (mode === "failed") {
  process.stdout.write('{"type":"error","message":"fixture failure"}\n');
  process.exitCode = 2;
} else if (mode === "malformed") {
  process.stdout.write("not-json\n");
} else if (mode === "missing-usage") {
  process.stdout.write('{"type":"thread.started","thread_id":"thread_fixture"}\n');
  process.stdout.write('{"type":"turn.started"}\n');
  process.stdout.write('{"type":"turn.completed"}\n');
} else if (mode === "hang") {
  setInterval(() => {}, 1_000);
  await new Promise(() => {});
} else if (mode === "partial-hang") {
  process.stdout.write('{"type":"item.completed"');
  setInterval(() => {}, 1_000);
  await new Promise(() => {});
} else {
  throw new Error(`Unknown fixture mode: ${mode}`);
}
