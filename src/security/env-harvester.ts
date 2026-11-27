import * as fs from "node:fs";
import * as path from "node:path";

const ENV_FILENAMES = [".env", ".env.local", ".env.production"] as const;

const GENERIC_EXACT_VALUES = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "development",
  "production",
  "staging",
  "test",
  "testing",
  "true",
  "false",
  "null",
  "undefined",
]);

export interface EnvHarvestOptions {
  cwd: string;
  minSecretLength?: number;
}

export function harvestEnvSecrets(options: EnvHarvestOptions): string[] {
  const minLength = options.minSecretLength ?? 8;
  const collected = new Set<string>();

  for (const filename of ENV_FILENAMES) {
    const filePath = path.join(options.cwd, filename);
    let content: string;
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }

    for (const secret of parseEnvContent(content, minLength)) {
      collected.add(secret);
    }
  }

  // Sort longest first so shorter substrings never break longer literal replacements.
  return Array.from(collected).sort((a, b) => b.length - a.length);
}

export function parseEnvContent(content: string, minSecretLength = 8): string[] {
  const secrets: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;

    const normalized = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIdx = normalized.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = normalized.slice(0, eqIdx).trim();
    if (key.length === 0) continue;

    const rawVal = normalized.slice(eqIdx + 1).trim();
    const value = stripOuterQuotes(rawVal);

    if (isSecretCandidate(value, minSecretLength)) {
      secrets.push(value);
    }
  }

  return secrets;
}

export function redactEnvSecrets(
  input: string,
  secrets: readonly string[],
): { text: string; count: number } {
  if (secrets.length === 0 || input.length === 0) {
    return { text: input, count: 0 };
  }

  const ordered = [...secrets].sort((a, b) => b.length - a.length);
  let text = input;
  let count = 0;

  for (const secret of ordered) {
    if (secret.length === 0 || !text.includes(secret)) continue;
    const parts = text.split(secret);
    const occurrences = parts.length - 1;
    if (occurrences > 0) {
      count += occurrences;
      text = parts.join("[REDACTED:ENV_MATCH]");
    }
  }

  return { text, count };
}

function stripOuterQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function isSecretCandidate(value: string, minLength: number): boolean {
  if (value.length < minLength) return false;
  if (value.startsWith("[REDACTED:")) return false;

  const lower = value.toLowerCase();
  if (GENERIC_EXACT_VALUES.has(lower)) return false;
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/.*)?$/i.test(value)) return false;
  if (/^\d{1,12}$/.test(value)) return false;

  return true;
}
