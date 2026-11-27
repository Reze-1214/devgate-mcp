import type { ApprovalStatus, NotifyLevel, RedactionHit, RiskLevel } from "../types/domain";

export const TELEGRAM_MAX_HTML_CHARS = 3900;
const TRUNCATION_MARKER = "\n... (truncated)";

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Truncates plain text *after* HTML escaping so the final HTML payload stays
 * within maxLen without splitting tags or &amp;/&lt;/&gt; entities.
 */
export function truncateEscapedText(rawText: string, maxEscapedLen: number): string {
  const escaped = escapeHtml(rawText);
  if (escaped.length <= maxEscapedLen) {
    return escaped;
  }
  if (maxEscapedLen <= TRUNCATION_MARKER.length) {
    return TRUNCATION_MARKER.trimStart().slice(0, Math.max(0, maxEscapedLen));
  }

  let cut = maxEscapedLen - TRUNCATION_MARKER.length;
  // Back up before '&' if slicing landed inside an HTML entity like &amp;.
  const ampIdx = escaped.lastIndexOf("&", cut - 1);
  if (ampIdx !== -1 && cut - ampIdx <= 4) {
    const semiIdx = escaped.indexOf(";", ampIdx);
    if (semiIdx === -1 || semiIdx >= cut) {
      cut = ampIdx;
    }
  }

  return `${escaped.slice(0, cut)}${TRUNCATION_MARKER}`;
}

export function formatRedactionSummary(hits: readonly RedactionHit[]): string | null {
  if (hits.length === 0) return null;
  let total = 0;
  const rules: string[] = [];
  for (const hit of hits) {
    if (hit.count > 0) {
      total += hit.count;
      rules.push(hit.ruleType);
    }
  }
  if (total === 0) return null;
  return `Redacted: ${total} (${rules.join(", ")})`;
}

export function formatApprovalPromptHtml(params: {
  id: string;
  riskLevel: RiskLevel;
  hostLabel: string;
  cwd: string;
  source: string;
  action: string;
  detail: string;
  timeoutSec: number;
  redactions?: readonly RedactionHit[];
}): string {
  const header = [
    `<b>[APPROVAL · ${escapeHtml(params.riskLevel.toUpperCase())}]</b>  ID: <code>${escapeHtml(params.id)}</code>`,
    `Host: <code>${escapeHtml(params.hostLabel)}</code> | Dir: <code>${escapeHtml(params.cwd)}</code>`,
    `Source: <code>${escapeHtml(params.source)}</code>`,
    "",
    `<b>Action:</b> ${truncateEscapedText(params.action, 600)}`,
  ].join("\n");

  const footerLines: string[] = [];
  const redactionLine = formatRedactionSummary(params.redactions ?? []);
  if (redactionLine) {
    footerLines.push(escapeHtml(redactionLine));
  }
  footerLines.push(`Timeout: ${params.timeoutSec}s (auto-deny)`);
  footerLines.push(
    `Reply this message or send: <code>ok ${escapeHtml(params.id)} [note]</code> / <code>no ${escapeHtml(params.id)} [note]</code>`,
  );
  const footer = footerLines.join("\n");

  return assembleWithPreBlock(header, params.detail, footer);
}

export function formatAskPromptHtml(params: {
  id: string;
  hostLabel: string;
  cwd: string;
  source: string;
  question: string;
  options?: readonly string[];
  timeoutSec: number;
  redactions?: readonly RedactionHit[];
}): string {
  const lines = [
    `<b>[QUESTION]</b>  ID: <code>${escapeHtml(params.id)}</code>`,
    `Host: <code>${escapeHtml(params.hostLabel)}</code> | Dir: <code>${escapeHtml(params.cwd)}</code>`,
    `Source: <code>${escapeHtml(params.source)}</code>`,
    "",
  ];

  const redactionLine = formatRedactionSummary(params.redactions ?? []);
  const footerLines: string[] = [];
  if (params.options && params.options.length > 0) {
    footerLines.push("<b>Options:</b>");
    params.options.forEach((opt, idx) => {
      footerLines.push(`${idx + 1}. ${truncateEscapedText(opt, 200)}`);
    });
  }
  if (redactionLine) {
    footerLines.push(escapeHtml(redactionLine));
  }
  footerLines.push(`Timeout: ${params.timeoutSec}s`);
  footerLines.push(
    `Reply this message or send: <code>ans ${escapeHtml(params.id)} &lt;answer&gt;</code>`,
  );

  const header = lines.join("\n");
  const footer = footerLines.join("\n");
  const available = Math.max(
    64,
    TELEGRAM_MAX_HTML_CHARS - header.length - footer.length - 4,
  );
  const safeQuestion = truncateEscapedText(params.question, available);
  return `${header}${safeQuestion}\n\n${footer}`;
}

