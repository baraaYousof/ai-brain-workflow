#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CoreVaultSyncError, syncCoreVault } from "../src/integrations/vault-sync.mjs";

const HELP = `AI Development Brain personal-vault sync 0.1.0

Usage:
  node scripts/sync-vault.mjs --target <personal-vault-directory> [--apply]

The default is a read-only plan. --apply copies only files committed in the raw core vault.
Shared paths are updated; personal-only files are never inspected or deleted.`;

function invalid(message) {
  throw new CoreVaultSyncError("INVALID_ARGUMENT", message);
}

function parse(arguments_) {
  if (arguments_.length === 0 || ["help", "--help", "-h"].includes(arguments_[0])) return { help: true };
  let target = null;
  let apply = false;
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--apply") {
      if (apply) invalid("--apply may be provided only once");
      apply = true;
    } else if (argument === "--target") {
      if (target !== null) invalid("--target may be provided only once");
      if (index + 1 >= arguments_.length || arguments_[index + 1].startsWith("--")) invalid("--target requires a value");
      target = arguments_[index + 1];
      index += 1;
    } else {
      invalid(`unknown argument: ${argument}`);
    }
  }
  if (!target) invalid("--target is required");
  return { apply, target };
}

try {
  const options = parse(process.argv.slice(2));
  if (options.help) process.stdout.write(`${HELP}\n`);
  else {
    const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
    const result = await syncCoreVault({
      sourceRepositoryRoot: repositoryRoot,
      targetVaultRoot: resolve(process.cwd(), options.target),
      apply: options.apply,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  process.stderr.write(`${JSON.stringify({
    kind: "brain-core-vault-sync-error",
    authority: "user-requested-local-integration",
    acceptance_effect: null,
    canonical_memory_write: false,
    error: {
      code: error instanceof CoreVaultSyncError ? error.code : "VAULT_SYNC_FAILURE",
      message: error instanceof CoreVaultSyncError ? error.message : "personal-vault sync failed",
    },
  })}\n`);
  process.exitCode = error instanceof CoreVaultSyncError ? 2 : 1;
}
