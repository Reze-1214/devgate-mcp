import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { CURRENT_SCHEMA_VERSION, openDatabase, runMigrations } from "../src/db/schema";
import { AuditStore } from "../src/db/store";
import type { ApprovalRecord, AuditEvent } from "../src/types/domain";

const openStores: AuditStore[] = [];

function createMemoryStore(): AuditStore {
  const db = openDatabase(":memory:");
  const store = new AuditStore(db);
  openStores.push(store);
  return store;
}

afterEach(() => {
  while (openStores.length > 0) {
    openStores.pop()?.close();
  }
});

describe("SQLite schema and store", () => {
  test("migrations are idempotent when run multiple times", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    runMigrations(db);

    const row = db.query<{ user_version: number }, []>("PRAGMA user_version").get();
    expect(row?.user_version).toBe(CURRENT_SCHEMA_VERSION);
    db.close();
  });

  test("stores events, approvals, redactions and queries history with filters", () => {
    const store = createMemoryStore();

    const runEvent: AuditEvent = {
      id: "evt-run-1",
      source: "cli",
      kind: "run",
      title: "Build project",
      command: "bun test",
      cwd: "/tmp/proj",
      exitCode: 0,
      durationMs: 450,
      createdAt: 1000,
    };
    store.recordEvent(runEvent, [{ ruleType: "API_KEY", count: 2 }]);

    const appEvent1: AuditEvent = {
      id: "evt-app-1",
      source: "mcp",
      kind: "approval",
      title: "Run database migration",
      command: "bun run migrate",
      cwd: "/tmp/proj",
      exitCode: null,
      durationMs: null,
      createdAt: 2000,
    };
    const app1: ApprovalRecord = {
      id: "K7M2",
      eventId: appEvent1.id,
      riskLevel: "high",
      summary: "Run database migration",
      detail: "DATABASE_URL=postgres://user:[REDACTED:DB_URL]@localhost/db",
      status: "PENDING",
      userNote: null,
      requestedAt: 2000,
      resolvedAt: null,
      timeoutSec: 300,
    };
    store.createApproval(appEvent1, app1, [
      { ruleType: "DB_URL", count: 1 },
      { ruleType: "ENV_MATCH", count: 3 },
    ]);

    const appEvent2: AuditEvent = {
      id: "evt-app-2",
      source: "cli",
      kind: "approval",
      title: "Delete temp files",
      command: "rm -rf ./tmp",
      cwd: "/tmp/proj",
      exitCode: null,
      durationMs: null,
      createdAt: 3000,
    };
    const app2: ApprovalRecord = {
      id: "P9Q4",
      eventId: appEvent2.id,
      riskLevel: "medium",
      summary: "Delete temp files",
      detail: "rm -rf ./tmp",
      status: "PENDING",
      userNote: null,
      requestedAt: 3000,
      resolvedAt: null,
      timeoutSec: 120,
    };
    store.createApproval(appEvent2, app2);

    expect(store.resolveApproval("K7M2", "APPROVED", "check backup first", 2500)).toBe(true);
    // Second resolution on same approval must fail atomically
    expect(store.resolveApproval("K7M2", "DENIED", "changed mind", 2600)).toBe(false);
    expect(store.resolveApproval("P9Q4", "DENIED", "unsafe", 3400)).toBe(true);

    const fetched = store.getApproval("K7M2");
    expect(fetched?.status).toBe("APPROVED");
    expect(fetched?.userNote).toBe("check backup first");
    expect(fetched?.resolvedAt).toBe(2500);

    const allHistory = store.listHistory({ limit: 10 });
    expect(allHistory.length).toBe(3);
    expect(allHistory[0]?.eventId).toBe("evt-app-2");
    expect(allHistory[1]?.approvalId).toBe("K7M2");
    expect(allHistory[2]?.approvalId).toBeNull();

    const limitedHistory = store.listHistory({ limit: 2 });
    expect(limitedHistory.length).toBe(2);

    const approvedOnly = store.listHistory({ status: "APPROVED" });
    expect(approvedOnly.length).toBe(1);
    expect(approvedOnly[0]?.approvalId).toBe("K7M2");

    const deniedOnly = store.listHistory({ status: "DENIED" });
    expect(deniedOnly.length).toBe(1);
    expect(deniedOnly[0]?.approvalId).toBe("P9Q4");
  });

  test("aggregates stats accurately", () => {
    const store = createMemoryStore();

    const emptyStats = store.getStats();
    expect(emptyStats.totalEvents).toBe(0);
    expect(emptyStats.approvals.approvalRate).toBeNull();
    expect(emptyStats.totalSecretsRedacted).toBe(0);

    store.recordEvent(
      {
        id: "e1",
        source: "cli",
        kind: "notify",
        title: "Done",
        command: null,
        cwd: "/tmp",
        exitCode: 0,
        durationMs: 100,
        createdAt: 100,
      },
      [{ ruleType: "JWT", count: 2 }],
    );

    store.createApproval(
      {
        id: "e2",
        source: "mcp",
        kind: "approval",
        title: "A1",
        command: "cmd1",
        cwd: "/tmp",
        exitCode: null,
        durationMs: null,
        createdAt: 200,
      },
      {
        id: "A111",
        eventId: "e2",
        riskLevel: "low",
        summary: "A1",
        detail: "cmd1",
        status: "PENDING",
        userNote: null,
        requestedAt: 200,
        resolvedAt: null,
        timeoutSec: 60,
      },
      [{ ruleType: "API_KEY", count: 1 }],
    );
    store.resolveApproval("A111", "APPROVED", null, 250);

    store.createApproval(
      {
        id: "e3",
        source: "mcp",
        kind: "approval",
        title: "A2",
        command: "cmd2",
        cwd: "/tmp",
        exitCode: null,
        durationMs: null,
        createdAt: 300,
      },
      {
        id: "B222",
        eventId: "e3",
        riskLevel: "high",
        summary: "A2",
        detail: "cmd2",
        status: "PENDING",
        userNote: null,
        requestedAt: 300,
        resolvedAt: null,
        timeoutSec: 60,
      },
    );
    store.resolveApproval("B222", "TIMED_OUT", null, 360);

    const stats = store.getStats();
    expect(stats.totalEvents).toBe(3);
    expect(stats.approvals.total).toBe(2);
    expect(stats.approvals.approved).toBe(1);
    expect(stats.approvals.denied).toBe(0);
    expect(stats.approvals.timedOut).toBe(1);
    expect(stats.approvals.approvalRate).toBe(1);
    expect(stats.totalSecretsRedacted).toBe(3);
    expect(stats.redactionsByRule).toEqual({ JWT: 2, API_KEY: 1 });
  });

  test("persists and updates kv_meta values such as telegram_update_offset", () => {
    const store = createMemoryStore();
    expect(store.getMeta("telegram_update_offset")).toBeNull();

    store.setMeta("telegram_update_offset", "42");
    expect(store.getMeta("telegram_update_offset")).toBe("42");

    store.setMeta("telegram_update_offset", "105");
    expect(store.getMeta("telegram_update_offset")).toBe("105");
  });
});
