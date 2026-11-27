import type {
  ApprovalRequest,
  ApprovalResponse,
  AskRequest,
  AskResponse,
  DaemonStatusResponse,
  NotifyRequest,
} from "../types/protocol";
import { getXdgPaths } from "../utils/paths";

export class DaemonUnavailableError extends Error {
  constructor(message = "devgate daemon is not running; start it with `devgate daemon start`") {
    super(message);
    this.name = "DaemonUnavailableError";
  }
}

export class IpcHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "IpcHttpError";
  }
}

export async function checkHealth(
  socketPath = getXdgPaths().socketPath,
  signal?: AbortSignal,
): Promise<DaemonStatusResponse> {
  return requestUnixJson<DaemonStatusResponse>(socketPath, "/health", { method: "GET" }, signal);
}

export async function sendNotify(
  req: NotifyRequest,
  socketPath = getXdgPaths().socketPath,
  signal?: AbortSignal,
): Promise<void> {
  await requestUnixJson<{ ok: true }>(
    socketPath,
    "/notify",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    },
    signal,
  );
}

export async function requestApproval(
  req: ApprovalRequest,
  socketPath = getXdgPaths().socketPath,
  signal?: AbortSignal,
): Promise<ApprovalResponse> {
  return requestUnixJson<ApprovalResponse>(
    socketPath,
    "/approve",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    },
    signal,
  );
}

export async function requestAsk(
  req: AskRequest,
  socketPath = getXdgPaths().socketPath,
  signal?: AbortSignal,
): Promise<AskResponse> {
  return requestUnixJson<AskResponse>(
    socketPath,
    "/ask",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    },
    signal,
  );
}

export async function requestShutdown(socketPath = getXdgPaths().socketPath): Promise<void> {
  await requestUnixJson<{ ok: true }>(socketPath, "/shutdown", { method: "POST" });
}

async function requestUnixJson<T>(
  socketPath: string,
  pathname: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<T> {
  const fetchInit: RequestInit & { unix: string } = {
    ...init,
    unix: socketPath,
  };
  if (signal !== undefined) {
    fetchInit.signal = signal;
  }

  let res: Response;
  try {
    res = await fetch(`http://localhost${pathname}`, fetchInit);
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
      throw err;
    }
    throw new DaemonUnavailableError();
  }

  const text = await res.text();
  let parsed: unknown = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new IpcHttpError(res.status, `Invalid JSON response from daemon (${res.status})`);
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof parsed === "object" &&
      parsed !== null &&
      "error" in parsed &&
      typeof parsed.error === "string"
        ? parsed.error
        : `Daemon returned HTTP ${res.status}`;
    throw new IpcHttpError(res.status, errMsg);
  }

  return parsed as T;
}
