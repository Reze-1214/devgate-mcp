#!/usr/bin/env bun
import {
  getDaemonStatus,
  queryHistory,
  queryStats,
  sendCliApprove,
  sendCliAsk,
  sendCliNotify,
  startDaemonDetached,
  stopDaemon,
  tryLoadConfig,
} from "./client/cli-actions";
import {
  CliArgError,
  formatHistoryText,
  formatStatsText,
  parseFlagArgs,
  parseLevel,
  parseNonNegativeDuration,
  parsePositiveDuration,
  parseRisk,
  parseStatusFilter,
  splitDashCommand,
  withAbortableSignal,
} from "./client/cli-parse";
import { runInit } from "./client/init";
import { runWrappedCommand } from "./client/runner";
import { writeSystemdUnit } from "./client/systemd";
import { runDaemonForeground } from "./daemon/lifecycle";
import { runMcpServer } from "./mcp/server";
import { ansi, shouldUseColor } from "./utils/ansi";
import { ConfigError } from "./utils/config";

const VERSION = "0.3.0";

const HELP_TEXT = `devgate ${VERSION}

Usage:
  devgate init [--systemd]
  devgate daemon <start|stop|status|run-fg> [--json]
  devgate run [options] -- <command...>
  devgate notify <message> [--title <text>] [--level <info|success|warn|error>]
  devgate approve <action> [--detail <text>] [--risk <low|medium|high>] [--timeout <dur>] [--json]
  devgate ask <question> [--options <a,b,c>] [--timeout <dur>] [--json]
  devgate mcp
  devgate history [--limit <n>] [--status <approved|denied|timed_out|pending|cancelled>] [--json]
  devgate stats [--json]
  devgate --help | --version
`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    process.stdout.write(HELP_TEXT);
    return 0;
  }
  if (args[0] === "--version" || args[0] === "-v") {
    process.stdout.write(`devgate ${VERSION}\n`);
    return 0;
  }

  const [sub, ...rest] = args;
  const color = shouldUseColor(process.stdout);

  switch (sub) {
    case "init": {
      const { values } = parseFlagArgs(rest, { systemd: { type: "boolean" } });
      const res = await runInit();
      process.stdout.write(`config saved: ${res.configPath} (bot ${res.botUsername}, host ${res.hostLabel})\n`);
      if (values.systemd) {
        const unitPath = writeSystemdUnit();
        process.stdout.write(`systemd unit saved: ${unitPath}\nrun: systemctl --user daemon-reload && systemctl --user enable --now devgate.service\n`);
      }
      return 0;
    }
    case "daemon":
      return handleDaemon(rest, color);
    case "run":
      return handleRun(rest);
    case "notify":
      return handleNotify(rest);
    case "approve":
      return handleApprove(rest, color);
    case "ask":
      return handleAsk(rest);
    case "mcp":
      return handleMcp(rest);
    case "history":
      return handleHistory(rest, color);
    case "stats":
      return handleStats(rest, color);
    default:
      throw new CliArgError(`Unknown command "${sub}". Run devgate --help`);
  }
}

async function handleDaemon(args: string[], color: boolean): Promise<number> {
  const { values, positionals } = parseFlagArgs(args, { json: { type: "boolean" } });
  const action = positionals[0];
  if (!action) throw new CliArgError("Usage: devgate daemon <start|stop|status|run-fg>");

  if (action === "run-fg") {
    await runDaemonForeground({ version: VERSION });
    return 0;
  }
  if (action === "start") {
    const status = await startDaemonDetached();
    process.stdout.write(`daemon started (pid ${status.pid}, channel ${status.channel})\n`);
    return 0;
  }
  if (action === "stop") {
    await stopDaemon();
    process.stdout.write("daemon stopped\n");
    return 0;
  }
  if (action === "status") {
    const status = await getDaemonStatus();
    if (values.json) {
      process.stdout.write(`${JSON.stringify(status ?? { ok: false, running: false })}\n`);
      return status ? 0 : 1;
    }
    process.stdout.write(
      status
        ? `daemon: ${ansi.green("running", color)} (pid ${status.pid}, uptime ${status.uptimeSec}s, channel ${status.channel}, pending ${status.pendingCount})\n`
        : `daemon: ${ansi.yellow("stopped", color)}\n`,
    );
    return status ? 0 : 1;
  }
  throw new CliArgError(`Unknown daemon subcommand "${action}"`);
}

