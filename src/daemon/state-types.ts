import type { ChannelAdapter } from "../channels/adapter";
import type { AuditStore } from "../db/store";
import type { PresetCommandConfig, RedactionConfig } from "../types/config";
import type { ApprovalResponse, AskResponse } from "../types/protocol";
import type { WritableLog } from "../utils/paths";

export type TimerHandle = ReturnType<typeof setTimeout> | number;

export interface StateMachineClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export interface StateMachineDeps {
  store: AuditStore;
  channel: ChannelAdapter;
  hostLabel: string;
  commands?: Readonly<Record<string, PresetCommandConfig>>;
  redactionConfig?: Partial<RedactionConfig>;
  logTailLines?: number;
  clock?: StateMachineClock;
  stderr?: WritableLog;
}

export interface PendingApproval {
  id: string;
  action: string;
  requestedAt: number;
  messageId: string | null;
  timer: TimerHandle;
  resolve: (res: ApprovalResponse) => void;
}

export interface PendingAsk {
  id: string;
  question: string;
  requestedAt: number;
  messageId: string | null;
  timer: TimerHandle;
  resolve: (res: AskResponse) => void;
}

export type MessageTarget = { kind: "approval" | "ask"; id: string };
export type ResolveOutcome = { ok: true } | { ok: false; reason: "already_resolved" };
