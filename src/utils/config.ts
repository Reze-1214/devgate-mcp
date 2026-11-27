import * as fs from "node:fs";
import * as os from "node:os";
import type {
  DefaultsConfig,
  DevgateConfig,
  PresetCommandConfig,
  RedactionConfig,
  TelegramConfig,
} from "../types/config";
import { checkConfigPermissions, getXdgPaths, type WritableLog } from "./paths";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function parseAndValidateConfig(tomlText: string): DevgateConfig {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(tomlText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Invalid TOML syntax: ${detail}`);
  }
  return validateConfig(parsed);
}

export function validateConfig(raw: unknown): DevgateConfig {
  if (!isPlainObject(raw)) {
    throw new ConfigError("Config root must be a TOML table");
  }

  const hostLabel = readOptionalNonEmptyString(raw, "host_label", os.hostname(), "root");
  const channelRaw = readOptionalNonEmptyString(raw, "channel", "telegram", "root");
  if (channelRaw !== "telegram") {
    throw new ConfigError(`Unsupported channel "${channelRaw}"; only "telegram" is supported`);
  }

  return {
    host_label: hostLabel,
    channel: "telegram",
    telegram: validateTelegramConfig(raw.telegram),
    defaults: validateDefaultsConfig(raw.defaults),
    redaction: validateRedactionConfig(raw.redaction),
    commands: validateCommandsConfig(raw.commands),
  };
}

export function loadConfig(configPath?: string, stderr?: WritableLog): DevgateConfig {
  const resolvedPath = configPath ?? getXdgPaths().configPath;
  let content: string;
  try {
    content = fs.readFileSync(resolvedPath, "utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Failed to read config at ${resolvedPath}: ${detail}`);
  }

  checkConfigPermissions(resolvedPath, stderr);
  return parseAndValidateConfig(content);
}

function validateTelegramConfig(raw: unknown): TelegramConfig {
  if (!isPlainObject(raw)) {
    throw new ConfigError("Missing required [telegram] section");
  }

  const botToken = readRequiredNonEmptyString(raw, "bot_token", "telegram");
  const allowedChatId = readRequiredNonEmptyString(raw, "allowed_chat_id", "telegram");
  if (!/^-?\d+$/.test(allowedChatId)) {
    throw new ConfigError("telegram.allowed_chat_id must be a numeric string");
  }

  const pollTimeoutSec = readOptionalNumber(raw, "poll_timeout_sec", 30, 1, true, "telegram");

  return {
    bot_token: botToken,
    allowed_chat_id: allowedChatId,
    poll_timeout_sec: pollTimeoutSec,
  };
}

function validateDefaultsConfig(raw: unknown): DefaultsConfig {
  if (raw === undefined) {
    return { approval_timeout_sec: 300, ask_timeout_sec: 300, log_tail_lines: 25, min_duration_sec: 0 };
  }
  if (!isPlainObject(raw)) throw new ConfigError("[defaults] must be a table");
  return {
    approval_timeout_sec: readOptionalNumber(raw, "approval_timeout_sec", 300, 1, false, "defaults"),
    ask_timeout_sec: readOptionalNumber(raw, "ask_timeout_sec", 300, 1, false, "defaults"),
    log_tail_lines: readOptionalNumber(raw, "log_tail_lines", 25, 1, true, "defaults"),
    min_duration_sec: readOptionalNumber(raw, "min_duration_sec", 0, 0, false, "defaults"),
  };
}

function validateRedactionConfig(raw: unknown): RedactionConfig {
  if (raw === undefined) {
    return { enabled: true, harvest_dotenv: true, min_env_secret_length: 8, entropy_threshold: 3.8, custom_patterns: [] };
  }
  if (!isPlainObject(raw)) throw new ConfigError("[redaction] must be a table");
  return {
    enabled: readOptionalBoolean(raw, "enabled", true, "redaction"),
    harvest_dotenv: readOptionalBoolean(raw, "harvest_dotenv", true, "redaction"),
    min_env_secret_length: readOptionalNumber(raw, "min_env_secret_length", 8, 1, true, "redaction"),
    entropy_threshold: readOptionalNumber(raw, "entropy_threshold", 3.8, 0, false, "redaction"),
    custom_patterns: readOptionalRegexList(raw, "custom_patterns", "redaction"),
  };
}

function validateCommandsConfig(raw: unknown): Record<string, PresetCommandConfig> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) {
    throw new ConfigError("[commands] must be a table");
  }
  const commands: Record<string, PresetCommandConfig> = {};
  for (const [name, entry] of Object.entries(raw)) {
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name)) {
      throw new ConfigError(`commands.${name} has invalid preset name (expected 1-32 [a-zA-Z0-9_-])`);
    }
    if (typeof entry === "string") {
      if (entry.trim().length === 0) throw new ConfigError(`commands.${name} cannot be empty`);
      commands[name] = { cmd: entry.trim(), timeout_sec: 60 };
      continue;
    }
    if (!isPlainObject(entry)) {
      throw new ConfigError(`commands.${name} must be a command string or table`);
    }
    const cmd = readRequiredNonEmptyString(entry, "cmd", `commands.${name}`);
    const timeoutSec = readOptionalNumber(entry, "timeout_sec", 60, 1, true, `commands.${name}`);
    const cwdRaw = entry.cwd;
    if (cwdRaw !== undefined && (typeof cwdRaw !== "string" || cwdRaw.trim().length === 0)) {
      throw new ConfigError(`commands.${name}.cwd must be a non-empty string`);
    }
    commands[name] = {
      cmd,
      timeout_sec: timeoutSec,
      ...(typeof cwdRaw === "string" ? { cwd: cwdRaw.trim() } : {}),
    };
  }
  return commands;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredNonEmptyString(
  obj: Record<string, unknown>,
  key: string,
  section: string,
): string {
  const val = obj[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new ConfigError(`${section}.${key} must be a non-empty string`);
  }
  return val.trim();
}

function readOptionalNonEmptyString(
  obj: Record<string, unknown>,
  key: string,
  fallback: string,
  section: string,
): string {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new ConfigError(`${section}.${key} must be a non-empty string`);
  }
  return val.trim();
}

function readOptionalBoolean(
  obj: Record<string, unknown>,
  key: string,
  fallback: boolean,
  section: string,
): boolean {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (typeof val !== "boolean") {
    throw new ConfigError(`${section}.${key} must be a boolean`);
  }
  return val;
}

function readOptionalNumber(
  obj: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  integer: boolean,
  section: string,
): number {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new ConfigError(`${section}.${key} must be a finite number`);
  }
  if (integer && !Number.isInteger(val)) {
    throw new ConfigError(`${section}.${key} must be an integer`);
  }
  if (val < min) {
    throw new ConfigError(`${section}.${key} must be >= ${min}`);
  }
  return val;
}

function readOptionalRegexList(
  obj: Record<string, unknown>,
  key: string,
  section: string,
): string[] {
  const val = obj[key];
  if (val === undefined) return [];
  if (!Array.isArray(val)) {
    throw new ConfigError(`${section}.${key} must be an array of strings`);
  }
  const patterns: string[] = [];
  for (let i = 0; i < val.length; i += 1) {
    const item = val[i];
    if (typeof item !== "string" || item.length === 0) {
      throw new ConfigError(`${section}.${key}[${i}] must be a non-empty string`);
    }
    try {
      new RegExp(item);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ConfigError(`${section}.${key}[${i}] is not a valid regex: ${detail}`);
    }
    patterns.push(item);
  }
  return patterns;
}
