import * as os from "node:os";
import { createInterface } from "node:readline/promises";
import { callTelegramApi, isRecord, type FetchLike } from "../channels/telegram-http";
import { parseAndValidateConfig } from "../utils/config";
import { getXdgPaths, writeFileRestricted, type WritableLog } from "../utils/paths";

export interface InitOptions {
  configPath?: string;
  fetchFn?: FetchLike;
  promptFn?: (question: string) => Promise<string>;
  stderr?: WritableLog;
  apiBaseUrl?: string;
}

export interface InitResult {
  configPath: string;
  botUsername: string;
  hostLabel: string;
  allowedChatId: string;
}

export async function runInit(options: InitOptions = {}): Promise<InitResult> {
  const configPath = options.configPath ?? getXdgPaths().configPath;
  const fetchFn = options.fetchFn ?? fetch;
  const apiBaseUrl = options.apiBaseUrl ?? "https://api.telegram.org";
  const stderr = options.stderr ?? process.stderr;

  const rl = options.promptFn
    ? null
    : createInterface({ input: process.stdin, output: process.stderr });

  const ask = async (label: string): Promise<string> => {
    if (options.promptFn) return (await options.promptFn(label)).trim();
    if (!rl) throw new Error("Readline unavailable");
    return (await rl.question(label)).trim();
  };

  try {
    const botToken = await ask("Telegram bot token: ");
    if (botToken.length === 0) {
      throw new Error("bot_token cannot be empty");
    }

    const me = await callTelegramApi(fetchFn, apiBaseUrl, botToken, "getMe", {});
    const botUsername =
      isRecord(me) && typeof me.username === "string" ? `@${me.username}` : "telegram-bot";
    stderr.write(`verified bot: ${botUsername}\n`);

    const allowedChatId = await ask("Allowed Telegram chat ID: ");
    if (!/^-?\d+$/.test(allowedChatId)) {
      throw new Error("allowed_chat_id must be a numeric string");
    }

    const defaultHost = os.hostname();
    const hostInput = await ask(`Host label [${defaultHost}]: `);
    const hostLabel = hostInput.length > 0 ? hostInput : defaultHost;

    const toml = buildConfigToml(hostLabel, botToken, allowedChatId);
    parseAndValidateConfig(toml);

    await callTelegramApi(fetchFn, apiBaseUrl, botToken, "sendMessage", {
      chat_id: allowedChatId,
      text: `<b>[devgate]</b> Connected from <code>${escapeSimple(hostLabel)}</code>`,
      parse_mode: "HTML",
    });

    writeFileRestricted(configPath, toml, 0o600);
    return { configPath, botUsername, hostLabel, allowedChatId };
  } finally {
    rl?.close();
  }
}

export function buildConfigToml(hostLabel: string, botToken: string, allowedChatId: string): string {
  return [
    `host_label = ${JSON.stringify(hostLabel)}`,
    `channel = "telegram"`,
    ``,
    `[telegram]`,
    `bot_token = ${JSON.stringify(botToken)}`,
    `allowed_chat_id = ${JSON.stringify(allowedChatId)}`,
    `poll_timeout_sec = 30`,
    ``,
    `[defaults]`,
    `approval_timeout_sec = 300`,
    `ask_timeout_sec = 300`,
    `log_tail_lines = 25`,
    `min_duration_sec = 0`,
    ``,
    `[redaction]`,
    `enabled = true`,
    `harvest_dotenv = true`,
    `min_env_secret_length = 8`,
    `entropy_threshold = 3.8`,
    `custom_patterns = []`,
    ``,
    `# Whitelisted commands callable from Telegram via /run <name>`,
    `[commands]`,
    `uptime = "uptime"`,
    `disk = "df -h /"`,
    `memory = "free -h"`,
    ``,
  ].join("\n");
}

function escapeSimple(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
