import type { IncomingAction } from "../channels/adapter";
import { formatResolvedApprovalHtml, formatResolvedAskHtml } from "../channels/format";
import type { ApprovalStatus } from "../types/domain";
import type {
  ApprovalRequest,
  ApprovalResponse,
  AskRequest,
  AskResponse,
  NotifyRequest,
} from "../types/protocol";
import { generateEventId, generateShortId } from "../utils/id";
import type { WritableLog } from "../utils/paths";
import { routeIncomingAction } from "./action-router";
import { handleBotCommand } from "./commands";
import {
  buildApprovalHtml,
  buildApprovalRecords,
  buildAskEventRecord,
  buildAskHtml,
  buildNotificationHtml,
} from "./prompt-helpers";
import type {
  MessageTarget,
  PendingApproval,
  PendingAsk,
  ResolveOutcome,
  StateMachineClock,
  StateMachineDeps,
  TimerHandle,
} from "./state-types";

export type { ResolveOutcome, StateMachineClock, StateMachineDeps, TimerHandle } from "./state-types";

const DEFAULT_CLOCK: StateMachineClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

export class StateMachine {
  private readonly clock: StateMachineClock;
  private readonly stderr: WritableLog;
  private readonly startedAtMs: number;
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly pendingAsks = new Map<string, PendingAsk>();
  private readonly activeIds = new Set<string>();
  private readonly messageIndex = new Map<string, MessageTarget>();

  constructor(private readonly deps: StateMachineDeps) {
    this.clock = deps.clock ?? DEFAULT_CLOCK;
    this.stderr = deps.stderr ?? process.stderr;
    this.startedAtMs = this.clock.now();
  }

  get pendingCount(): number {
    return this.pendingApprovals.size + this.pendingAsks.size;
  }

  hasIndexedMessage(messageId: string): boolean {
    return this.messageIndex.has(messageId);
  }

  async notify(req: NotifyRequest): Promise<void> {
    this.deps.store.recordEvent(
      {
        id: generateEventId(),
        source: req.source,
        kind: req.command !== undefined ? "run" : "notify",
        title: req.title,
        command: req.command ?? null,
        cwd: req.cwd,
        exitCode: req.exitCode ?? null,
        durationMs: req.durationMs ?? null,
        createdAt: this.clock.now(),
      },
      req.redactions ?? [],
    );
    await this.deps.channel.sendNotification(buildNotificationHtml(this.deps.hostLabel, req));
  }

  submitApproval(req: ApprovalRequest): { id: string; promise: Promise<ApprovalResponse> } {
    const id = generateShortId(this.activeIds);
    const now = this.clock.now();
    this.activeIds.add(id);

    const { event, approval } = buildApprovalRecords(generateEventId(), id, now, req);
    this.deps.store.createApproval(event, approval, req.redactions ?? []);

    const promise = new Promise<ApprovalResponse>((resolve) => {
      const timer = this.clock.setTimeout(() => {
        void this.finalizeApproval(id, "TIMED_OUT", false, null);
      }, req.timeoutSec * 1000);
      this.pendingApprovals.set(id, { id, action: req.action, requestedAt: now, messageId: null, timer, resolve });
    });

    const html = buildApprovalHtml(this.deps.hostLabel, id, req);
    void this.dispatchPrompt(
      () => this.deps.channel.sendApprovalPrompt(id, html),
      (msgId) => this.attachMessage(this.pendingApprovals, id, "approval", msgId, () =>
        formatResolvedApprovalHtml({
          id, status: "CANCELLED", action: req.action, note: "cancelled_before_delivery", elapsedSec: (this.clock.now() - now) / 1000,
        })),
      () => this.finalizeApproval(id, "DENIED", false, "channel_send_failed"),
      `sendApprovalPrompt(${id})`,
    );
    return { id, promise };
  }

  submitAsk(req: AskRequest): { id: string; promise: Promise<AskResponse> } {
    const id = generateShortId(this.activeIds);
    const now = this.clock.now();
    this.activeIds.add(id);

    this.deps.store.recordEvent(buildAskEventRecord(generateEventId(), now, req), req.redactions ?? []);

    const promise = new Promise<AskResponse>((resolve) => {
      const timer = this.clock.setTimeout(() => {
        void this.finalizeAsk(id, "TIMED_OUT", false, null);
      }, req.timeoutSec * 1000);
      this.pendingAsks.set(id, { id, question: req.question, requestedAt: now, messageId: null, timer, resolve });
    });

    const html = buildAskHtml(this.deps.hostLabel, id, req);
    void this.dispatchPrompt(
      () => this.deps.channel.sendAskPrompt(id, html, req.options),
      (msgId) => this.attachMessage(this.pendingAsks, id, "ask", msgId, () =>
        formatResolvedAskHtml({
          id, status: "CANCELLED", question: req.question, answer: null, elapsedSec: (this.clock.now() - now) / 1000,
        })),
      () => this.finalizeAsk(id, "CANCELLED", false, null),
      `sendAskPrompt(${id})`,
    );
    return { id, promise };
  }

  async resolveApproval(id: string, approved: boolean, note: string | null): Promise<ResolveOutcome> {
    return (await this.finalizeApproval(id, approved ? "APPROVED" : "DENIED", approved, note))
      ? { ok: true }
      : { ok: false, reason: "already_resolved" };
  }

