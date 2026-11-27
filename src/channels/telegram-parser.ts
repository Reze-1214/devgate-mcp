import type { IncomingAction } from "./adapter";

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number | string };
    text?: string;
    reply_to_message?: { message_id: number };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: {
      message_id: number;
      chat: { id: number | string };
    };
  };
}

const APPROVE_CMD_RE = /^(?:ok|yes|approve)\s+([A-Z0-9]{4})(?:\s+([\s\S]+))?$/i;
const DENY_CMD_RE = /^(?:no|deny|reject)\s+([A-Z0-9]{4})(?:\s+([\s\S]+))?$/i;
const ANSWER_CMD_RE = /^(?:ans|reply)\s+([A-Z0-9]{4})\s+([\s\S]+)$/i;
const SLASH_CMD_RE = /^\/([a-zA-Z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/;
const CB_APPROVE_RE = /^approve:([A-Z0-9]{4})$/;
const CB_DENY_RE = /^deny:([A-Z0-9]{4})$/;
const CB_OPT_RE = /^opt:([A-Z0-9]{4}):(\d+)$/;
const CB_RUN_RE = /^run:([a-zA-Z0-9_-]{1,32})$/;
const CB_CANCEL_RE = /^cancel:([A-Z0-9]{4})$/;
const CB_CMD_RE = /^cmd:(help|status|list|history)$/;

export function isTelegramUpdate(value: unknown): value is TelegramUpdate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return "update_id" in value && typeof value.update_id === "number";
}

export function parseTelegramTextCommand(rawText: string): IncomingAction | null {
  const text = rawText.trim();
  if (text.length === 0) return null;

  const slashMatch = SLASH_CMD_RE.exec(text);
  if (slashMatch?.[1]) {
    const cmd = slashMatch[1].toLowerCase();
    const arg = (slashMatch[2] ?? "").trim();
    if (cmd === "help" || cmd === "start") return { kind: "command", command: "help" };
    if (cmd === "status") return { kind: "command", command: "status" };
    if (cmd === "list") return { kind: "command", command: "list" };
    if (cmd === "history") {
      const parsed = arg.length > 0 ? Number(arg) : 10;
      const limit = Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, 30) : 10;
      return { kind: "command", command: "history", limit };
    }
    if (cmd === "run") return { kind: "command", command: "run", preset: arg };
    if (cmd === "cancel") return { kind: "command", command: "cancel", id: arg.toUpperCase() };
  }

  const approveMatch = APPROVE_CMD_RE.exec(text);
  if (approveMatch?.[1]) {
    return {
      kind: "approval",
      id: approveMatch[1].toUpperCase(),
      approved: true,
      note: approveMatch[2]?.trim() || null,
    };
  }

  const denyMatch = DENY_CMD_RE.exec(text);
  if (denyMatch?.[1]) {
    return {
      kind: "approval",
      id: denyMatch[1].toUpperCase(),
      approved: false,
      note: denyMatch[2]?.trim() || null,
    };
  }

  const ansMatch = ANSWER_CMD_RE.exec(text);
  if (ansMatch?.[1] && ansMatch[2]) {
    return { kind: "answer", id: ansMatch[1].toUpperCase(), answer: ansMatch[2].trim() };
  }

  return { kind: "free_text", text };
}

export function parseTelegramCallbackData(
  data: string,
  askOptionsById: ReadonlyMap<string, readonly string[]>,
): IncomingAction | null {
  const appMatch = CB_APPROVE_RE.exec(data);
  if (appMatch?.[1]) {
    return { kind: "approval", id: appMatch[1], approved: true, note: null };
  }

  const denyMatch = CB_DENY_RE.exec(data);
  if (denyMatch?.[1]) {
    return { kind: "approval", id: denyMatch[1], approved: false, note: null };
  }

  const optMatch = CB_OPT_RE.exec(data);
  if (optMatch?.[1] && optMatch[2]) {
    const id = optMatch[1];
    const idx = Number(optMatch[2]);
    const answer = askOptionsById.get(id)?.[idx];
    if (answer !== undefined) {
      return { kind: "answer", id, answer };
    }
  }

  const runMatch = CB_RUN_RE.exec(data);
  if (runMatch?.[1]) {
    return { kind: "command", command: "run", preset: runMatch[1] };
  }

  const cancelMatch = CB_CANCEL_RE.exec(data);
  if (cancelMatch?.[1]) {
    return { kind: "command", command: "cancel", id: cancelMatch[1] };
  }

  const cmdMatch = CB_CMD_RE.exec(data);
  if (cmdMatch?.[1]) {
    if (cmdMatch[1] === "history") return { kind: "command", command: "history", limit: 10 };
    if (cmdMatch[1] === "help") return { kind: "command", command: "help" };
    if (cmdMatch[1] === "status") return { kind: "command", command: "status" };
    if (cmdMatch[1] === "list") return { kind: "command", command: "list" };
  }

  return null;
}
