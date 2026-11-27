import type { Database } from "bun:sqlite";
import type { ApprovalRecord, ApprovalStatus, AuditEvent, RedactionHit } from "../types/domain";
import {
  mapApprovalRow,
  mapHistoryRow,
  type ApprovalRow,
  type HistoryEntry,
  type HistoryRow,
} from "./mappers";
import { openDatabase, runMigrations } from "./schema";
import { computeAuditStats, type AuditStats } from "./stats";

export type { HistoryEntry } from "./mappers";
export type { AuditStats } from "./stats";

export interface HistoryQueryOptions {
  limit?: number;
  status?: ApprovalStatus;
}

interface MetaRow {
  value: string;
}

export function openStore(dbPath: string): AuditStore {
  return new AuditStore(openDatabase(dbPath));
}

export class AuditStore {
  constructor(private readonly db: Database) {
    this.db.exec("PRAGMA foreign_keys = ON;");
    runMigrations(this.db);
  }

  close(): void {
    this.db.close();
  }

  recordEvent(event: AuditEvent, redactions: readonly RedactionHit[] = []): void {
    const tx = this.db.transaction(() => {
      this.insertEventRow(event);
      this.insertRedactionRows(event.id, event.createdAt, redactions);
    });
    tx();
  }

  createApproval(
    event: AuditEvent,
    approval: ApprovalRecord,
    redactions: readonly RedactionHit[] = [],
  ): void {
    const tx = this.db.transaction(() => {
      this.insertEventRow(event);
      this.db
        .query(
          `INSERT INTO approvals (
            id, event_id, risk_level, summary, detail, status, user_note, requested_at, resolved_at, timeout_sec
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          approval.id,
          approval.eventId,
          approval.riskLevel,
          approval.summary,
          approval.detail,
          approval.status,
          approval.userNote,
          approval.requestedAt,
          approval.resolvedAt,
          approval.timeoutSec,
        );
      this.insertRedactionRows(event.id, event.createdAt, redactions);
    });
    tx();
  }

  resolveApproval(
    id: string,
    status: Exclude<ApprovalStatus, "PENDING">,
    userNote: string | null,
    resolvedAt: number,
  ): boolean {
    const result = this.db
      .query(
        `UPDATE approvals
         SET status = ?, user_note = ?, resolved_at = ?
         WHERE id = ? AND status = 'PENDING'`,
      )
      .run(status, userNote, resolvedAt, id);
    return result.changes > 0;
  }

  getApproval(id: string): ApprovalRecord | null {
    const row = this.db
      .query<ApprovalRow, [string]>(
        `SELECT id, event_id, risk_level, summary, detail, status, user_note, requested_at, resolved_at, timeout_sec
         FROM approvals WHERE id = ?`,
      )
      .get(id);
    return row ? mapApprovalRow(row) : null;
  }

  listHistory(options: HistoryQueryOptions = {}): HistoryEntry[] {
    const limit = options.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`History limit must be a positive integer, got ${limit}`);
    }

    const columns = `
      e.id AS event_id, e.source AS source, e.kind AS kind, e.title AS title,
      e.command AS command, e.cwd AS cwd, e.exit_code AS exit_code,
      e.duration_ms AS duration_ms, e.created_at AS created_at,
      a.id AS approval_id, a.risk_level AS risk_level, a.status AS approval_status,
      a.user_note AS user_note, a.resolved_at AS resolved_at
    `;

    const rows = options.status
      ? this.db
          .query<HistoryRow, [string, number]>(
            `SELECT ${columns} FROM events e
             INNER JOIN approvals a ON a.event_id = e.id
             WHERE a.status = ?
             ORDER BY e.created_at DESC, e.rowid DESC LIMIT ?`,
          )
          .all(options.status, limit)
      : this.db
          .query<HistoryRow, [number]>(
            `SELECT ${columns} FROM events e
             LEFT JOIN approvals a ON a.event_id = e.id
             ORDER BY e.created_at DESC, e.rowid DESC LIMIT ?`,
          )
          .all(limit);

    return rows.map(mapHistoryRow);
  }

  getStats(): AuditStats {
    return computeAuditStats(this.db);
  }

  getMeta(key: string): string | null {
    const row = this.db
      .query<MetaRow, [string]>("SELECT value FROM kv_meta WHERE key = ?")
      .get(key);
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .query(
        `INSERT INTO kv_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  private insertEventRow(event: AuditEvent): void {
    this.db
      .query(
        `INSERT INTO events (id, source, kind, title, command, cwd, exit_code, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.source,
        event.kind,
        event.title,
        event.command,
        event.cwd,
        event.exitCode,
        event.durationMs,
        event.createdAt,
      );
  }

  private insertRedactionRows(
    eventId: string,
    createdAt: number,
    redactions: readonly RedactionHit[],
  ): void {
    if (redactions.length === 0) return;
    const stmt = this.db.query(
      `INSERT INTO redactions (event_id, rule_type, count, created_at) VALUES (?, ?, ?, ?)`,
    );
    for (const hit of redactions) {
      if (hit.count > 0) {
        stmt.run(eventId, hit.ruleType, hit.count, createdAt);
      }
    }
  }
}