export function formatNotificationHtml(params: {
  level: NotifyLevel;
  hostLabel: string;
  cwd: string;
  source: string;
  title: string;
  message: string;
  command?: string;
  exitCode?: number;
  durationMs?: number;
  redactions?: readonly RedactionHit[];
}): string {
  const headerLines = [
    `<b>[${escapeHtml(params.level.toUpperCase())}]</b> ${truncateEscapedText(params.title, 400)}`,
    `Host: <code>${escapeHtml(params.hostLabel)}</code> | Dir: <code>${escapeHtml(params.cwd)}</code>`,
    `Source: <code>${escapeHtml(params.source)}</code>`,
  ];
  if (params.command !== undefined) {
    headerLines.push(`Command: <code>${truncateEscapedText(params.command, 300)}</code>`);
  }
  if (params.exitCode !== undefined || params.durationMs !== undefined) {
    const meta: string[] = [];
    if (params.exitCode !== undefined) meta.push(`Exit: <code>${params.exitCode}</code>`);
    if (params.durationMs !== undefined) {
      meta.push(`Duration: <code>${(params.durationMs / 1000).toFixed(1)}s</code>`);
    }
    headerLines.push(meta.join(" | "));
  }

  const redactionLine = formatRedactionSummary(params.redactions ?? []);
  const footer = redactionLine ? escapeHtml(redactionLine) : "";
  return assembleWithPreBlock(headerLines.join("\n"), params.message, footer);
}

export function formatResolvedApprovalHtml(params: {
  id: string;
  status: Exclude<ApprovalStatus, "PENDING">;
  action: string;
  note: string | null;
  elapsedSec: number;
}): string {
  const lines = [
    `<b>[${escapeHtml(params.status)}]</b>  ID: <code>${escapeHtml(params.id)}</code>`,
    `Action: ${truncateEscapedText(params.action, 400)}`,
  ];
  if (params.note !== null && params.note.length > 0) {
    lines.push(`Note: ${truncateEscapedText(params.note, 500)}`);
  }
  lines.push(`Resolved in ${Math.max(0, Math.round(params.elapsedSec))}s`);
  return lines.join("\n");
}

export function formatResolvedAskHtml(params: {
  id: string;
  status: "ANSWERED" | "TIMED_OUT" | "CANCELLED";
  question: string;
  answer: string | null;
  elapsedSec: number;
}): string {
  const lines = [
    `<b>[${escapeHtml(params.status)}]</b>  ID: <code>${escapeHtml(params.id)}</code>`,
    `Question: ${truncateEscapedText(params.question, 400)}`,
  ];
  if (params.answer !== null && params.answer.length > 0) {
    lines.push(`Answer: ${truncateEscapedText(params.answer, 1000)}`);
  }
  lines.push(`Resolved in ${Math.max(0, Math.round(params.elapsedSec))}s`);
  return lines.join("\n");
}

function assembleWithPreBlock(header: string, body: string, footer: string): string {
  const trimmedBody = body.trim();
  if (trimmedBody.length === 0) {
    return footer.length > 0 ? `${header}\n\n${footer}` : header;
  }

  const preTagOverhead = "<pre></pre>".length;
  const separatorOverhead = 2 + (footer.length > 0 ? 2 + footer.length : 0);
  const availableForBody = Math.max(
    40,
    TELEGRAM_MAX_HTML_CHARS - header.length - preTagOverhead - separatorOverhead,
  );
  const safeBody = truncateEscapedText(trimmedBody, availableForBody);
  const parts = [header, `<pre>${safeBody}</pre>`];
  if (footer.length > 0) {
    parts.push(footer);
  }
  return parts.join("\n\n");
}
