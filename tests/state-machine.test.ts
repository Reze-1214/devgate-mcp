import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ChannelAdapter, IncomingAction } from "../src/channels/adapter";
import {
  DaemonUnavailableError,
  checkHealth,
  requestApproval,
  requestAsk,
  requestShutdown,
  sendNotify,
} from "../src/client/ipc";
import { acquirePidLock, releasePidLock } from "../src/daemon/lifecycle";
import { startDaemonServer } from "../src/daemon/server";
import { StateMachine, type StateMachineClock, type TimerHandle } from "../src/daemon/state-machine";
import { openDatabase } from "../src/db/schema";
import { AuditStore } from "../src/db/store";

class FakeChannel implements ChannelAdapter {
  readonly name = "fake";
  readonly notifications: string[] = [];
  readonly sentApprovals: Array<{ id: string; html: string; messageId: string }> = [];
  readonly sentAsks: Array<{ id: string; html: string; options?: string[]; messageId: string }> = [];
  readonly resolvedUpdates: Array<{ messageId: string; html: string }> = [];
  private seq = 100;

  async sendNotification(htmlText: string): Promise<void> {
    this.notifications.push(htmlText);
  }

  async sendApprovalPrompt(id: string, htmlText: string): Promise<{ messageId: string }> {
    const messageId = String(++this.seq);
    this.sentApprovals.push({ id, html: htmlText, messageId });
    return { messageId };
  }

  async sendAskPrompt(
    id: string,
    htmlText: string,
    options?: string[],
  ): Promise<{ messageId: string }> {
    const messageId = String(++this.seq);
    this.sentAsks.push({
      id,
      html: htmlText,
      messageId,
      ...(options !== undefined ? { options } : {}),
    });
    return { messageId };
  }

  async updatePromptResolved(messageId: string, resolvedHtmlText: string): Promise<void> {
    this.resolvedUpdates.push({ messageId, html: resolvedHtmlText });
  }

  startListening(_onAction: (action: IncomingAction) => Promise<void>): void {}
  stopListening(): void {}
}

class FakeClock implements StateMachineClock {
  currentMs = 10_000;
  private nextHandle = 1;
  private readonly timers = new Map<number, { fireAt: number; fn: () => void }>();

  now(): number {
    return this.currentMs;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = this.nextHandle++;
    this.timers.set(id, { fireAt: this.currentMs + ms, fn });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    if (typeof handle === "number") {
      this.timers.delete(handle);
    }
  }

  advanceBy(ms: number): void {
    this.currentMs += ms;
    for (const [id, entry] of Array.from(this.timers.entries())) {
      if (entry.fireAt <= this.currentMs) {
        this.timers.delete(id);
        entry.fn();
      }
    }
  }
}

const stores: AuditStore[] = [];
const tempDirs: string[] = [];

function createRig(): { store: AuditStore; channel: FakeChannel; clock: FakeClock; sm: StateMachine } {
  const store = new AuditStore(openDatabase(":memory:"));
  stores.push(store);
  const channel = new FakeChannel();
  const clock = new FakeClock();
  const sm = new StateMachine({ store, channel, hostLabel: "test-host", clock });
  return { store, channel, clock, sm };
}

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devgate-daemon-test-"));
  tempDirs.push(dir);
  return dir;
}

