import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import type { AuditStats, HistoryEntry } from "../db/store";
import type { ApprovalStatus, NotifyLevel, RiskLevel } from "../types/domain";
import { ansi } from "../utils/ansi";
import { parseDurationSec } from "../utils/duration";

export class CliArgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliArgError";
  }
}

export function parseFlagArgs<const T extends ParseArgsOptionsConfig>(
  args: string[],
  options: T,
) {
  try {
    return parseArgs({ args, options, strict: true, allowPositionals: true });
  } catch (err) {
    throw new CliArgError(err instanceof Error ? err.message : String(err));
  }
}

export function parseRisk(raw?: string): RiskLevel {
  if (raw === undefined) return "medium";
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
  throw new CliArgError(`Invalid risk "${raw}"; expected low, medium, or high`);
}

export function parseLevel(raw?: string): NotifyLevel {
  if (raw === undefined) return "info";
  if (raw === "info" || raw === "success" || raw === "warn" || raw === "error") return raw;
  throw new CliArgError(`Invalid level "${raw}"; expected info, success, warn, or error`);
}

export function parseStatusFilter(raw?: string): ApprovalStatus | undefined {
  if (raw === undefined) return undefined;
  const upper = raw.toUpperCase();
  if (
    upper === "PENDING" ||
    upper === "APPROVED" ||
    upper === "DENIED" ||
    upper === "TIMED_OUT" ||
    upper === "CANCELLED"
  ) {
    return upper;
  }
  throw new CliArgError(`Invalid status "${raw}"`);
}

export function parsePositiveDuration(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  return parseDurationSec(raw, { minSec: 1 });
}

export function parseNonNegativeDuration(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  return parseDurationSec(raw, { minSec: 0 });
}

export function formatHistoryText(entries: readonly HistoryEntry[], color: boolean): string {
  if (entries.length === 0) {
    return "no history entries\n";
  }
  const lines = entries.map((row) => {
    const ts = new Date(row.createdAt).toISOString();
    const badge = row.approvalStatus ?? (row.exitCode !== null ? `exit=${row.exitCode}` : row.kind);
    return `${ansi.dim(ts, color)}  ${row.kind.padEnd(8)}  ${badge.padEnd(10)}  ${row.title}`;
  });
  return `${lines.join("\n")}\n`;
}

export function formatStatsText(stats: AuditStats, color: boolean): string {
  const rate =
    stats.approvals.approvalRate === null
      ? "n/a"
      : `${Math.round(stats.approvals.approvalRate * 100)}%`;
  return (
    [
      `events: ${ansi.bold(String(stats.totalEvents), color)}`,
      `approvals: ${stats.approvals.total} (approved ${stats.approvals.approved}, denied ${stats.approvals.denied}, timed_out ${stats.approvals.timedOut}, cancelled ${stats.approvals.cancelled}, pending ${stats.approvals.pending}, rate ${rate})`,
      `secrets redacted: ${stats.totalSecretsRedacted}`,
    ].join("\n") + "\n"
  );
}

export async function withAbortableSignal(
  fn: (signal: AbortSignal) => Promise<number>,
): Promise<number> {
  const controller = new AbortController();
  let interrupted = false;
  const onSigInt = () => {
    interrupted = true;
    controller.abort();
  };
  process.on("SIGINT", onSigInt);
  try {
    return await fn(controller.signal);
  } catch (err) {
    if (interrupted || (err instanceof Error && err.name === "AbortError")) return 130;
    throw err;
  } finally {
    process.removeListener("SIGINT", onSigInt);
  }
}

export function splitDashCommand(args: string[]): { flagArgs: string[]; cmdFromDash: string[]; hasDash: boolean } {
  const dashIdx = args.indexOf("--");
  if (dashIdx === -1) {
    return { flagArgs: args, cmdFromDash: [], hasDash: false };
  }
  return { flagArgs: args.slice(0, dashIdx), cmdFromDash: args.slice(dashIdx + 1), hasDash: true };
}
