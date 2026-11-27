import type { TelegramConfig } from "../types/config";
import type { WritableLog } from "../utils/paths";
import type { ChannelAdapter, IncomingAction, InlineActionButton } from "./adapter";
import {
  TELEGRAM_BOT_COMMANDS,
  callTelegramApi,
  defaultSleep,
  extractMessageId,
  type FetchLike,
} from "./telegram-http";
import {
  isTelegramUpdate,
  parseTelegramCallbackData,
  parseTelegramTextCommand,
  type TelegramUpdate,
} from "./telegram-parser";

export { parseTelegramTextCommand, type TelegramUpdate } from "./telegram-parser";

interface InlineButton {
  text: string;
  callback_data: string;
}

export interface TelegramAdapterOptions {
  config: TelegramConfig;
  fetchFn?: FetchLike;
  initialOffset?: number;
  onOffsetUpdate?: (offset: number) => void;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  stderr?: WritableLog;
  apiBaseUrl?: string;
}

export class TelegramAdapter implements ChannelAdapter {
  readonly name = "telegram";
  private readonly fetchFn: FetchLike;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly stderr: WritableLog;
  private readonly apiBaseUrl: string;
  private readonly onOffsetUpdate: ((offset: number) => void) | undefined;

  private offset: number;
  private stopController: AbortController | null = null;
  private readonly askOptionsById = new Map<string, readonly string[]>();
  private readonly messageIdToAskId = new Map<string, string>();

  constructor(private readonly options: TelegramAdapterOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.stderr = options.stderr ?? process.stderr;
    this.apiBaseUrl = options.apiBaseUrl ?? "https://api.telegram.org";
    this.offset = options.initialOffset ?? 0;
    this.onOffsetUpdate = options.onOffsetUpdate;
  }

  async sendNotification(htmlText: string, buttons?: InlineActionButton[][]): Promise<void> {
    const payload: Record<string, unknown> = {
      chat_id: this.options.config.allowed_chat_id,
      text: htmlText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    };
    if (buttons && buttons.length > 0) {
      payload.reply_markup = {
        inline_keyboard: buttons.map((row) =>
          row.map((btn) => ({ text: btn.text, callback_data: btn.callbackData })),
        ),
      };
    }
    await this.api("sendMessage", payload);
  }

  async syncBotCommands(): Promise<void> {
    await this.api("setMyCommands", { commands: TELEGRAM_BOT_COMMANDS });
  }

  async sendApprovalPrompt(id: string, htmlText: string): Promise<{ messageId: string }> {
    const keyboard: InlineButton[][] = [
      [
        { text: "Approve", callback_data: `approve:${id}` },
        { text: "Deny", callback_data: `deny:${id}` },
      ],
    ];
    const result = await this.api("sendMessage", {
      chat_id: this.options.config.allowed_chat_id,
      text: htmlText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: keyboard },
    });
    return { messageId: extractMessageId(result) };
  }

  async sendAskPrompt(
    id: string,
    htmlText: string,
    options?: string[],
  ): Promise<{ messageId: string }> {
    const keyboard: InlineButton[][] = [];
    if (options && options.length > 0) {
      this.askOptionsById.set(id, options);
      options.forEach((opt, idx) => {
        const label = opt.length > 48 ? `${opt.slice(0, 45)}...` : opt;
        keyboard.push([{ text: label, callback_data: `opt:${id}:${idx}` }]);
      });
    }

    const payload: Record<string, unknown> = {
      chat_id: this.options.config.allowed_chat_id,
      text: htmlText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    };
    if (keyboard.length > 0) {
      payload.reply_markup = { inline_keyboard: keyboard };
    }

    const result = await this.api("sendMessage", payload);
    const messageId = extractMessageId(result);
    if (options && options.length > 0) {
      this.messageIdToAskId.set(messageId, id);
    }
    return { messageId };
  }

  async updatePromptResolved(messageId: string, resolvedHtmlText: string): Promise<void> {
    const askId = this.messageIdToAskId.get(messageId);
    if (askId !== undefined) {
      this.messageIdToAskId.delete(messageId);
      this.askOptionsById.delete(askId);
    }

    await this.api("editMessageText", {
      chat_id: this.options.config.allowed_chat_id,
      message_id: Number(messageId),
      text: resolvedHtmlText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [] },
    });
  }

  startListening(onAction: (action: IncomingAction) => Promise<void>): void {
    if (this.stopController !== null) return;
    const controller = new AbortController();
    this.stopController = controller;
    void this.pollLoop(controller.signal, onAction);
  }

  stopListening(): void {
    if (this.stopController !== null) {
      this.stopController.abort();
      this.stopController = null;
    }
  }

  async processUpdate(
    update: TelegramUpdate,
    onAction: (action: IncomingAction) => Promise<void>,
  ): Promise<void> {
    const allowedChatId = this.options.config.allowed_chat_id;

    if (update.callback_query) {
      const cb = update.callback_query;
      if (String(cb.message?.chat.id ?? "") !== allowedChatId) return;
      await this.answerCallbackQuery(cb.id);
      const action = parseTelegramCallbackData(cb.data ?? "", this.askOptionsById);
      if (action) await onAction(action);
      return;
    }

    const msg = update.message;
    if (!msg || String(msg.chat.id) !== allowedChatId || !msg.text) return;

    const trimmed = msg.text.trim();
    if (trimmed.length === 0) return;

    if (msg.reply_to_message?.message_id !== undefined) {
      await onAction({
        kind: "reply",
        replyToMessageId: String(msg.reply_to_message.message_id),
        text: trimmed,
      });
      return;
    }

    const action = parseTelegramTextCommand(trimmed);
    if (action) await onAction(action);
  }

  private async pollLoop(
    stopSignal: AbortSignal,
    onAction: (action: IncomingAction) => Promise<void>,
  ): Promise<void> {
    let backoffMs = 0;

    while (!stopSignal.aborted) {
      try {
        const timeoutSec = this.options.config.poll_timeout_sec;
        const signal = AbortSignal.any([stopSignal, AbortSignal.timeout((timeoutSec + 10) * 1000)]);
        const raw = await this.api(
          "getUpdates",
          { offset: this.offset, timeout: timeoutSec, allowed_updates: ["message", "callback_query"] },
          signal,
        );

        backoffMs = 0;
        if (!Array.isArray(raw)) continue;

        for (const item of raw) {
          if (!isTelegramUpdate(item)) continue;
          if (item.update_id >= this.offset) {
            this.offset = item.update_id + 1;
            this.onOffsetUpdate?.(this.offset);
          }
          await this.processUpdate(item, onAction);
        }
      } catch (err) {
        if (stopSignal.aborted) break;
        backoffMs = backoffMs === 0 ? 1000 : Math.min(backoffMs * 2, 30_000);
        this.stderr.write(`telegram poll error: ${err instanceof Error ? err.message : String(err)}; retrying in ${backoffMs}ms\n`);
        try {
          await this.sleepFn(backoffMs, stopSignal);
        } catch {
          break;
        }
      }
    }
  }

  private async answerCallbackQuery(callbackQueryId: string): Promise<void> {
    try {
      await this.api("answerCallbackQuery", { callback_query_id: callbackQueryId });
    } catch (err) {
      this.stderr.write(`telegram answerCallbackQuery failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  private api(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return callTelegramApi(this.fetchFn, this.apiBaseUrl, this.options.config.bot_token, method, body, signal);
  }
}
