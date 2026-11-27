import { mergeRedactionHits, redactText } from "../security/redactor";
import type { RedactionConfig } from "../types/config";
import type { RedactionHit, RiskLevel } from "../types/domain";
import type {
  ApprovalRequest,
  ApprovalResponse,
  NotifyRequest,
} from "../types/protocol";
import type { WritableLog } from "../utils/paths";
import { RingBuffer } from "../utils/ring-buffer";
import { pumpStreamToRingBuffer } from "../utils/stream";
import { requestApproval, sendNotify } from "./ipc";

export interface RunnerIpc {
  requestApproval(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalResponse>;
  sendNotify(req: NotifyRequest): Promise<void>;
}

export interface RunOptions {
  command: string[];
  cwd?: string;
  confirm?: boolean;
  riskLevel?: RiskLevel;
  timeoutSec?: number;
  minDurationSec?: number;
  onFail?: boolean;
  title?: string;
  logTailLines?: number;
  redactionConfig?: Partial<RedactionConfig>;
  ipc?: RunnerIpc;
  stdout?: WritableLog;
  stderr?: WritableLog;
  now?: () => number;
}

const DEFAULT_IPC: RunnerIpc = {
  requestApproval: (req, signal) => requestApproval(req, undefined, signal),
  sendNotify: (req) => sendNotify(req),
};

export async function runWrappedCommand(options: RunOptions): Promise<number> {
  if (options.command.length === 0) {
    throw new Error("No command specified after --");
  }

  const cwd = options.cwd ?? process.cwd();
  const confirm = options.confirm ?? false;
  const riskLevel = options.riskLevel ?? "medium";
  const timeoutSec = options.timeoutSec ?? 300;
  const minDurationSec = options.minDurationSec ?? 0;
  const onFail = options.onFail ?? false;
  const logTailLines = options.logTailLines ?? 25;
  const ipc = options.ipc ?? DEFAULT_IPC;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const now = options.now ?? Date.now;

  const rawCommand = options.command.join(" ");
  const redactOpts = {
    cwd,
    ...(options.redactionConfig !== undefined ? { config: options.redactionConfig } : {}),
  };

  if (confirm) {
    const cmdRedacted = redactText(rawCommand, redactOpts);
    const gateCode = await awaitConfirmGate({
      action: options.title ?? `Run: ${cmdRedacted.sanitized}`,
      detail: cmdRedacted.sanitized,
      riskLevel,
      cwd,
      timeoutSec,
      redactions: cmdRedacted.hits,
      ipc,
      stderr,
    });
    if (gateCode !== 0) {
      return gateCode;
    }
  }

  const startedAt = now();
  const ringBuffer = new RingBuffer(logTailLines);

  const proc = Bun.spawn(options.command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "inherit",
  });

  const forwardSignal = (sig: NodeJS.Signals) => {
    try {
      proc.kill(sig);
    } catch {
      // Child may have already exited.
    }
  };
  const onSigInt = () => forwardSignal("SIGINT");
  const onSigTerm = () => forwardSignal("SIGTERM");
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  let exitCode: number;
  try {
    const [code] = await Promise.all([
      proc.exited,
      pumpStreamToRingBuffer(proc.stdout, ringBuffer, stdout),
      pumpStreamToRingBuffer(proc.stderr, ringBuffer, stderr),
    ]);
    exitCode = code;
  } finally {
    process.removeListener("SIGINT", onSigInt);
    process.removeListener("SIGTERM", onSigTerm);
  }

  const durationMs = Math.max(0, now() - startedAt);
  const shouldNotify = (!onFail || exitCode !== 0) && durationMs >= minDurationSec * 1000;

  if (shouldNotify) {
    const cmdRedacted = redactText(rawCommand, redactOpts);
    const logRedacted = redactText(ringBuffer.toArray().join("\n"), redactOpts);
    const titleRedacted = redactText(
      options.title ?? (exitCode === 0 ? "Command completed" : "Command failed"),
      redactOpts,
    );
    const mergedHits = mergeRedactionHits(cmdRedacted.hits, logRedacted.hits, titleRedacted.hits);

    try {
      await ipc.sendNotify({
        source: "cli",
        title: titleRedacted.sanitized,
        message: logRedacted.sanitized,
        level: exitCode === 0 ? "success" : "error",
        cwd,
        command: cmdRedacted.sanitized,
        exitCode,
        durationMs,
        ...(mergedHits.length > 0 ? { redactions: mergedHits } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      stderr.write(`warning: failed to send notification: ${msg}\n`);
    }
  }

  return exitCode;
}

async function awaitConfirmGate(params: {
  action: string;
  detail: string;
  riskLevel: RiskLevel;
  cwd: string;
  timeoutSec: number;
  redactions: RedactionHit[];
  ipc: RunnerIpc;
  stderr: WritableLog;
}): Promise<number> {
  const controller = new AbortController();
  let interrupted = false;
  const onSigInt = () => {
    interrupted = true;
    controller.abort();
  };
  process.on("SIGINT", onSigInt);

  try {
    const res = await params.ipc.requestApproval(
      {
        source: "cli",
        action: params.action,
        detail: params.detail,
        riskLevel: params.riskLevel,
        cwd: params.cwd,
        timeoutSec: params.timeoutSec,
        ...(params.redactions.length > 0 ? { redactions: params.redactions } : {}),
      },
      controller.signal,
    );

    if (!res.approved) {
      const noteSuffix = res.note ? ` (${res.note})` : "";
      params.stderr.write(`aborted: approval ${res.status.toLowerCase()}${noteSuffix}\n`);
      return 126;
    }
    return 0;
  } catch (err) {
    if (interrupted || (err instanceof Error && err.name === "AbortError")) {
      params.stderr.write("aborted: cancelled by SIGINT\n");
      return 130;
    }
    const msg = err instanceof Error ? err.message : String(err);
    params.stderr.write(`error: approval request failed: ${msg}\n`);
    return 1;
  } finally {
    process.removeListener("SIGINT", onSigInt);
  }
}
