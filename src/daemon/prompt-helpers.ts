import {
  formatApprovalPromptHtml,
  formatAskPromptHtml,
  formatNotificationHtml,
} from "../channels/format";
import type { ApprovalRecord, AuditEvent } from "../types/domain";
import type { ApprovalRequest, AskRequest, NotifyRequest } from "../types/protocol";

export function buildApprovalRecords(
  eventId: string,
  id: string,
  now: number,
  req: ApprovalRequest,
): { event: AuditEvent; approval: ApprovalRecord } {
  return {
    event: {
      id: eventId,
      source: req.source,
      kind: "approval",
      title: req.action,
      command: req.detail,
      cwd: req.cwd,
      exitCode: null,
      durationMs: null,
      createdAt: now,
    },
    approval: {
      id,
      eventId,
      riskLevel: req.riskLevel,
      summary: req.action,
      detail: req.detail,
      status: "PENDING",
      userNote: null,
      requestedAt: now,
      resolvedAt: null,
      timeoutSec: req.timeoutSec,
    },
  };
}

export function buildAskEventRecord(eventId: string, now: number, req: AskRequest): AuditEvent {
  return {
    id: eventId,
    source: req.source,
    kind: "ask",
    title: req.question,
    command: null,
    cwd: req.cwd,
    exitCode: null,
    durationMs: null,
    createdAt: now,
  };
}

export function buildNotificationHtml(hostLabel: string, req: NotifyRequest): string {
  return formatNotificationHtml({
    level: req.level,
    hostLabel,
    cwd: req.cwd,
    source: req.source,
    title: req.title,
    message: req.message,
    ...(req.command !== undefined ? { command: req.command } : {}),
    ...(req.exitCode !== undefined ? { exitCode: req.exitCode } : {}),
    ...(req.durationMs !== undefined ? { durationMs: req.durationMs } : {}),
    ...(req.redactions !== undefined ? { redactions: req.redactions } : {}),
  });
}

export function buildApprovalHtml(hostLabel: string, id: string, req: ApprovalRequest): string {
  return formatApprovalPromptHtml({
    id,
    riskLevel: req.riskLevel,
    hostLabel,
    cwd: req.cwd,
    source: req.source,
    action: req.action,
    detail: req.detail,
    timeoutSec: req.timeoutSec,
    ...(req.redactions !== undefined ? { redactions: req.redactions } : {}),
  });
}

export function buildAskHtml(hostLabel: string, id: string, req: AskRequest): string {
  return formatAskPromptHtml({
    id,
    hostLabel,
    cwd: req.cwd,
    source: req.source,
    question: req.question,
    timeoutSec: req.timeoutSec,
    ...(req.options !== undefined ? { options: req.options } : {}),
    ...(req.redactions !== undefined ? { redactions: req.redactions } : {}),
  });
}
