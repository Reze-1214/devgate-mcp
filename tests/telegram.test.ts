import { describe, expect, test } from "bun:test";
import type { IncomingAction } from "../src/channels/adapter";
import {
  TELEGRAM_MAX_HTML_CHARS,
  escapeHtml,
  formatApprovalPromptHtml,
  formatAskPromptHtml,
  truncateEscapedText,
} from "../src/channels/format";
import { TelegramAdapter, type TelegramUpdate } from "../src/channels/telegram";

const BASE_CONFIG = {
  bot_token: "123456789:TEST_TOKEN_VALUE_1234567890123456789",
  allowed_chat_id: "987654321",
  poll_timeout_sec: 1,
};

describe("Telegram HTML formatting & truncation", () => {
  test("escapeHtml escapes &, <, and > without breaking outer tags", () => {
    const escaped = escapeHtml('echo "a & b" < input.txt > out.txt');
    expect(escaped).toBe('echo "a &amp; b" &lt; input.txt &gt; out.txt');

    const prompt = formatApprovalPromptHtml({
      id: "K7M2",
      riskLevel: "high",
      hostLabel: "devbox",
      cwd: "/tmp/<proj>&1",
      source: "cli",
      action: "Run <script> & deploy",
      detail: "cat < a.txt | grep 'x & y' > b.txt",
      timeoutSec: 300,
    });
    expect(prompt).toContain("<b>[APPROVAL · HIGH]</b>");
    expect(prompt).toContain("<pre>cat &lt; a.txt | grep 'x &amp; y' &gt; b.txt</pre>");
    expect(prompt).toContain("Run &lt;script&gt; &amp; deploy");
  });

  test("truncates long payloads safely within 3900 chars with closed <pre> tags and intact entities", () => {
    const noisyDetail = "<&>".repeat(3000);
    const html = formatApprovalPromptHtml({
      id: "K7M2",
      riskLevel: "medium",
      hostLabel: "host",
      cwd: "/app",
      source: "mcp",
      action: "Inspect output",
      detail: noisyDetail,
      timeoutSec: 120,
    });

    expect(html.length).toBeLessThanOrEqual(TELEGRAM_MAX_HTML_CHARS);
    expect(html).toContain("<pre>");
    expect(html).toContain("</pre>");
    expect(html).toContain("... (truncated)</pre>");

    // Direct entity-boundary check: cutting mid-&amp; must back up cleanly before '&'.
    const sliced = truncateEscapedText("a&b&c&d", 18);
    expect(sliced).not.toMatch(/&(?:a|am|amp|l|lt|g|gt)?\n\.\.\. \(truncated\)$/);
  });
});