async function waitUntil(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("StateMachine", () => {
  test("PENDING -> APPROVED with userNote", async () => {
    const { store, channel, sm } = createRig();
    const { id, promise } = sm.submitApproval({
      source: "mcp",
      action: "Run migration",
      detail: "bun run migrate",
      riskLevel: "high",
      cwd: "/app",
      timeoutSec: 60,
    });

    await Promise.resolve();
    expect(sm.pendingCount).toBe(1);
    const msgId = channel.sentApprovals[0]?.messageId ?? "";
    expect(sm.hasIndexedMessage(msgId)).toBe(true);

    const outcome = await sm.resolveApproval(id, true, "check backup first");
    expect(outcome).toEqual({ ok: true });

    const res = await promise;
    expect(res).toEqual({ id, approved: true, status: "APPROVED", note: "check backup first" });
    expect(sm.pendingCount).toBe(0);
    expect(sm.hasIndexedMessage(msgId)).toBe(false);
    expect(store.getApproval(id)?.status).toBe("APPROVED");
    expect(channel.resolvedUpdates.length).toBe(1);
    expect(channel.resolvedUpdates[0]?.html).toContain("[APPROVED]");
  });

  test("PENDING -> DENIED", async () => {
    const { store, sm } = createRig();
    const { id, promise } = sm.submitApproval({
      source: "cli",
      action: "Force push",
      detail: "git push --force",
      riskLevel: "high",
      cwd: "/app",
      timeoutSec: 60,
    });

    await Promise.resolve();
    const outcome = await sm.resolveApproval(id, false, "not on main");
    expect(outcome).toEqual({ ok: true });

    const res = await promise;
    expect(res).toEqual({ id, approved: false, status: "DENIED", note: "not on main" });
    expect(store.getApproval(id)?.status).toBe("DENIED");
  });

  test("PENDING -> TIMED_OUT automatically when deadline expires", async () => {
    const { store, clock, sm } = createRig();
    const { id, promise } = sm.submitApproval({
      source: "cli",
      action: "Deploy",
      detail: "deploy.sh",
      riskLevel: "medium",
      cwd: "/app",
      timeoutSec: 30,
    });

    await Promise.resolve();
    clock.advanceBy(30_000);

    const res = await promise;
    expect(res).toEqual({ id, approved: false, status: "TIMED_OUT", note: null });
    expect(store.getApproval(id)?.status).toBe("TIMED_OUT");
    expect(sm.pendingCount).toBe(0);
  });

  test("cancelRequest transitions to CANCELLED and clears messageIndex", async () => {
    const { store, channel, sm } = createRig();
    const { id, promise } = sm.submitApproval({
      source: "cli",
      action: "Delete bucket",
      detail: "rm -rf /tmp/bucket",
      riskLevel: "high",
      cwd: "/app",
      timeoutSec: 120,
    });

    await Promise.resolve();
    const msgId = channel.sentApprovals[0]?.messageId ?? "";
    expect(sm.hasIndexedMessage(msgId)).toBe(true);

    const cancelled = await sm.cancelRequest(id, "client_disconnected");
    expect(cancelled).toBe(true);

    const res = await promise;
    expect(res).toEqual({ id, approved: false, status: "CANCELLED", note: "client_disconnected" });
    expect(sm.hasIndexedMessage(msgId)).toBe(false);
    expect(store.getApproval(id)?.status).toBe("CANCELLED");
    expect(channel.resolvedUpdates[0]?.html).toContain("[CANCELLED]");
  });

  test("rejects second resolution on the same ID (anti-race condition)", async () => {
    const { store, sm } = createRig();
    const { id, promise } = sm.submitApproval({
      source: "mcp",
      action: "Restart service",
      detail: "systemctl restart app",
      riskLevel: "low",
      cwd: "/app",
      timeoutSec: 60,
    });

    await Promise.resolve();
    const first = await sm.resolveApproval(id, true, "go");
    const second = await sm.resolveApproval(id, false, "wait");

    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: false, reason: "already_resolved" });
    expect((await promise).status).toBe("APPROVED");
    expect(store.getApproval(id)?.status).toBe("APPROVED");
    expect(store.getApproval(id)?.userNote).toBe("go");
  });

  test("cancelAllPending cancels all active approvals and asks", async () => {
    const { store, sm } = createRig();
    const app = sm.submitApproval({
      source: "cli",
      action: "A1",
      detail: "cmd1",
      riskLevel: "low",
      cwd: "/app",
      timeoutSec: 60,
    });
    const ask = sm.submitAsk({
      source: "mcp",
      question: "Which DB?",
      cwd: "/app",
      timeoutSec: 60,
    });

    await Promise.resolve();
    expect(sm.pendingCount).toBe(2);

    await sm.cancelAllPending("daemon_shutdown");

    const appRes = await app.promise;
    const askRes = await ask.promise;
    expect(appRes.status).toBe("CANCELLED");
    expect(appRes.approved).toBe(false);
    expect(askRes.status).toBe("CANCELLED");
    expect(askRes.answered).toBe(false);
    expect(store.getApproval(app.id)?.status).toBe("CANCELLED");
    expect(sm.pendingCount).toBe(0);
  });

  test("routes native replies by messageId to matching ask or approval", async () => {
    const { channel, sm } = createRig();
    const ask = sm.submitAsk({
      source: "mcp",
      question: "Use SQLite or Postgres?",
      options: ["SQLite", "Postgres"],
      cwd: "/app",
      timeoutSec: 60,
    });
    const app = sm.submitApproval({
      source: "cli",
      action: "Run build",
      detail: "bun build",
      riskLevel: "low",
      cwd: "/app",
      timeoutSec: 60,
    });

    await Promise.resolve();
    const askMsgId = channel.sentAsks[0]?.messageId ?? "";
    const appMsgId = channel.sentApprovals[0]?.messageId ?? "";

    await sm.handleIncomingAction({
      kind: "reply",
      replyToMessageId: askMsgId,
      text: "Use SQLite for local mode",
    });
    await sm.handleIncomingAction({
      kind: "reply",
      replyToMessageId: appMsgId,
      text: "ok ship it",
    });

    const askRes = await ask.promise;
    const appRes = await app.promise;
    expect(askRes).toEqual({
      id: ask.id,
      answered: true,
      status: "ANSWERED",
      answer: "Use SQLite for local mode",
    });
    expect(appRes).toEqual({
      id: app.id,
      approved: true,
      status: "APPROVED",
      note: "ship it",
    });
  });

  test("routes free_text only when exactly one ask is pending", async () => {
    const { sm } = createRig();
    const ask = sm.submitAsk({
      source: "mcp",
      question: "Target branch?",
      cwd: "/app",
      timeoutSec: 60,
    });

    await Promise.resolve();
    await sm.handleIncomingAction({ kind: "free_text", text: "release/v1" });
    expect(await ask.promise).toEqual({
      id: ask.id,
      answered: true,
      status: "ANSWERED",
      answer: "release/v1",
    });
  });

  test("handles /status, /list, /history, /cancel, and /run presets with secret redaction", async () => {
    const store = new AuditStore(openDatabase(":memory:"));
    stores.push(store);
    const channel = new FakeChannel();
    const token = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2";
    const sm = new StateMachine({
      store,
      channel,
      hostLabel: "cmd-host",
      commands: {
        echoSecret: { cmd: `echo token=${token}`, timeout_sec: 10 },
        slow: { cmd: "sleep 2", timeout_sec: 0.05 },
      },
    });

    const pending = sm.submitApproval({
      source: "cli",
      action: "Pending item",
      detail: "echo hi",
      riskLevel: "low",
      cwd: "/tmp",
      timeoutSec: 60,
    });

    await sm.handleIncomingAction({ kind: "command", command: "list" });
    await sm.handleIncomingAction({ kind: "command", command: "status" });
    await sm.handleIncomingAction({ kind: "command", command: "cancel", id: pending.id });
    expect((await pending.promise).status).toBe("CANCELLED");

    await sm.handleIncomingAction({ kind: "command", command: "run", preset: "missing" });
    await sm.handleIncomingAction({ kind: "command", command: "run", preset: "echoSecret" });
    await sm.handleIncomingAction({ kind: "command", command: "run", preset: "slow" });

    await waitUntil(() => channel.notifications.length >= 6);

    await sm.handleIncomingAction({ kind: "command", command: "history", limit: 5 });

    const allMsgs = channel.notifications.join("\n---\n");
    expect(allMsgs).toContain("[PRESETS]");
    expect(allMsgs).toContain("[STATUS]");
    expect(allMsgs).toContain("[CANCELLED]");
    expect(allMsgs).toContain("Unknown preset");
    expect(allMsgs).toContain("[REDACTED:API_KEY]");
    expect(allMsgs).not.toContain(token);
    expect(allMsgs).toContain("timed out");
    expect(allMsgs).toContain("[HISTORY]");
  });
});