  async resolveAsk(id: string, answer: string): Promise<ResolveOutcome> {
    return (await this.finalizeAsk(id, "ANSWERED", true, answer))
      ? { ok: true }
      : { ok: false, reason: "already_resolved" };
  }

  async cancelRequest(id: string, reason?: string): Promise<boolean> {
    if (this.pendingApprovals.has(id)) return this.finalizeApproval(id, "CANCELLED", false, reason ?? null);
    if (this.pendingAsks.has(id)) return this.finalizeAsk(id, "CANCELLED", false, null);
    return false;
  }

  async cancelAllPending(reason = "daemon_shutdown"): Promise<void> {
    const approvalIds = Array.from(this.pendingApprovals.keys());
    const askIds = Array.from(this.pendingAsks.keys());
    await Promise.allSettled([
      ...approvalIds.map((id) => this.finalizeApproval(id, "CANCELLED", false, reason)),
      ...askIds.map((id) => this.finalizeAsk(id, "CANCELLED", false, null)),
    ]);
  }

  async handleIncomingAction(action: IncomingAction): Promise<void> {
    await routeIncomingAction({
      resolveApproval: (id, approved, note) => this.resolveApproval(id, approved, note),
      resolveAsk: (id, answer) => this.resolveAsk(id, answer),
      handleCommand: (cmd) => handleBotCommand({
        store: this.deps.store, channel: this.deps.channel, hostLabel: this.deps.hostLabel,
        commands: this.deps.commands ?? {}, logTailLines: this.deps.logTailLines ?? 25,
        startedAtMs: this.startedAtMs, now: () => this.clock.now(), stderr: this.stderr,
        cancelRequest: (id, reason) => this.cancelRequest(id, reason),
        getPendingItems: () => [
          ...Array.from(this.pendingApprovals.values()).map((a) => ({ id: a.id, kind: "approval" as const, summary: a.action })),
          ...Array.from(this.pendingAsks.values()).map((a) => ({ id: a.id, kind: "ask" as const, summary: a.question })),
        ],
        ...(this.deps.redactionConfig !== undefined ? { redactionConfig: this.deps.redactionConfig } : {}),
      }, cmd),
      getIndexedTarget: (msgId) => this.messageIndex.get(msgId),
      getSinglePendingAskId: () => (this.pendingAsks.size === 1 ? this.pendingAsks.keys().next().value : undefined),
    }, action);
  }

  private async dispatchPrompt(
    send: () => Promise<{ messageId: string }>, onDelivered: (messageId: string) => Promise<void>,
    onFailed: () => Promise<boolean>, label: string,
  ): Promise<void> {
    try {
      const { messageId } = await send();
      await onDelivered(messageId);
    } catch (err) {
      this.stderr.write(`channel ${label} failed: ${err instanceof Error ? err.message : String(err)}\n`);
      await onFailed();
    }
  }

  private async attachMessage<T extends { messageId: string | null }>(
    map: ReadonlyMap<string, T>, id: string, kind: "approval" | "ask",
    messageId: string, buildCancelledHtml: () => string,
  ): Promise<void> {
    const entry = map.get(id);
    if (!entry) {
      await this.safeUpdatePrompt(messageId, buildCancelledHtml());
      return;
    }
    entry.messageId = messageId;
    this.messageIndex.set(messageId, { kind, id });
  }

  private popPending<T extends { messageId: string | null; timer: TimerHandle }>(map: Map<string, T>, id: string): T | undefined {
    const entry = map.get(id);
    if (!entry) return undefined;
    map.delete(id);
    this.activeIds.delete(id);
    this.clock.clearTimeout(entry.timer);
    if (entry.messageId !== null) this.messageIndex.delete(entry.messageId);
    return entry;
  }

  private async finalizeApproval(id: string, status: Exclude<ApprovalStatus, "PENDING">, approved: boolean, note: string | null): Promise<boolean> {
    const entry = this.popPending(this.pendingApprovals, id);
    if (!entry) return false;
    const now = this.clock.now();
    this.deps.store.resolveApproval(id, status, note, now);
    if (entry.messageId !== null) {
      await this.safeUpdatePrompt(entry.messageId, formatResolvedApprovalHtml({ id, status, action: entry.action, note, elapsedSec: (now - entry.requestedAt) / 1000 }));
    }
    entry.resolve({ id, approved, status, note });
    return true;
  }

  private async finalizeAsk(id: string, status: "ANSWERED" | "TIMED_OUT" | "CANCELLED", answered: boolean, answer: string | null): Promise<boolean> {
    const entry = this.popPending(this.pendingAsks, id);
    if (!entry) return false;
    const now = this.clock.now();
    if (entry.messageId !== null) {
      await this.safeUpdatePrompt(entry.messageId, formatResolvedAskHtml({ id, status, question: entry.question, answer, elapsedSec: (now - entry.requestedAt) / 1000 }));
    }
    entry.resolve({ id, answered, status, answer });
    return true;
  }

  private async safeUpdatePrompt(messageId: string, html: string): Promise<void> {
    try {
      await this.deps.channel.updatePromptResolved(messageId, html);
    } catch (err) {
      this.stderr.write(`channel updatePromptResolved failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
}
