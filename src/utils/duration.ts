const UNIT_MULTIPLIERS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
};

export interface ParseDurationOptions {
  minSec?: number;
}

export function parseDurationSec(raw: string, options: ParseDurationOptions = {}): number {
  const minSec = options.minSec ?? 0;
  const trimmed = raw.trim();
  const match = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/i.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid duration "${raw}" (expected formats like 15s, 2m, 1h, or 90)`);
  }

  const numText = match[1];
  if (numText === undefined) {
    throw new Error(`Invalid duration "${raw}"`);
  }
  const value = Number(numText);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric duration "${raw}"`);
  }

  const unit = (match[2] ?? "s").toLowerCase();
  const multiplier = UNIT_MULTIPLIERS[unit];
  if (multiplier === undefined) {
    throw new Error(`Unsupported duration unit "${unit}"`);
  }

  const seconds = value * multiplier;
  if (!Number.isFinite(seconds) || seconds < minSec) {
    throw new Error(`Duration "${raw}" must be >= ${minSec}s`);
  }
  return seconds;
}