async function handleRun(args: string[]): Promise<number> {
  const { flagArgs, cmdFromDash, hasDash } = splitDashCommand(args);
  const { values, positionals } = parseFlagArgs(flagArgs, {
    confirm: { type: "boolean" },
    risk: { type: "string" },
    timeout: { type: "string" },
    "min-duration": { type: "string" },
    "on-fail": { type: "boolean" },
    title: { type: "string" },
  });

  const command = hasDash ? [...positionals, ...cmdFromDash] : positionals;
  if (command.length === 0) throw new CliArgError("Usage: devgate run [options] -- <command...>");

  const cfg = tryLoadConfig();
  return runWrappedCommand({
    command,
    confirm: Boolean(values.confirm),
    riskLevel: parseRisk(values.risk),
    timeoutSec: parsePositiveDuration(values.timeout, cfg?.defaults.approval_timeout_sec ?? 300),
    minDurationSec: parseNonNegativeDuration(values["min-duration"], cfg?.defaults.min_duration_sec ?? 0),
    onFail: Boolean(values["on-fail"]),
    logTailLines: cfg?.defaults.log_tail_lines ?? 25,
    ...(values.title !== undefined ? { title: values.title } : {}),
    ...(cfg ? { redactionConfig: cfg.redaction } : {}),
  });
}

async function handleNotify(args: string[]): Promise<number> {
  const { values, positionals } = parseFlagArgs(args, { title: { type: "string" }, level: { type: "string" } });
  const message = positionals.join(" ").trim();
  if (message.length === 0) throw new CliArgError("Usage: devgate notify <message> [options]");
  await sendCliNotify({ title: values.title ?? "CLI Notification", message, level: parseLevel(values.level), cwd: process.cwd() });
  return 0;
}

async function handleApprove(args: string[], color: boolean): Promise<number> {
  const { values, positionals } = parseFlagArgs(args, {
    detail: { type: "string" }, risk: { type: "string" }, timeout: { type: "string" }, json: { type: "boolean" },
  });
  const action = positionals.join(" ").trim();
  if (action.length === 0) throw new CliArgError("Usage: devgate approve <action> [options]");
  const cfg = tryLoadConfig();
  const timeoutSec = parsePositiveDuration(values.timeout, cfg?.defaults.approval_timeout_sec ?? 300);

  return withAbortableSignal(async (signal) => {
    const res = await sendCliApprove({
      action, detail: values.detail ?? action, riskLevel: parseRisk(values.risk), timeoutSec, cwd: process.cwd(), signal,
    });
    if (values.json) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    } else {
      const label = res.approved ? ansi.green(res.status, color) : ansi.red(res.status, color);
      process.stdout.write(`${label} (${res.id})${res.note ? `: ${res.note}` : ""}\n`);
    }
    return res.approved ? 0 : 1;
  });
}

async function handleAsk(args: string[]): Promise<number> {
  const { values, positionals } = parseFlagArgs(args, {
    options: { type: "string" }, timeout: { type: "string" }, json: { type: "boolean" },
  });
  const question = positionals.join(" ").trim();
  if (question.length === 0) throw new CliArgError("Usage: devgate ask <question> [options]");
  const cfg = tryLoadConfig();
  const timeoutSec = parsePositiveDuration(values.timeout, cfg?.defaults.ask_timeout_sec ?? 300);
  const opts = values.options?.split(",").map((s) => s.trim()).filter((s) => s.length > 0);

  return withAbortableSignal(async (signal) => {
    const res = await sendCliAsk({
      question, timeoutSec, cwd: process.cwd(), signal, ...(opts && opts.length > 0 ? { options: opts } : {}),
    });
    if (values.json) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    } else if (res.answered && res.answer !== null) {
      process.stdout.write(`${res.answer}\n`);
    } else {
      process.stderr.write(`ask ${res.status.toLowerCase()} (${res.id})\n`);
    }
    return res.answered ? 0 : 1;
  });
}

function handleHistory(args: string[], color: boolean): number {
  const { values } = parseFlagArgs(args, { limit: { type: "string" }, status: { type: "string" }, json: { type: "boolean" } });
  const limit = values.limit !== undefined ? Number(values.limit) : 20;
  if (!Number.isInteger(limit) || limit < 1) throw new CliArgError("--limit must be a positive integer");
  const entries = queryHistory(limit, parseStatusFilter(values.status));
  process.stdout.write(values.json ? `${JSON.stringify(entries)}\n` : formatHistoryText(entries, color));
  return 0;
}

function handleStats(args: string[], color: boolean): number {
  const { values } = parseFlagArgs(args, { json: { type: "boolean" } });
  const stats = queryStats();
  process.stdout.write(values.json ? `${JSON.stringify(stats)}\n` : formatStatsText(stats, color));
  return 0;
}

async function handleMcp(args: string[]): Promise<number> {
  parseFlagArgs(args, {});
  const cfg = tryLoadConfig();
  await runMcpServer({
    ...(cfg ? { approvalTimeoutSec: cfg.defaults.approval_timeout_sec, askTimeoutSec: cfg.defaults.ask_timeout_sec, redactionConfig: cfg.redaction } : {}),
  });
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`error: ${msg}\n`);
    const isArgErr = err instanceof CliArgError || err instanceof ConfigError || msg.startsWith("Invalid duration");
    process.exit(isArgErr ? 2 : 1);
  });
