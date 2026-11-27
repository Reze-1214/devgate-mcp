import { describe, expect, test } from "bun:test";
import { DaemonUnavailableError } from "../src/client/ipc";
import { RPC_INVALID_PARAMS, RPC_METHOD_NOT_FOUND, RPC_PARSE_ERROR } from "../src/mcp/jsonrpc";
import { runMcpServer, type McpIpcClient } from "../src/mcp/server";
import type { ApprovalRequest, AskRequest, NotifyRequest } from "../src/types/protocol";

function makeChunkedStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function makeCapturingOutput(): {
  lines: string[];
  writer: { write: (s: string) => void };
  parseAll: () => Array<Record<string, unknown>>;
} {
  let raw = "";
  const lines: string[] = [];
  return {
    lines,
    writer: {
      write(chunk: string) {
        raw += chunk;
        let idx = raw.indexOf("\n");
        while (idx !== -1) {
          lines.push(raw.slice(0, idx));
          raw = raw.slice(idx + 1);
          idx = raw.indexOf("\n");
        }
      },
    },
    parseAll() {
      expect(raw).toBe("");
      return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}

function makeMockIpc(): {
  ipc: McpIpcClient;
  notifies: NotifyRequest[];
  approvals: ApprovalRequest[];
  asks: AskRequest[];
} {
  const notifies: NotifyRequest[] = [];
  const approvals: ApprovalRequest[] = [];
  const asks: AskRequest[] = [];

  const ipc: McpIpcClient = {
    async sendNotify(req) {
      notifies.push(req);
    },
    async requestApproval(req) {
      approvals.push(req);
      return { id: "K7M2", approved: true, status: "APPROVED", note: "ok" };
    },
    async requestAsk(req) {
      asks.push(req);
      return { id: "P9Q4", answered: true, status: "ANSWERED", answer: "PostgreSQL" };
    },
  };
  return { ipc, notifies, approvals, asks };
}

describe("MCP JSON-RPC 2.0 Server", () => {
  test("handles initialize, notifications/initialized, ping, tools/list, and all 3 tools with pure JSON-RPC stdout", async () => {
    const mock = makeMockIpc();
    const out = makeCapturingOutput();
    const errLines: string[] = [];

    const payload = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "notify_user",
          arguments: { title: "Build", message: "Tests passed", level: "success" },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "request_approval",
          arguments: {
            action: "Deploy",
            command_or_diff: "bun run deploy",
            risk_level: "high",
            timeout_sec: 120,
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "ask_user",
          arguments: { question: "Which DB?", options: ["SQLite", "PostgreSQL"] },
        },
      }),
    ].join("\n") + "\n";

    // Split payload mid-line across chunks to verify stream framing resilience
    const mid = Math.floor(payload.length / 2);
    await runMcpServer({
      input: makeChunkedStream([payload.slice(0, mid), payload.slice(mid)]),
      output: out.writer,
      stderr: { write: (s) => errLines.push(s) },
      ipc: mock.ipc,
    });

    expect(errLines).toEqual([]);
    const responses = out.parseAll();
    expect(responses.length).toBe(6);

    expect(responses[0]?.id).toBe(1);
    const initRes = responses[0]?.result as Record<string, unknown>;
    expect(initRes.protocolVersion).toBe("2024-11-05");

    expect(responses[1]?.id).toBe(2);
    expect(responses[1]?.result).toEqual({});

    const toolsRes = responses[2]?.result as { tools: Array<{ name: string }> };
    expect(toolsRes.tools.map((t) => t.name)).toEqual([
      "notify_user",
      "request_approval",
      "ask_user",
    ]);

    expect(mock.notifies.length).toBe(1);
    expect(mock.approvals[0]?.riskLevel).toBe("high");
    expect(mock.asks[0]?.options).toEqual(["SQLite", "PostgreSQL"]);

    const approveToolRes = responses[4]?.result as { content: Array<{ text: string }> };
    expect(JSON.parse(approveToolRes.content[0]?.text ?? "{}")).toEqual({
      id: "K7M2",
      approved: true,
      status: "APPROVED",
      note: "ok",
    });
  });

  test("returns -32602 for invalid/missing params, -32700 for bad JSON, and -32601 for unknown method", async () => {
    const mock = makeMockIpc();
    const out = makeCapturingOutput();

    const lines = [
      "{not valid json",
      JSON.stringify({ jsonrpc: "2.0", id: 10, method: "unknown/method" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "notify_user", arguments: { title: "", message: "hi" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "request_approval", arguments: { action: "Deploy" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "ask_user", arguments: { question: "Pick?", options: [123] } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "nonexistent_tool", arguments: {} },
      }),
    ].join("\n") + "\n";

    await runMcpServer({
      input: makeChunkedStream([lines]),
      output: out.writer,
      ipc: mock.ipc,
    });

    const responses = out.parseAll();
    expect(responses.length).toBe(6);
    expect((responses[0]?.error as { code: number }).code).toBe(RPC_PARSE_ERROR);
    expect((responses[1]?.error as { code: number }).code).toBe(RPC_METHOD_NOT_FOUND);
    expect((responses[2]?.error as { code: number }).code).toBe(RPC_INVALID_PARAMS);
    expect((responses[3]?.error as { code: number }).code).toBe(RPC_INVALID_PARAMS);
    expect((responses[4]?.error as { code: number }).code).toBe(RPC_INVALID_PARAMS);
    expect((responses[5]?.error as { code: number }).code).toBe(RPC_INVALID_PARAMS);
  });

  test("redacts secrets locally before forwarding MCP payloads to daemon IPC", async () => {
    const mock = makeMockIpc();
    const out = makeCapturingOutput();
    const secretToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2";

    const line = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "request_approval",
        arguments: {
          action: "Push repo",
          command_or_diff: `git push https://${secretToken}@github.com/org/repo`,
        },
      },
    }) + "\n";

    await runMcpServer({
      input: makeChunkedStream([line]),
      output: out.writer,
      ipc: mock.ipc,
    });

    expect(mock.approvals.length).toBe(1);
    expect(mock.approvals[0]?.detail).not.toContain(secretToken);
    expect(mock.approvals[0]?.detail).toContain("[REDACTED:API_KEY]");
    expect(mock.approvals[0]?.redactions).toEqual([{ ruleType: "API_KEY", count: 1 }]);
  });

  test("returns isError: true tool result without crashing when daemon is unavailable", async () => {
    const out = makeCapturingOutput();
    const offlineIpc: McpIpcClient = {
      async sendNotify() {
        throw new DaemonUnavailableError();
      },
      async requestApproval() {
        throw new DaemonUnavailableError();
      },
      async requestAsk() {
        throw new DaemonUnavailableError();
      },
    };

    const line = JSON.stringify({
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: {
        name: "notify_user",
        arguments: { title: "Ping", message: "Daemon down?" },
      },
    }) + "\n";

    await runMcpServer({
      input: makeChunkedStream([line]),
      output: out.writer,
      ipc: offlineIpc,
    });

    const responses = out.parseAll();
    expect(responses.length).toBe(1);
    const result = responses[0]?.result as { isError: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("devgate daemon start");
  });
});
