export const TELEGRAM_BOT_COMMANDS = [
  { command: "status", description: "Daemon uptime, pending items, and stats" },
  { command: "list", description: "Show runnable preset commands" },
  { command: "run", description: "Run a preset command (/run <name>)" },
  { command: "history", description: "Show recent audit events" },
  { command: "cancel", description: "Cancel a pending request (/cancel <ID>)" },
  { command: "help", description: "Show quick menu and command help" },
] as const;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export async function callTelegramApi(
  fetchFn: FetchLike,
  apiBaseUrl: string,
  botToken: string,
  method: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const url = `${apiBaseUrl}/bot${botToken}/${method}`;
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  if (signal !== undefined) {
    init.signal = signal;
  }

  const res = await fetchFn(url, init);
  if (!res.ok) {
    throw new Error(`Telegram ${method} HTTP ${res.status}`);
  }

  const parsed: unknown = await res.json();
  if (!isRecord(parsed) || typeof parsed.ok !== "boolean") {
    throw new Error(`Telegram ${method} returned invalid JSON envelope`);
  }
  if (!parsed.ok) {
    const desc = typeof parsed.description === "string" ? parsed.description : "unknown";
    throw new Error(`Telegram ${method} error: ${desc}`);
  }
  return parsed.result;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractMessageId(result: unknown): string {
  if (isRecord(result) && typeof result.message_id === "number") {
    return String(result.message_id);
  }
  throw new Error("Telegram sendMessage response missing message_id");
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
