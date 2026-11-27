import type { Database } from "bun:sqlite";

export interface AuditStats {
  totalEvents: number;
  approvals: {
    total: number;
    approved: number;
    denied: number;
    timedOut: number;
    cancelled: number;
    pending: number;
    approvalRate: number | null;
  };
  totalSecretsRedacted: number;
  redactionsByRule: Record<string, number>;
}

interface CountRow {
  count: number;
}

interface StatusCountRow {
  status: string;
  count: number;
}

interface RedactionSumRow {
  rule_type: string;
  total: number;
}

export function computeAuditStats(db: Database): AuditStats {
  const totalRow = db.query<CountRow, []>("SELECT COUNT(*) AS count FROM events").get();
  const statusRows = db
    .query<StatusCountRow, []>("SELECT status, COUNT(*) AS count FROM approvals GROUP BY status")
    .all();

  const counts = {
    APPROVED: 0,
    DENIED: 0,
    TIMED_OUT: 0,
    CANCELLED: 0,
    PENDING: 0,
  };
  for (const row of statusRows) {
    switch (row.status) {
      case "APPROVED":
        counts.APPROVED = row.count;
        break;
      case "DENIED":
        counts.DENIED = row.count;
        break;
      case "TIMED_OUT":
        counts.TIMED_OUT = row.count;
        break;
      case "CANCELLED":
        counts.CANCELLED = row.count;
        break;
      case "PENDING":
        counts.PENDING = row.count;
        break;
    }
  }

  const totalApprovals =
    counts.APPROVED + counts.DENIED + counts.TIMED_OUT + counts.CANCELLED + counts.PENDING;
  const decided = counts.APPROVED + counts.DENIED;

  const redactionRows = db
    .query<RedactionSumRow, []>(
      "SELECT rule_type, COALESCE(SUM(count), 0) AS total FROM redactions GROUP BY rule_type",
    )
    .all();

  const redactionsByRule: Record<string, number> = {};
  let totalSecretsRedacted = 0;
  for (const row of redactionRows) {
    redactionsByRule[row.rule_type] = row.total;
    totalSecretsRedacted += row.total;
  }

  return {
    totalEvents: totalRow?.count ?? 0,
    approvals: {
      total: totalApprovals,
      approved: counts.APPROVED,
      denied: counts.DENIED,
      timedOut: counts.TIMED_OUT,
      cancelled: counts.CANCELLED,
      pending: counts.PENDING,
      approvalRate: decided > 0 ? counts.APPROVED / decided : null,
    },
    totalSecretsRedacted,
    redactionsByRule,
  };
}
