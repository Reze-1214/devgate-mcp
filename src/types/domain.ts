export type EventSource = "cli" | "mcp" | "telegram";
export type EventKind = "run" | "notify" | "approval" | "ask";
export type NotifyLevel = "info" | "success" | "warn" | "error";
export type RiskLevel = "low" | "medium" | "high";

export type ApprovalStatus =
  | "PENDING"
  | "APPROVED"
  | "DENIED"
  | "TIMED_OUT"
  | "CANCELLED";

export type RedactionRuleType =
  | "API_KEY"
  | "JWT"
  | "PRIVATE_KEY"
  | "DB_URL"
  | "BEARER_TOKEN"
  | "ENV_MATCH"
  | "HIGH_ENTROPY"
  | "CUSTOM_PATTERN";

export interface RedactionHit {
  ruleType: RedactionRuleType;
  count: number;
}

export interface RedactionResult {
  sanitized: string;
  hits: RedactionHit[];
  totalRedacted: number;
}

export interface AuditEvent {
  id: string;
  source: EventSource;
  kind: EventKind;
  title: string;
  command: string | null;
  cwd: string;
  exitCode: number | null;
  durationMs: number | null;
  createdAt: number;              // Unix epoch ms
}

export interface ApprovalRecord {
  id: string;                     // Kode 4 karakter, misal "K7M2"
  eventId: string;
  riskLevel: RiskLevel;
  summary: string;
  detail: string;                 // Sudah tersensor sebelum masuk DB
  status: ApprovalStatus;
  userNote: string | null;
  requestedAt: number;
  resolvedAt: number | null;
  timeoutSec: number;
}
