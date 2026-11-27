import * as fs from "node:fs";
import * as path from "node:path";
import { readRunningPid } from "../daemon/lifecycle";
import { openStore, type AuditStats, type HistoryEntry } from "../db/store";
import { redactText } from "../security/redactor";
import type { DevgateConfig } from "../types/config";
import type { ApprovalStatus, NotifyLevel, RiskLevel } from "../types/domain";
import type { ApprovalResponse, AskResponse, DaemonStatusResponse } from "../types/protocol";
import { ConfigError, loadConfig } from "../utils/config";
import { getXdgPaths } from "../utils/paths";
import {
  DaemonUnavailableError,
  checkHealth,
  requestApproval,
  requestAsk,
  requestShutdown,
  sendNotify,
} from "./ipc";

export function tryLoadConfig(configPath?: string): DevgateConfig | null {
  const resolved = configPath ?? getXdgPaths().configPath;
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return loadConfig(resolved);
}

export async function startDaemonDetached(): Promise<DaemonStatusResponse> {
  const xdg = getXdgPaths();
  // Validate config before spawning background daemon so invalid config fails immediately.
  loadConfig(xdg.configPath);

  const runningPid = readRunningPid(xdg.pidPath);
  if (runningPid !== null) {
    throw new Error(`devgate daemon is already running (PID ${runningPid})`);
  }

  const isBunRuntime = path.basename(process.execPath).startsWith("bun");
  const entry = process.argv[1];
  const cmd =
    isBunRuntime && entry !== undefined && !entry.startsWith("/$bunfs/")
      ? [process.execPath, entry, "daemon", "run-fg"]
      : [process.execPath, "daemon", "run-fg"];

  const child = Bun.spawn(cmd, {
    stdout: "ignore",
    stderr: "ignore",
    stdin: "ignore",
    detached: true,
  });
  child.unref();

  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      return await checkHealth(xdg.socketPath);
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error("Timed out waiting for devgate daemon /health");
}

export async function stopDaemon(): Promise<void> {
  const xdg = getXdgPaths();
  await requestShutdown(xdg.socketPath);
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try {
      await checkHealth(xdg.socketPath);
      await new Promise((r) => setTimeout(r, 40));
    } catch (err) {
      if (err instanceof DaemonUnavailableError) return;
      throw err;
    }
  }
}

export async function getDaemonStatus(): Promise<DaemonStatusResponse | null> {
  try {
    return await checkHealth(getXdgPaths().socketPath);
  } catch (err) {
    if (err instanceof DaemonUnavailableError) return null;
    throw err;
  }
}

export async function sendCliNotify(params: {
  title: string;
  message: string;
  level: NotifyLevel;
  cwd: string;
}): Promise<void> {
  const cfg = tryLoadConfig();
  const redactionCfg = cfg?.redaction;
  const redactOpts = { cwd: params.cwd, ...(redactionCfg ? { config: redactionCfg } : {}) };
  const titleR = redactText(params.title, redactOpts);
  const msgR = redactText(params.message, redactOpts);
  const hits = [...titleR.hits, ...msgR.hits];

  await sendNotify({
    source: "cli",
    title: titleR.sanitized,
    message: msgR.sanitized,
    level: params.level,
    cwd: params.cwd,
    ...(hits.length > 0 ? { redactions: hits } : {}),
  });
}

export async function sendCliApprove(params: {
  action: string;
  detail: string;
  riskLevel: RiskLevel;
  timeoutSec: number;
  cwd: string;
  signal: AbortSignal;
}): Promise<ApprovalResponse> {
  const cfg = tryLoadConfig();
  const redactOpts = { cwd: params.cwd, ...(cfg ? { config: cfg.redaction } : {}) };
  const actionR = redactText(params.action, redactOpts);
  const detailR = redactText(params.detail, redactOpts);
  const hits = [...actionR.hits, ...detailR.hits];

  return requestApproval(
    {
      source: "cli",
      action: actionR.sanitized,
      detail: detailR.sanitized,
      riskLevel: params.riskLevel,
      cwd: params.cwd,
      timeoutSec: params.timeoutSec,
      ...(hits.length > 0 ? { redactions: hits } : {}),
    },
    undefined,
    params.signal,
  );
}

export async function sendCliAsk(params: {
  question: string;
  options?: string[];
  timeoutSec: number;
  cwd: string;
  signal: AbortSignal;
}): Promise<AskResponse> {
  const cfg = tryLoadConfig();
  const redactOpts = { cwd: params.cwd, ...(cfg ? { config: cfg.redaction } : {}) };
  const qR = redactText(params.question, redactOpts);
  const hits = [...qR.hits];
  const sanitizedOptions = params.options?.map((opt) => {
    const r = redactText(opt, redactOpts);
    hits.push(...r.hits);
    return r.sanitized;
  });

  return requestAsk(
    {
      source: "cli",
      question: qR.sanitized,
      cwd: params.cwd,
      timeoutSec: params.timeoutSec,
      ...(sanitizedOptions !== undefined ? { options: sanitizedOptions } : {}),
      ...(hits.length > 0 ? { redactions: hits } : {}),
    },
    undefined,
    params.signal,
  );
}

export function queryHistory(limit: number, status?: ApprovalStatus): HistoryEntry[] {
  const store = openStore(getXdgPaths().dbPath);
  try {
    return store.listHistory(status ? { limit, status } : { limit });
  } finally {
    store.close();
  }
}

export function queryStats(): AuditStats {
  const store = openStore(getXdgPaths().dbPath);
  try {
    return store.getStats();
  } finally {
    store.close();
  }
}

export { ConfigError };
