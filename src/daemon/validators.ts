import type {
  EventSource,
  NotifyLevel,
  RedactionHit,
  RedactionRuleType,
  RiskLevel,
} from "../types/domain";
import type { ApprovalRequest, AskRequest, NotifyRequest } from "../types/protocol";

const VALID_SOURCES = new Set<EventSource>(["cli", "mcp"]);
const VALID_LEVELS = new Set<NotifyLevel>(["info", "success", "warn", "error"]);
const VALID_RISKS = new Set<RiskLevel>(["low", "medium", "high"]);
const VALID_REDACTION_RULES = new Set<RedactionRuleType>([
  "API_KEY",
  "JWT",
  "PRIVATE_KEY",
  "DB_URL",
  "BEARER_TOKEN",
  "ENV_MATCH",
  "HIGH_ENTROPY",
  "CUSTOM_PATTERN",
]);

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export function validateNotifyRequest(raw: unknown): NotifyRequest {
  if (!isRecord(raw)) throw new ValidationError("Request body must be a JSON object");

  const source = requireEnum(raw.source, VALID_SOURCES, "source");
  const title = requireString(raw.title, "title");
  const message = requireString(raw.message, "message", true);
  const level = requireEnum(raw.level, VALID_LEVELS, "level");
  const cwd = requireString(raw.cwd, "cwd");
  const redactions = optionalRedactions(raw.redactions);

  const req: NotifyRequest = { source, title, message, level, cwd };
  if (raw.command !== undefined) {
    if (typeof raw.command !== "string") throw new ValidationError("command must be a string");
    req.command = raw.command;
  }
  if (raw.exitCode !== undefined) {
    if (typeof raw.exitCode !== "number" || !Number.isInteger(raw.exitCode)) {
      throw new ValidationError("exitCode must be an integer");
    }
    req.exitCode = raw.exitCode;
  }
  if (raw.durationMs !== undefined) {
    if (typeof raw.durationMs !== "number" || !Number.isFinite(raw.durationMs) || raw.durationMs < 0) {
      throw new ValidationError("durationMs must be a non-negative number");
    }
    req.durationMs = raw.durationMs;
  }
  if (redactions !== undefined) {
    req.redactions = redactions;
  }
  return req;
}

export function validateApprovalRequest(raw: unknown): ApprovalRequest {
  if (!isRecord(raw)) throw new ValidationError("Request body must be a JSON object");

  const source = requireEnum(raw.source, VALID_SOURCES, "source");
  const action = requireString(raw.action, "action");
  const detail = requireString(raw.detail, "detail", true);
  const riskLevel = requireEnum(raw.riskLevel, VALID_RISKS, "riskLevel");
  const cwd = requireString(raw.cwd, "cwd");
  const timeoutSec = requirePositiveNumber(raw.timeoutSec, "timeoutSec");
  const redactions = optionalRedactions(raw.redactions);

  const req: ApprovalRequest = { source, action, detail, riskLevel, cwd, timeoutSec };
  if (redactions !== undefined) {
    req.redactions = redactions;
  }
  return req;
}

export function validateAskRequest(raw: unknown): AskRequest {
  if (!isRecord(raw)) throw new ValidationError("Request body must be a JSON object");

  const source = requireEnum(raw.source, VALID_SOURCES, "source");
  const question = requireString(raw.question, "question");
  const cwd = requireString(raw.cwd, "cwd");
  const timeoutSec = requirePositiveNumber(raw.timeoutSec, "timeoutSec");
  const redactions = optionalRedactions(raw.redactions);

  const req: AskRequest = { source, question, cwd, timeoutSec };
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options) || raw.options.some((o) => typeof o !== "string" || o.length === 0)) {
      throw new ValidationError("options must be an array of non-empty strings");
    }
    req.options = raw.options.map((o) => String(o));
  }
  if (redactions !== undefined) {
    req.redactions = redactions;
  }
  return req;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string") {
    throw new ValidationError(`${field} must be a string`);
  }
  if (!allowEmpty && value.trim().length === 0) {
    throw new ValidationError(`${field} must be non-empty`);
  }
  return value;
}

function requirePositiveNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new ValidationError(`${field} must be a positive number`);
  }
  return value;
}

function requireEnum<T extends string>(value: unknown, allowed: ReadonlySet<T>, field: string): T {
  if (typeof value === "string") {
    for (const item of allowed) {
      if (item === value) return item;
    }
  }
  throw new ValidationError(`${field} has invalid value`);
}

function optionalRedactions(raw: unknown): RedactionHit[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new ValidationError("redactions must be an array");
  }
  const result: RedactionHit[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      throw new ValidationError("redaction hit must be an object");
    }
    const ruleType = requireEnum(item.ruleType, VALID_REDACTION_RULES, "redaction.ruleType");
    if (typeof item.count !== "number" || !Number.isInteger(item.count) || item.count < 0) {
      throw new ValidationError("redaction.count must be a non-negative integer");
    }
    result.push({ ruleType, count: item.count });
  }
  return result;
}
