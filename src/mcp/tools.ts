import type { NotifyLevel, RiskLevel } from "../types/domain";
import { JsonRpcError, RPC_INVALID_PARAMS } from "./jsonrpc";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "notify_user",
    description: "Send a status notification to the developer via devgate.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        message: { type: "string" },
        level: { type: "string", enum: ["info", "success", "warn", "error"] },
      },
      required: ["title", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "request_approval",
    description: "Request explicit approval from the developer before executing a sensitive action.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string" },
        command_or_diff: { type: "string" },
        risk_level: { type: "string", enum: ["low", "medium", "high"] },
        timeout_sec: { type: "number", minimum: 1 },
      },
      required: ["action", "command_or_diff"],
      additionalProperties: false,
    },
  },
  {
    name: "ask_user",
    description: "Ask the developer a clarifying question and wait for their reply.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string" },
        options: { type: "array", items: { type: "string" } },
        timeout_sec: { type: "number", minimum: 1 },
      },
      required: ["question"],
      additionalProperties: false,
    },
  },
];

export interface ValidatedNotifyArgs {
  title: string;
  message: string;
  level: NotifyLevel;
}

export interface ValidatedApprovalArgs {
  action: string;
  command_or_diff: string;
  risk_level: RiskLevel;
  timeout_sec?: number;
}

export interface ValidatedAskArgs {
  question: string;
  options?: string[];
  timeout_sec?: number;
}

export function parseNotifyArgs(raw: unknown): ValidatedNotifyArgs {
  const obj = requireObject(raw, "arguments");
  const title = requireNonEmptyString(obj.title, "title");
  const message = requireNonEmptyString(obj.message, "message");
  const level = optionalEnum<NotifyLevel>(obj.level, ["info", "success", "warn", "error"], "level") ?? "info";
  return { title, message, level };
}

export function parseApprovalArgs(raw: unknown): ValidatedApprovalArgs {
  const obj = requireObject(raw, "arguments");
  const action = requireNonEmptyString(obj.action, "action");
  const commandOrDiff = requireNonEmptyString(obj.command_or_diff, "command_or_diff");
  const riskLevel = optionalEnum<RiskLevel>(obj.risk_level, ["low", "medium", "high"], "risk_level") ?? "medium";
  const timeoutSec = optionalPositiveNumber(obj.timeout_sec, "timeout_sec");
  return {
    action,
    command_or_diff: commandOrDiff,
    risk_level: riskLevel,
    ...(timeoutSec !== undefined ? { timeout_sec: timeoutSec } : {}),
  };
}

export function parseAskArgs(raw: unknown): ValidatedAskArgs {
  const obj = requireObject(raw, "arguments");
  const question = requireNonEmptyString(obj.question, "question");
  const timeoutSec = optionalPositiveNumber(obj.timeout_sec, "timeout_sec");

  let options: string[] | undefined;
  if (obj.options !== undefined) {
    if (!Array.isArray(obj.options) || obj.options.some((o) => typeof o !== "string" || o.trim().length === 0)) {
      throw new JsonRpcError(RPC_INVALID_PARAMS, "options must be an array of non-empty strings");
    }
    options = obj.options.map((o) => String(o).trim());
  }

  return {
    question,
    ...(options !== undefined && options.length > 0 ? { options } : {}),
    ...(timeoutSec !== undefined ? { timeout_sec: timeoutSec } : {}),
  };
}

export function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new JsonRpcError(RPC_INVALID_PARAMS, `${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new JsonRpcError(RPC_INVALID_PARAMS, `${field} must be a non-empty string`);
  }
  return value;
}

function optionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    for (const item of allowed) {
      if (item === value) return item;
    }
  }
  throw new JsonRpcError(RPC_INVALID_PARAMS, `${field} must be one of: ${allowed.join(", ")}`);
}

function optionalPositiveNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new JsonRpcError(RPC_INVALID_PARAMS, `${field} must be a positive number`);
  }
  return value;
}
