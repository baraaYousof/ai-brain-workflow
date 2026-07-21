import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { buildOrientationMap } from "../src/benchmark/orientation-map.mjs";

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
  console.log("Usage: node scripts/build-orientation-map.mjs --repo <path> --output <path>");
}

try {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    usage();
  } else {
    if (!options.repo || !options.output) {
      usage();
      throw new Error("--repo and --output are required");
    }
    const repositoryRoot = await realpath(resolve(options.repo));
    const outputPath = resolve(options.output);
    const outputRelativeToRepository = relative(repositoryRoot, outputPath);
    if (!outputRelativeToRepository.startsWith("..") && !isAbsolute(outputRelativeToRepository)) {
      throw new Error("Orientation output must be outside the mapped repository");
    }

    const map = await buildOrientationMap(repositoryRoot);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(map, null, 2)}\n`, "utf8");
    console.log(
      JSON.stringify(
        {
          output: outputPath,
          repository: map.repository,
          files: map.files.length,
          directories: map.directories.length,
          artifact_sha256: map.artifact_sha256,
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
