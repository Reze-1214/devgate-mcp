import type { BotCommand, ChannelAdapter } from "../channels/adapter";
import { escapeHtml, formatNotificationHtml } from "../channels/format";
import type { AuditStore } from "../db/store";
import { mergeRedactionHits, redactText } from "../security/redactor";
import type { PresetCommandConfig, RedactionConfig } from "../types/config";
import { generateEventId } from "../utils/id";
import type { WritableLog } from "../utils/paths";
import { RingBuffer } from "../utils/ring-buffer";
import { pumpStreamToRingBuffer } from "../utils/stream";
import {
  buildHelpView,
  buildHistoryView,
  buildPresetListView,
  buildStatusView,
} from "./command-views";

export interface CommandHandlerDeps {
  store: AuditStore;
  channel: ChannelAdapter;
  hostLabel: string;
  commands: Readonly<Record<string, PresetCommandConfig>>;
  redactionConfig?: Partial<RedactionConfig>;
  logTailLines: number;
  startedAtMs: number;
  now: () => number;
  getPendingItems: () => Array<{ id: string; kind: "approval" | "ask"; summary: string }>;
  cancelRequest: (id: string, reason: string) => Promise<boolean>;
  stderr: WritableLog;
}

export async function handleBotCommand(
  deps: CommandHandlerDeps,
  action: BotCommand,
): Promise<void> {
  switch (action.command) {
    case "help": {
      const view = buildHelpView();
      await deps.channel.sendNotification(view.html, view.buttons);
      return;
    }
    case "status": {
      const uptimeSec = Math.max(0, Math.floor((deps.now() - deps.startedAtMs) / 1000));
      const view = buildStatusView({
        hostLabel: deps.hostLabel,
        uptimeSec,
        pending: deps.getPendingItems(),
        store: deps.store,
      });
      await deps.channel.sendNotification(view.html, view.buttons);
      return;
    }
    case "list": {
      const view = buildPresetListView(deps.commands, deps.redactionConfig);
      await deps.channel.sendNotification(view.html, view.buttons);
      return;
    }
    case "history": {
      const view = buildHistoryView(deps.store, action.limit);
      await deps.channel.sendNotification(view.html, view.buttons);
      return;
    }
    case "cancel":
      await handleCancelCommand(deps, action.id);
      return;
    case "run":
      void handleRunPreset(deps, action.preset).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        deps.stderr.write(`telegram /run error: ${msg}\n`);
      });
      return;
  }
}

async function handleCancelCommand(deps: CommandHandlerDeps, id: string): Promise<void> {
  if (!/^[A-Z0-9]{4}$/.test(id)) {
    await deps.channel.sendNotification(
      "<b>[ERROR]</b> Usage: <code>/cancel &lt;4-char-ID&gt;</code>",
    );
    return;
  }
  const cancelled = await deps.cancelRequest(id, "cancelled_from_telegram");
  const text = cancelled
    ? `<b>[CANCELLED]</b> Request <code>${escapeHtml(id)}</code> cancelled.`
    : `<b>[INFO]</b> No active pending request <code>${escapeHtml(id)}</code>.`;
  await deps.channel.sendNotification(text);
}

async function handleRunPreset(deps: CommandHandlerDeps, presetName: string): Promise<void> {
  if (presetName.length === 0) {
    const view = buildPresetListView(deps.commands, deps.redactionConfig);
    await deps.channel.sendNotification(view.html, view.buttons);
    return;
  }
  if (!Object.hasOwn(deps.commands, presetName)) {
    const view = buildPresetListView(deps.commands, deps.redactionConfig);
    await deps.channel.sendNotification(
      `<b>[ERROR]</b> Unknown preset <code>${escapeHtml(presetName)}</code>.\n\n${view.html}`,
      view.buttons,
    );
    return;
  }

  const preset = deps.commands[presetName];
  if (!preset) return;
  const cwd = preset.cwd ?? process.cwd();
  const redactOpts = {
    cwd,
    ...(deps.redactionConfig !== undefined ? { config: deps.redactionConfig } : {}),
  };

  const ringBuffer = new RingBuffer(deps.logTailLines);
  const startedAt = deps.now();
  let timedOut = false;

  const proc = Bun.spawn(["sh", "-c", preset.cmd], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    detached: true,
  });

  const timer = setTimeout(() => {
    timedOut = true;
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Child already exited.
      }
    }
  }, preset.timeout_sec * 1000);

  let exitCode: number;
  try {
    const [code] = await Promise.all([
      proc.exited,
      pumpStreamToRingBuffer(proc.stdout, ringBuffer),
      pumpStreamToRingBuffer(proc.stderr, ringBuffer),
    ]);
    exitCode = code;
  } finally {
    clearTimeout(timer);
  }

  const durationMs = Math.max(0, deps.now() - startedAt);
  const cmdRedacted = redactText(preset.cmd, redactOpts);
  const rawOutput = ringBuffer.toArray().join("\n");
  const outRedacted = redactText(
    timedOut ? `${rawOutput}\n[timed out after ${preset.timeout_sec}s]`.trim() : rawOutput,
    redactOpts,
  );
  const mergedHits = mergeRedactionHits(cmdRedacted.hits, outRedacted.hits);

  deps.store.recordEvent(
    {
      id: generateEventId(),
      source: "telegram",
      kind: "run",
      title: `Preset: ${presetName}`,
      command: cmdRedacted.sanitized,
      cwd,
      exitCode,
      durationMs,
      createdAt: deps.now(),
    },
    mergedHits,
  );

  const html = formatNotificationHtml({
    level: !timedOut && exitCode === 0 ? "success" : "error",
    hostLabel: deps.hostLabel,
    cwd,
    source: "telegram",
    title: timedOut ? `Preset timed out: ${presetName}` : `Preset: ${presetName}`,
    message: outRedacted.sanitized.length > 0 ? outRedacted.sanitized : "(no output)",
    command: cmdRedacted.sanitized,
    exitCode,
    durationMs,
    ...(mergedHits.length > 0 ? { redactions: mergedHits } : {}),
  });
  await deps.channel.sendNotification(html);
}