describe("TelegramAdapter callbacks, allowlist, parsing, and polling", () => {
  test("enforces strict allowed_chat_id allowlist on messages and callback queries", async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const adapter = new TelegramAdapter({
      config: BASE_CONFIG,
      fetchFn: async (url, init) => {
        const method = String(url).split("/").pop() ?? "";
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        calls.push({ method, body });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
      },
    });

    const received: IncomingAction[] = [];
    await adapter.processUpdate(
      {
        update_id: 1,
        message: { message_id: 10, chat: { id: 111111111 }, text: "ok K7M2" },
      },
      async (a) => {
        received.push(a);
      },
    );
    await adapter.processUpdate(
      {
        update_id: 2,
        callback_query: {
          id: "cb-unauth",
          data: "approve:K7M2",
          message: { message_id: 11, chat: { id: 222222222 } },
        },
      },
      async (a) => {
        received.push(a);
      },
    );

    expect(received).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("keeps all callback_data payloads <= 64 bytes even for very long ask options", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const adapter = new TelegramAdapter({
      config: BASE_CONFIG,
      fetchFn: async (_url, init) => {
        capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true, result: { message_id: 55 } }));
      },
    });

    const longOptions = [
      "Option A: ".padEnd(140, "x"),
      "Option B: ".padEnd(140, "y"),
    ];
    const askHtml = formatAskPromptHtml({
      id: "K7M2",
      hostLabel: "host",
      cwd: "/app",
      source: "mcp",
      question: "Pick one",
      options: longOptions,
      timeoutSec: 60,
    });
    await adapter.sendAskPrompt("K7M2", askHtml, longOptions);
    await adapter.sendApprovalPrompt("K7M2", "Approve?");

    for (const body of capturedBodies) {
      const markup = body.reply_markup as { inline_keyboard: Array<Array<{ callback_data: string }>> };
      for (const row of markup.inline_keyboard) {
        for (const btn of row) {
          expect(Buffer.byteLength(btn.callback_data, "utf8")).toBeLessThanOrEqual(64);
        }
      }
    }

    // Verify opt:K7M2:1 maps back to full original option text
    const actions: IncomingAction[] = [];
    await adapter.processUpdate(
      {
        update_id: 3,
        callback_query: {
          id: "cb-1",
          data: "opt:K7M2:1",
          message: { message_id: 55, chat: { id: 987654321 } },
        },
      },
      async (a) => {
        actions.push(a);
      },
    );
    expect(actions).toEqual([{ kind: "answer", id: "K7M2", answer: longOptions[1] ?? "" }]);
  });

  test("parses text commands, callback queries, and native replies", async () => {
    const answeredCallbacks: string[] = [];
    const adapter = new TelegramAdapter({
      config: BASE_CONFIG,
      fetchFn: async (url, init) => {
        const method = String(url).split("/").pop() ?? "";
        if (method === "answerCallbackQuery") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { callback_query_id: string };
          answeredCallbacks.push(body.callback_query_id);
        }
        return new Response(JSON.stringify({ ok: true, result: true }));
      },
    });

    const actions: IncomingAction[] = [];
    const onAction = async (a: IncomingAction) => {
      actions.push(a);
    };

    const updates: TelegramUpdate[] = [
      { update_id: 10, message: { message_id: 1, chat: { id: 987654321 }, text: "ok K7M2" } },
      {
        update_id: 11,
        message: { message_id: 2, chat: { id: 987654321 }, text: "no K7M2 jangan dulu" },
      },
      {
        update_id: 12,
        message: { message_id: 3, chat: { id: 987654321 }, text: "reply K7M2 pakai sqlite" },
      },
      {
        update_id: 13,
        callback_query: {
          id: "cb-app",
          data: "approve:P9Q4",
          message: { message_id: 77, chat: { id: 987654321 } },
        },
      },
      {
        update_id: 14,
        message: {
          message_id: 4,
          chat: { id: 987654321 },
          text: "pakai postgres saja",
          reply_to_message: { message_id: 88 },
        },
      },
    ];

    for (const u of updates) {
      await adapter.processUpdate(u, onAction);
    }

    expect(answeredCallbacks).toEqual(["cb-app"]);
    expect(actions).toEqual([
      { kind: "approval", id: "K7M2", approved: true, note: null },
      { kind: "approval", id: "K7M2", approved: false, note: "jangan dulu" },
      { kind: "answer", id: "K7M2", answer: "pakai sqlite" },
      { kind: "approval", id: "P9Q4", approved: true, note: null },
      { kind: "reply", replyToMessageId: "88", text: "pakai postgres saja" },
    ]);
  });

  test("persists update offset and backs off on transient poll errors", async () => {
    const savedOffsets: number[] = [];
    const backoffs: number[] = [];
    let pollCount = 0;

    let adapter: TelegramAdapter;
    adapter = new TelegramAdapter({
      config: BASE_CONFIG,
      initialOffset: 50,
      onOffsetUpdate: (next) => savedOffsets.push(next),
      stderr: { write: () => {} },
      sleepFn: async (ms) => {
        backoffs.push(ms);
      },
      fetchFn: async () => {
        pollCount += 1;
        if (pollCount === 1) {
          throw new Error("network down");
        }
        if (pollCount === 2) {
          return new Response(
            JSON.stringify({
              ok: true,
              result: [
                {
                  update_id: 50,
                  message: { message_id: 9, chat: { id: 987654321 }, text: "ok ABCD" },
                },
              ],
            }),
          );
        }
        adapter.stopListening();
        return new Response(JSON.stringify({ ok: true, result: [] }));
      },
    });

    const actions: IncomingAction[] = [];
    adapter.startListening(async (a) => {
      actions.push(a);
    });

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && actions.length === 0) {
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(backoffs).toEqual([1000]);
    expect(savedOffsets).toEqual([51]);
    expect(actions).toEqual([{ kind: "approval", id: "ABCD", approved: true, note: null }]);
  });

  test("parses Telegram slash commands without hijacking plain free-text words", async () => {
    const adapter = new TelegramAdapter({ config: BASE_CONFIG });
    const actions: IncomingAction[] = [];
    const onAction = async (a: IncomingAction) => {
      actions.push(a);
    };

    const inputs = [
      "/help",
      "/status@my_bot",
      "/list",
      "/history 5",
      "/run tests",
      "/cancel k7m2",
      "status",
    ];

    let updateId = 200;
    for (const text of inputs) {
      await adapter.processUpdate(
        { update_id: updateId++, message: { message_id: updateId, chat: { id: 987654321 }, text } },
        onAction,
      );
    }

    expect(actions).toEqual([
      { kind: "command", command: "help" },
      { kind: "command", command: "status" },
      { kind: "command", command: "list" },
      { kind: "command", command: "history", limit: 5 },
      { kind: "command", command: "run", preset: "tests" },
      { kind: "command", command: "cancel", id: "K7M2" },
      { kind: "free_text", text: "status" },
    ]);
  });

  test("handles inline command buttons and syncBotCommands (setMyCommands)", async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const adapter = new TelegramAdapter({
      config: BASE_CONFIG,
      fetchFn: async (url, init) => {
        const method = String(url).split("/").pop() ?? "";
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        calls.push({ method, body });
        return new Response(JSON.stringify({ ok: true, result: true }));
      },
    });

    await adapter.syncBotCommands();
    await adapter.sendNotification("<b>Menu</b>", [
      [
        { text: "Status", callbackData: "cmd:status" },
        { text: "Run disk", callbackData: "run:disk" },
      ],
    ]);

    expect(calls[0]?.method).toBe("setMyCommands");
    expect(Array.isArray(calls[0]?.body.commands)).toBe(true);
    expect(calls[1]?.method).toBe("sendMessage");

    const actions: IncomingAction[] = [];
    await adapter.processUpdate(
      {
        update_id: 300,
        callback_query: {
          id: "cb-run",
          data: "run:disk",
          message: { message_id: 1, chat: { id: 987654321 } },
        },
      },
      async (a) => {
        actions.push(a);
      },
    );
    await adapter.processUpdate(
      {
        update_id: 301,
        callback_query: {
          id: "cb-cancel",
          data: "cancel:K7M2",
          message: { message_id: 2, chat: { id: 987654321 } },
        },
      },
      async (a) => {
        actions.push(a);
      },
    );
    await adapter.processUpdate(
      {
        update_id: 302,
        callback_query: {
          id: "cb-status",
          data: "cmd:status",
          message: { message_id: 3, chat: { id: 987654321 } },
        },
      },
      async (a) => {
        actions.push(a);
      },
    );

    expect(actions).toEqual([
      { kind: "command", command: "run", preset: "disk" },
      { kind: "command", command: "cancel", id: "K7M2" },
      { kind: "command", command: "status" },
    ]);
  });
});
