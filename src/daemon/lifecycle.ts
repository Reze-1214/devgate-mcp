import * as fs from "node:fs";
import * as path from "node:path";
import { TelegramAdapter } from "../channels/telegram";
import { openStore } from "../db/store";
import { loadConfig } from "../utils/config";
import { ensureDir, getXdgPaths, type WritableLog } from "../utils/paths";
import { startDaemonServer } from "./server";
import { StateMachine } from "./state-machine";

const UPDATE_OFFSET_KEY = "telegram_update_offset";

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

export function readRunningPid(pidPath: string): number | null {
  let raw: string;
  try {
    raw = fs.readFileSync(pidPath, "utf8").trim();
  } catch {
    return null;
  }
  const pid = Number(raw);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return isProcessAlive(pid) ? pid : null;
}

export function acquirePidLock(pidPath: string, socketPath: string): void {
  ensureDir(path.dirname(pidPath), 0o700);
  ensureDir(path.dirname(socketPath), 0o700);

  const activePid = readRunningPid(pidPath);
  if (activePid !== null) {
    throw new Error(`devgate daemon is already running (PID ${activePid})`);
  }

  // Clean up stale PID and Unix socket files left by an ungraceful crash or kill -9.
  safeUnlink(socketPath);
  safeUnlink(pidPath);

  const tmpPath = `${pidPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${process.pid}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, pidPath);
}

export function releasePidLock(pidPath: string, socketPath: string): void {
  safeUnlink(socketPath);
  safeUnlink(pidPath);
}

export interface RunDaemonOptions {
  configPath?: string;
  dbPath?: string;
  pidPath?: string;
  socketPath?: string;
  version?: string;
  stderr?: WritableLog;
  onReady?: () => void;
}

export async function runDaemonForeground(options: RunDaemonOptions = {}): Promise<void> {
  const xdg = getXdgPaths();
  const stderr = options.stderr ?? process.stderr;
  const configPath = options.configPath ?? xdg.configPath;
  const dbPath = options.dbPath ?? xdg.dbPath;
  const pidPath = options.pidPath ?? xdg.pidPath;
  const socketPath = options.socketPath ?? xdg.socketPath;
  const version = options.version ?? "0.3.0";

  const config = loadConfig(configPath, stderr);
  const store = openStore(dbPath);

  const savedOffsetRaw = store.getMeta(UPDATE_OFFSET_KEY);
  const initialOffset = savedOffsetRaw !== null ? Number(savedOffsetRaw) : 0;

  const channel = new TelegramAdapter({
    config: config.telegram,
    initialOffset: Number.isInteger(initialOffset) && initialOffset > 0 ? initialOffset : 0,
    onOffsetUpdate: (nextOffset) => {
      store.setMeta(UPDATE_OFFSET_KEY, String(nextOffset));
    },
    stderr,
  });

  const stateMachine = new StateMachine({
    store,
    channel,
    hostLabel: config.host_label,
    commands: config.commands,
    redactionConfig: config.redaction,
    logTailLines: config.defaults.log_tail_lines,
    stderr,
  });

  acquirePidLock(pidPath, socketPath);

  let shuttingDown = false;
  let resolveDone: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    channel.stopListening();
    await stateMachine.cancelAllPending("daemon_shutdown");
    server.stop(true);
    store.close();
    releasePidLock(pidPath, socketPath);

    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    resolveDone?.();
  };

  const onSignal = () => {
    void shutdown();
  };

  const server = startDaemonServer({
    socketPath,
    channelName: channel.name,
    version,
    stateMachine,
    onShutdown: () => {
      void shutdown();
    },
  });

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  channel.startListening((action) => stateMachine.handleIncomingAction(action));
  void channel.syncBotCommands().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    stderr.write(`telegram setMyCommands failed: ${msg}\n`);
  });
  options.onReady?.();
  await done;
}

function safeUnlink(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return;
    }
    throw err;
  }
}
