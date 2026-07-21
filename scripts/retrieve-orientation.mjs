import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatOrientationPacket,
  retrieveOrientation,
} from "../src/benchmark/orientation-retrieval.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaultConfigPath = resolve(scriptDirectory, "..", "benchmark", "retrieval-config.json");

function parseArguments(arguments_) {
  const values = {};
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (!argument.startsWith("--")) throw new Error(`Unexpected argument: ${argument}`);
    const equalsIndex = argument.indexOf("=");
    if (equalsIndex !== -1) {
      values[argument.slice(2, equalsIndex)] = argument.slice(equalsIndex + 1);
    } else {
      const value = arguments_[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${argument}`);
      values[argument.slice(2)] = value;
      index += 1;
    }
  }
  return values;
}

function usage() {
  console.log(
    "Usage: node scripts/retrieve-orientation.mjs --map <path> --query-file <path> --output <path> [--config <path>] [--format json|markdown]",
  );
}

try {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    usage();
  } else {
    if (!options.map || !options["query-file"] || !options.output) {
      usage();
      throw new Error("--map, --query-file, and --output are required");
    }
    const format = options.format ?? "json";
    if (!["json", "markdown"].includes(format)) throw new Error("--format must be json or markdown");

    const map = JSON.parse(await readFile(resolve(options.map), "utf8"));
    const query = await readFile(resolve(options["query-file"]), "utf8");
    const config = JSON.parse(
      await readFile(resolve(options.config ?? defaultConfigPath), "utf8"),
    );
    const packet = retrieveOrientation(map, query, config);
    const outputPath = resolve(options.output);
    const output =
      format === "markdown"
        ? formatOrientationPacket(packet)
        : `${JSON.stringify(packet, null, 2)}\n`;
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, output, "utf8");
    console.log(
      JSON.stringify(
        {
          output: outputPath,
          format,
          slices: packet.slices.length,
          estimated_context_tokens: packet.estimated_context_tokens,
          packet_sha256: packet.packet_sha256,
        },
        null,
        2,
      ),
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
