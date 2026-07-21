import { equal, rejects } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import {
  VaultRoutingError,
  defaultVaultConfigPath,
  resolveWorkingVault,
} from "../../src/integrations/vault-routing.mjs";

const temporaryRoots = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function temporaryRoot(prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

async function writeConfig(path, vaultRoot) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ version: 1, vault_root: vaultRoot })}\n`, "utf8");
}

function hasCode(code) {
  return (error) => error instanceof VaultRoutingError && error.code === code;
}

test("durable user configuration routes a process that inherited no Brain environment", async () => {
  const home = await temporaryRoot("ai-brain-routing-home-");
  const vault = await temporaryRoot("ai-brain-routing-vault-");
  const configPath = defaultVaultConfigPath({ environment: {}, homeDirectory: home, cwd: home });
  await writeConfig(configPath, vault);

  equal(await resolveWorkingVault({ cwd: home, environment: {}, homeDirectory: home, requireConfigured: true }), vault);
});

test("explicit argument and environment overrides remain intentional and ordered", async () => {
  const root = await temporaryRoot("ai-brain-routing-order-");
  const configured = join(root, "configured");
  const environmentVault = join(root, "environment");
  const explicit = join(root, "explicit");
  await writeConfig(defaultVaultConfigPath({ environment: {}, homeDirectory: root, cwd: root }), configured);

  equal(
    await resolveWorkingVault({ cwd: root, environment: { AI_BRAIN_VAULT: environmentVault }, homeDirectory: root }),
    environmentVault,
  );
  equal(
    await resolveWorkingVault({
      cwd: root,
      environment: { AI_BRAIN_VAULT: environmentVault },
      explicitVault: explicit,
      homeDirectory: root,
    }),
    explicit,
  );
});

test("private workflows fail closed while read-only context may use its bundled fallback", async () => {
  const home = await temporaryRoot("ai-brain-routing-empty-");
  const fallback = join(home, "bundled-vault");

  await rejects(
    resolveWorkingVault({ cwd: home, environment: {}, homeDirectory: home, requireConfigured: true }),
    hasCode("VAULT_NOT_CONFIGURED"),
  );
  equal(
    await resolveWorkingVault({ cwd: home, environment: {}, fallbackVault: fallback, homeDirectory: home }),
    fallback,
  );
  await rejects(
    resolveWorkingVault({
      cwd: home,
      disallowedVaults: [fallback],
      environment: { AI_BRAIN_VAULT: fallback },
      homeDirectory: home,
      requireConfigured: true,
    }),
    hasCode("RAW_VAULT_FORBIDDEN"),
  );
});

test("an explicit missing or malformed configuration never degrades to the raw fallback", async () => {
  const root = await temporaryRoot("ai-brain-routing-invalid-");
  const missing = join(root, "missing.json");
  const malformed = join(root, "malformed.json");
  await writeFile(malformed, "{not-json}\n", "utf8");

  await rejects(
    resolveWorkingVault({
      cwd: root,
      environment: { AI_BRAIN_CONFIG: missing },
      fallbackVault: join(root, "raw"),
    }),
    hasCode("VAULT_CONFIG_NOT_FOUND"),
  );
  await rejects(
    resolveWorkingVault({
      cwd: root,
      environment: { AI_BRAIN_CONFIG: malformed },
      fallbackVault: join(root, "raw"),
    }),
    hasCode("INVALID_VAULT_CONFIG"),
  );
});
