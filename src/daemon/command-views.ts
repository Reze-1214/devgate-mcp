import type { InlineActionButton } from "../channels/adapter";
import { TELEGRAM_MAX_HTML_CHARS, escapeHtml, truncateEscapedText } from "../channels/format";
import type { AuditStore } from "../db/store";
import { redactText } from "../security/redactor";
import type { PresetCommandConfig, RedactionConfig } from "../types/config";

export interface BotMessageView {
  html: string;
  buttons?: InlineActionButton[][];
}

export function buildHelpView(): BotMessageView {
  return {
    html: [
      "<b>[DEVGATE]</b>",
      "<code>/status</code> - uptime, pending requests, stats",
      "<code>/list</code> - preset commands (with tap buttons)",
      "<code>/run &lt;name&gt;</code> - run a whitelisted preset",
      "<code>/history [n]</code> - recent audit events",
      "<code>/cancel &lt;ID&gt;</code> - cancel a pending request",
      "",
      "For prompts, tap inline buttons, swipe-reply, or send:",
      "<code>ok &lt;ID&gt; [note]</code> / <code>no &lt;ID&gt; [note]</code> / <code>ans &lt;ID&gt; &lt;text&gt;</code>",
    ].join("\n"),
    buttons: [
      [
        { text: "Status", callbackData: "cmd:status" },
        { text: "Presets", callbackData: "cmd:list" },
        { text: "History", callbackData: "cmd:history" },
      ],
    ],
  };
}

export function buildStatusView(params: {
  hostLabel: string;
  uptimeSec: number;
  pending: Array<{ id: string; kind: "approval" | "ask"; summary: string }>;
  store: AuditStore;
}): BotMessageView {
  const stats = params.store.getStats();
  const rate =
    stats.approvals.approvalRate === null ? "n/a" : `${Math.round(stats.approvals.approvalRate * 100)}%`;

  const lines = [
    `<b>[STATUS]</b> Host: <code>${escapeHtml(params.hostLabel)}</code>`,
    `Uptime: <code>${params.uptimeSec}s</code> | Pending: <code>${params.pending.length}</code>`,
    `Events: <code>${stats.totalEvents}</code> | Approvals: <code>${stats.approvals.approved}/${stats.approvals.denied}</code> (rate ${rate}) | Redacted: <code>${stats.totalSecretsRedacted}</code>`,
  ];

  const buttons: InlineActionButton[][] = [];
  if (params.pending.length > 0) {
    lines.push("", "<b>Pending:</b>");
    for (const item of params.pending.slice(0, 10)) {
      lines.push(`- <code>${escapeHtml(item.id)}</code> [${escapeHtml(item.kind)}] ${truncateEscapedText(item.summary, 120)}`);
      buttons.push([{ text: `Cancel ${item.id}`, callbackData: `cancel:${item.id}` }]);
    }
  } else {
    buttons.push([
      { text: "Presets", callbackData: "cmd:list" },
      { text: "History", callbackData: "cmd:history" },
    ]);
  }
  return { html: lines.join("\n"), buttons };
}

export function buildPresetListView(
  commands: Readonly<Record<string, PresetCommandConfig>>,
  redactionConfig?: Partial<RedactionConfig>,
): BotMessageView {
  const entries = Object.entries(commands);
  if (entries.length === 0) {
    return {
      html: "<b>[PRESETS]</b> No commands configured under <code>[commands]</code> in config.toml.",
    };
  }

  const lines = ["<b>[PRESETS]</b> Tap a button or send <code>/run &lt;name&gt;</code>:"];
  const buttons: InlineActionButton[][] = [];
  let row: InlineActionButton[] = [];
  let totalLen = lines[0]?.length ?? 0;

  for (const [name, cfg] of entries) {
    const safeCmd = redactText(cfg.cmd, {
      ...(cfg.cwd !== undefined ? { cwd: cfg.cwd } : {}),
      ...(redactionConfig !== undefined ? { config: redactionConfig } : {}),
    }).sanitized;
    const line = `- <code>${escapeHtml(name)}</code>: <code>${truncateEscapedText(safeCmd, 120)}</code>`;
    if (totalLen + line.length + 25 > TELEGRAM_MAX_HTML_CHARS) {
      lines.push("... (truncated)");
      break;
    }
    lines.push(line);
    totalLen += line.length + 1;

    row.push({ text: `Run ${name}`, callbackData: `run:${name}` });
    if (row.length === 2) {
      buttons.push(row);
      row = [];
    }
  }
  if (row.length > 0) buttons.push(row);

  return { html: lines.join("\n"), buttons };
}

export function buildHistoryView(store: AuditStore, limit: number): BotMessageView {
  const entries = store.listHistory({ limit });
  if (entries.length === 0) {
    return { html: "<b>[HISTORY]</b> No audit events recorded yet." };
  }
  const lines = [`<b>[HISTORY]</b> Last ${entries.length}`];
  for (const row of entries) {
    const badge = row.approvalStatus ?? (row.exitCode !== null ? `exit=${row.exitCode}` : row.kind);
    const idTag = row.approvalId ? ` ${escapeHtml(row.approvalId)}` : "";
    lines.push(`- [${escapeHtml(row.source)}/${escapeHtml(badge)}${idTag}] ${truncateEscapedText(row.title, 100)}`);
  }
  const joined = lines.join("\n");
  return {
    html: joined.length <= TELEGRAM_MAX_HTML_CHARS ? joined : `${lines.slice(0, 15).join("\n")}\n... (truncated)`,
  };
}