describe("Daemon Unix socket server & IPC lifecycle", () => {
  test("serves /health, /notify, /approve, /ask, abort cancellation, stale socket cleanup, and /shutdown", async () => {
    const dir = makeTempDir();
    const socketPath = path.join(dir, "devgate.sock");
    const pidPath = path.join(dir, "devgate.pid");

    // Simulate stale socket & dead PID left behind after kill -9
    fs.writeFileSync(socketPath, "stale");
    fs.writeFileSync(pidPath, "999999\n");

    acquirePidLock(pidPath, socketPath);
    const store = new AuditStore(openDatabase(":memory:"));
    stores.push(store);
    const channel = new FakeChannel();
    const sm = new StateMachine({ store, channel, hostLabel: "unix-host" });

    let shutdownTriggered = false;
    const server = startDaemonServer({
      socketPath,
      channelName: "telegram",
      version: "0.2.0",
      stateMachine: sm,
      onShutdown: () => {
        shutdownTriggered = true;
        server.stop(true);
        releasePidLock(pidPath, socketPath);
      },
    });

    try {
      const mode = fs.statSync(socketPath).mode & 0o777;
      expect(mode).toBe(0o600);

      const health = await checkHealth(socketPath);
      expect(health.ok).toBe(true);
      expect(health.channel).toBe("telegram");
      expect(health.pendingCount).toBe(0);

      await sendNotify(
        { source: "cli", title: "Tests", message: "All passed", level: "success", cwd: dir },
        socketPath,
      );
      expect(channel.notifications.length).toBe(1);

      // Test client disconnect abort on /approve
      const abortController = new AbortController();
      const pendingApprove = requestApproval(
        {
          source: "cli",
          action: "Long op",
          detail: "echo hi",
          riskLevel: "medium",
          cwd: dir,
          timeoutSec: 60,
        },
        socketPath,
        abortController.signal,
      );
      // Wait for the server to register the request before aborting.
      await waitUntil(() => sm.pendingCount === 1);
      expect(sm.pendingCount).toBe(1);
      abortController.abort();
      await expect(pendingApprove).rejects.toThrow();
      await waitUntil(() => sm.pendingCount === 0);
      expect(sm.pendingCount).toBe(0);

      // Test /ask normal resolution over Unix socket
      const askPromise = requestAsk(
        { source: "mcp", question: "Continue?", options: ["Yes", "No"], cwd: dir, timeoutSec: 60 },
        socketPath,
      );
      await waitUntil(() => channel.sentAsks.length >= 1);
      const askId = channel.sentAsks[0]?.id ?? "";
      await sm.resolveAsk(askId, "Yes");
      const askRes = await askPromise;
      expect(askRes).toEqual({ id: askId, answered: true, status: "ANSWERED", answer: "Yes" });

      // Test /shutdown
      await requestShutdown(socketPath);
      await waitUntil(() => shutdownTriggered);
      expect(shutdownTriggered).toBe(true);
      await expect(checkHealth(socketPath)).rejects.toThrow(DaemonUnavailableError);
    } finally {
      server.stop(true);
      releasePidLock(pidPath, socketPath);
    }
  });
});
