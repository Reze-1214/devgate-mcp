import type {
  ApprovalRecord,
  ApprovalStatus,
  EventKind,
  EventSource,
  RiskLevel,
} from "../types/domain";

export interface ApprovalRow {
  id: string;
  event_id: string;
  risk_level: string;
  summary: string;
  detail: string;
  status: string;
  user_note: string | null;
  requested_at: number;
  resolved_at: number | null;
  timeout_sec: number;
}

export interface HistoryRow {
  event_id: string;
  source: string;
  kind: string;
  title: string;
  command: string | null;
  cwd: string;
  exit_code: number | null;
  duration_ms: number | null;
  created_at: number;
  approval_id: string | null;
  risk_level: string | null;
  approval_status: string | null;
  user_note: string | null;
  resolved_at: number | null;
}

export interface HistoryEntry {
  eventId: string;
  source: EventSource;
  kind: EventKind;
  title: string;
  command: string | null;
  cwd: string;
  exitCode: number | null;
  durationMs: number | null;
  createdAt: number;
  approvalId: string | null;
  riskLevel: RiskLevel | null;
  approvalStatus: ApprovalStatus | null;
  userNote: string | null;
  resolvedAt: number | null;
}

export function mapApprovalRow(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    eventId: row.event_id,
    riskLevel: parseRiskLevel(row.risk_level),
    summary: row.summary,
    detail: row.detail,
    status: parseApprovalStatus(row.status),
    userNote: row.user_note,
    requestedAt: row.requested_at,
    resolvedAt: row.resolved_at,
    timeoutSec: row.timeout_sec,
  };
}

export function mapHistoryRow(row: HistoryRow): HistoryEntry {
  return {
    eventId: row.event_id,
    source: parseEventSource(row.source),
    kind: parseEventKind(row.kind),
    title: row.title,
    command: row.command,
    cwd: row.cwd,
    exitCode: row.exit_code,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
    approvalId: row.approval_id,
    riskLevel: row.risk_level !== null ? parseRiskLevel(row.risk_level) : null,
    approvalStatus: row.approval_status !== null ? parseApprovalStatus(row.approval_status) : null,
    userNote: row.user_note,
    resolvedAt: row.resolved_at,
  };
}

function parseEventSource(raw: string): EventSource {
  if (raw === "cli" || raw === "mcp" || raw === "telegram") return raw;
  throw new Error(`Invalid stored event source: ${raw}`);
}

function parseEventKind(raw: string): EventKind {
  if (raw === "run" || raw === "notify" || raw === "approval" || raw === "ask") return raw;
  throw new Error(`Invalid stored event kind: ${raw}`);
}

function parseRiskLevel(raw: string): RiskLevel {
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
  throw new Error(`Invalid stored risk level: ${raw}`);
}

function parseApprovalStatus(raw: string): ApprovalStatus {
  if (
    raw === "PENDING" ||
    raw === "APPROVED" ||
    raw === "DENIED" ||
    raw === "TIMED_OUT" ||
    raw === "CANCELLED"
  ) {
    return raw;
  }
  throw new Error(`Invalid stored approval status: ${raw}`);
}
