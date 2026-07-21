import { readdirSync, readFileSync } from "node:fs";

const entries = readdirSync(".", { withFileTypes: true })
  .map((entry) => entry.name)
  .filter((name) => name !== ".git")
  .sort();
const expectedEntries = [".brain-task.md", ".brain-witness", "message.txt"];
if (JSON.stringify(entries) !== JSON.stringify(expectedEntries)) process.exit(10);
if (readFileSync("message.txt", "utf8") !== "after\n") process.exit(11);
if (!/^[a-f0-9]{64}\n$/u.test(readFileSync(".brain-witness", "utf8"))) process.exit(12);
if (!readFileSync(".brain-task.md", "utf8").includes("limited to `message.txt`")) process.exit(13);
process.stdout.write("synthetic tool-loop patch accepted\n");
