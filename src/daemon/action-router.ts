import type { BotCommand, IncomingAction } from "../channels/adapter";
import { parseTelegramTextCommand } from "../channels/telegram-parser";
import type { MessageTarget, ResolveOutcome } from "./state-types";

export interface ActionRouterTarget {
  resolveApproval(id: string, approved: boolean, note: string | null): Promise<ResolveOutcome>;
  resolveAsk(id: string, answer: string): Promise<ResolveOutcome>;
  handleCommand(command: BotCommand): Promise<void>;
  getIndexedTarget(messageId: string): MessageTarget | undefined;
  getSinglePendingAskId(): string | undefined;
}

const REPLY_APPROVE_RE = /^(?:ok|yes|approve)(?:\s+([\s\S]+))?$/i;
const REPLY_DENY_RE = /^(?:no|deny|reject)(?:\s+([\s\S]+))?$/i;

export async function routeIncomingAction(
  target: ActionRouterTarget,
  action: IncomingAction,
): Promise<void> {
  if (action.kind === "command") {
    await target.handleCommand(action);
    return;
  }
  if (action.kind === "approval") {
    await target.resolveApproval(action.id, action.approved, action.note);
    return;
  }
  if (action.kind === "answer") {
    await target.resolveAsk(action.id, action.answer);
    return;
  }
  if (action.kind === "reply") {
    const indexed = target.getIndexedTarget(action.replyToMessageId);
    if (indexed?.kind === "ask") {
      await target.resolveAsk(indexed.id, action.text);
      return;
    }
    if (indexed?.kind === "approval") {
      const decision = parseApprovalReply(action.text);
      if (decision) {
        await target.resolveApproval(indexed.id, decision.approved, decision.note);
      }
      return;
    }
    const fallback = parseTelegramTextCommand(action.text);
    if (fallback && (fallback.kind === "approval" || fallback.kind === "answer")) {
      await routeIncomingAction(target, fallback);
    }
    return;
  }

  if (action.kind === "free_text") {
    const singleAskId = target.getSinglePendingAskId();
    if (singleAskId !== undefined) {
      await target.resolveAsk(singleAskId, action.text);
    }
  }
}

function parseApprovalReply(text: string): { approved: boolean; note: string | null } | null {
  const okMatch = REPLY_APPROVE_RE.exec(text.trim());
  if (okMatch) {
    return { approved: true, note: okMatch[1]?.trim() || null };
  }
  const noMatch = REPLY_DENY_RE.exec(text.trim());
  if (noMatch) {
    return { approved: false, note: noMatch[1]?.trim() || null };
  }
  return null;
}
