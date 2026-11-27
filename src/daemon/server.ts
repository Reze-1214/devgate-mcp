import * as fs from "node:fs";
import type { DaemonStatusResponse } from "../types/protocol";
import type { StateMachine } from "./state-machine";
import {
  ValidationError,
  validateApprovalRequest,
  validateAskRequest,
  validateNotifyRequest,
} from "./validators";

export interface DaemonServerOptions {
  socketPath: string;
  channelName: string;
  version: string;
  stateMachine: StateMachine;
  onShutdown: () => void;
  startedAtMs?: number;
}

export interface DaemonServerHandle {
  stop: (closeActiveConnections?: boolean) => void;
  socketPath: string;
}

export function startDaemonServer(options: DaemonServerOptions): DaemonServerHandle {
  const startedAtMs = options.startedAtMs ?? Date.now();

  const server = Bun.serve({
    unix: options.socketPath,
    // Keep long-held /approve and /ask HTTP connections open past Bun's 10s default.
    idleTimeout: 0,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);

      try {
        if (req.method === "GET" && url.pathname === "/health") {
          const payload: DaemonStatusResponse = {
            ok: true,
            pid: process.pid,
            uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            channel: options.channelName,
            pendingCount: options.stateMachine.pendingCount,
            version: options.version,
          };
          return Response.json(payload);
        }

        if (req.method === "POST" && url.pathname === "/notify") {
          const body = await parseJsonBody(req);
          const validated = validateNotifyRequest(body);
          await options.stateMachine.notify(validated);
          return Response.json({ ok: true });
        }

        if (req.method === "POST" && url.pathname === "/approve") {
          const body = await parseJsonBody(req);
          const validated = validateApprovalRequest(body);
          const { id, promise } = options.stateMachine.submitApproval(validated);
          req.signal.addEventListener(
            "abort",
            () => {
              void options.stateMachine.cancelRequest(id, "client_disconnected");
            },
            { once: true },
          );
          const result = await promise;
          return Response.json(result);
        }

        if (req.method === "POST" && url.pathname === "/ask") {
          const body = await parseJsonBody(req);
          const validated = validateAskRequest(body);
          const { id, promise } = options.stateMachine.submitAsk(validated);
          req.signal.addEventListener(
            "abort",
            () => {
              void options.stateMachine.cancelRequest(id, "client_disconnected");
            },
            { once: true },
          );
          const result = await promise;
          return Response.json(result);
        }

        if (req.method === "POST" && url.pathname === "/shutdown") {
          setTimeout(() => options.onShutdown(), 10);
          return Response.json({ ok: true }, { status: 202 });
        }

        return Response.json({ error: "Not found" }, { status: 404 });
      } catch (err) {
        if (err instanceof ValidationError) {
          return Response.json({ error: err.message }, { status: 400 });
        }
        const message = err instanceof Error ? err.message : String(err);
        return Response.json({ error: message }, { status: 500 });
      }
    },
  });

  fs.chmodSync(options.socketPath, 0o600);

  return {
    socketPath: options.socketPath,
    stop: (closeActive = false) => {
      server.stop(closeActive);
    },
  };
}

async function parseJsonBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ValidationError("Invalid JSON request body");
  }
}
