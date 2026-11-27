import type { RedactionRuleType } from "../types/domain";

export interface PatternMatchResult {
  text: string;
  counts: Partial<Record<RedactionRuleType, number>>;
}

const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const DB_URL_RE =
  /(postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqp):\/\/([^:\s/@]+):([^@\s/]+)@/gi;

const BEARER_TOKEN_RE = /(Authorization\s*:\s*Bearer\s+)([A-Za-z0-9\-._~+/]+=*)/gi;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

const API_KEY_PATTERNS: readonly RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,})\b/g,
  /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z\-_]{35}(?![A-Za-z0-9_-])/g,
  /(?:(?<=bot)|\b)\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
];

export function redactKnownPatterns(
  input: string,
  customPatterns: readonly string[] = [],
): PatternMatchResult {
  const counts: Partial<Record<RedactionRuleType, number>> = {};
  let text = input;

  text = replaceWithCount(text, PRIVATE_KEY_RE, "[REDACTED:PRIVATE_KEY]", "PRIVATE_KEY", counts);

  text = text.replace(DB_URL_RE, (full, scheme: string, user: string, pass: string) => {
    if (pass.startsWith("[REDACTED:")) return full;
    increment(counts, "DB_URL");
    return `${scheme}://${user}:[REDACTED:DB_URL]@`;
  });

  text = text.replace(BEARER_TOKEN_RE, (full, prefix: string, token: string) => {
    if (token.startsWith("[REDACTED:")) return full;
    increment(counts, "BEARER_TOKEN");
    return `${prefix}[REDACTED:BEARER_TOKEN]`;
  });

  text = replaceWithCount(text, JWT_RE, "[REDACTED:JWT]", "JWT", counts);

  for (const regex of API_KEY_PATTERNS) {
    text = replaceWithCount(text, regex, "[REDACTED:API_KEY]", "API_KEY", counts);
  }

  for (const rawPattern of customPatterns) {
    if (rawPattern.length === 0) continue;
    const regex = new RegExp(rawPattern, "g");
    text = text.replace(regex, (match) => {
      if (match.length === 0 || match.startsWith("[REDACTED:")) return match;
      increment(counts, "CUSTOM_PATTERN");
      return "[REDACTED:CUSTOM_PATTERN]";
    });
  }

  return { text, counts };
}

function replaceWithCount(
  text: string,
  regex: RegExp,
  replacement: string,
  ruleType: RedactionRuleType,
  counts: Partial<Record<RedactionRuleType, number>>,
): string {
  return text.replace(regex, (match) => {
    if (match.startsWith("[REDACTED:")) return match;
    increment(counts, ruleType);
    return replacement;
  });
}

function increment(counts: Partial<Record<RedactionRuleType, number>>, ruleType: RedactionRuleType): void {
  counts[ruleType] = (counts[ruleType] ?? 0) + 1;
}
