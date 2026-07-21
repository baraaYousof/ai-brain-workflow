import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CONFIG_VERSION = 1;
const MAX_CONFIG_BYTES = 4_096;

export const BUNDLED_BRAIN_VAULT_ROOT = fileURLToPath(new URL("../../vault/", import.meta.url));

export class VaultRoutingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "VaultRoutingError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new VaultRoutingError(code, message);
}

function configuredValue(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function defaultVaultConfigPath({ environment = process.env, homeDirectory = homedir(), cwd = process.cwd() } = {}) {
  const override = configuredValue(environment.AI_BRAIN_CONFIG);
  if (override) return resolve(cwd, override);
  if (typeof homeDirectory !== "string" || !isAbsolute(homeDirectory)) {
    fail("INVALID_VAULT_CONFIG", "the user home directory is unavailable for Brain vault configuration");
  }
  return join(homeDirectory, ".ai-development-brain", "config.json");
}

async function configuredVaultFromFile({ configPath, configPathExplicit }) {
  const metadata = await lstat(configPath).catch((error) => {
    if (error?.code === "ENOENT") return null;
    fail("INVALID_VAULT_CONFIG", "the Brain vault configuration cannot be inspected");
  });
  if (!metadata) {
    if (configPathExplicit) fail("VAULT_CONFIG_NOT_FOUND", "AI_BRAIN_CONFIG points to a missing file");
    return null;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_CONFIG_BYTES) {
    fail("INVALID_VAULT_CONFIG", "the Brain vault configuration must be one small regular file");
  }

  const bytes = await readFile(configPath).catch(() => {
    fail("INVALID_VAULT_CONFIG", "the Brain vault configuration cannot be read");
  });
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("INVALID_VAULT_CONFIG", "the Brain vault configuration must be valid UTF-8 JSON");
  }

  let config;
  try {
    config = JSON.parse(text);
  } catch {
    fail("INVALID_VAULT_CONFIG", "the Brain vault configuration must be valid UTF-8 JSON");
  }
  if (
    !config
    || Array.isArray(config)
    || typeof config !== "object"
    || config.version !== CONFIG_VERSION
    || !configuredValue(config.vault_root)
    || !isAbsolute(config.vault_root)
  ) {
    fail(
      "INVALID_VAULT_CONFIG",
      'the Brain vault configuration must contain {"version":1,"vault_root":"<absolute-path>"}',
    );
  }
  return resolve(config.vault_root);
}

function comparablePath(path) {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

async function validateSelectedVault(selectedVault, disallowedVaults) {
  const selected = await realpath(selectedVault).catch(() => resolve(selectedVault));
  for (const disallowedVault of disallowedVaults) {
    const disallowed = await realpath(disallowedVault).catch(() => resolve(disallowedVault));
    if (comparablePath(selected) === comparablePath(disallowed)) {
      fail("RAW_VAULT_FORBIDDEN", "private Brain workflows cannot use the bundled raw vault");
    }
  }
  return resolve(selectedVault);
}

export async function resolveWorkingVault({
  cwd = process.cwd(),
  environment = process.env,
  explicitVault,
  disallowedVaults = [],
  fallbackVault,
  homeDirectory,
  requireConfigured = false,
} = {}) {
  const explicit = configuredValue(explicitVault);
  if (explicit) return validateSelectedVault(resolve(cwd, explicit), disallowedVaults);

  const environmentVault = configuredValue(environment.AI_BRAIN_VAULT);
  if (environmentVault) return validateSelectedVault(resolve(cwd, environmentVault), disallowedVaults);

  const configPathExplicit = Boolean(configuredValue(environment.AI_BRAIN_CONFIG));
  const configPath = defaultVaultConfigPath({ environment, homeDirectory, cwd });
  const configuredVault = await configuredVaultFromFile({ configPath, configPathExplicit });
  if (configuredVault) return validateSelectedVault(configuredVault, disallowedVaults);

  if (requireConfigured) {
    fail(
      "VAULT_NOT_CONFIGURED",
      "a private working vault is required; use --vault, AI_BRAIN_VAULT, or ~/.ai-development-brain/config.json",
    );
  }

  const fallback = configuredValue(fallbackVault);
  if (!fallback) fail("VAULT_NOT_CONFIGURED", "no Brain vault is configured");
  return validateSelectedVault(resolve(cwd, fallback), disallowedVaults);
}
