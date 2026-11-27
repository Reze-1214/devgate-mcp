import type { EventSource, NotifyLevel, RedactionHit, RiskLevel, ApprovalStatus } from "./domain";

export interface NotifyRequest {
  source: EventSource;
  title: string;
  message: string;
  level: NotifyLevel;
  cwd: string;
  command?: string;
  exitCode?: number;
  durationMs?: number;
  redactions?: RedactionHit[];
}

export interface ApprovalRequest {
  source: EventSource;
  action: string;
  detail: string;
  riskLevel: RiskLevel;
  cwd: string;
  timeoutSec: number;
  redactions?: RedactionHit[];
}

export interface ApprovalResponse {
  id: string;
  approved: boolean;
  status: ApprovalStatus;
  note: string | null;
}

export interface AskRequest {
  source: EventSource;
  question: string;
  options?: string[];
  cwd: string;
  timeoutSec: number;
  redactions?: RedactionHit[];
}

export interface AskResponse {
  id: string;
  answered: boolean;
  status: "ANSWERED" | "TIMED_OUT" | "CANCELLED";
  answer: string | null;
}

export interface DaemonStatusResponse {
  ok: true;
  pid: number;
  uptimeSec: number;
  channel: string;
  pendingCount: number;
  version: string;
}
