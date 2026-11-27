import {
  DaemonUnavailableError,
  requestApproval,
  requestAsk,
  sendNotify,
} from "../client/ipc";
import { mergeRedactionHits, redactText } from "../security/redactor";
import type { RedactionConfig } from "../types/config";
import type { RedactionHit } from "../types/domain";
import type {
  ApprovalRequest,
  ApprovalResponse,
  AskRequest,
  AskResponse,
  NotifyRequest,
} from "../types/protocol";
import type { WritableLog } from "../utils/paths";
import {
  JsonRpcError,
  RPC_INVALID_PARAMS,
  RPC_METHOD_NOT_FOUND,
  runJsonRpcStdioLoop,
  type JsonRpcRequest,
} from "./jsonrpc";
import {
  MCP_TOOLS,
  parseApprovalArgs,
  parseAskArgs,
  parseNotifyArgs,
  requireNonEmptyString,
  requireObject,
} from "./tools";

export interface McpIpcClient {
  sendNotify(req: NotifyRequest): Promise<void>;
  requestApproval(req: ApprovalRequest): Promise<ApprovalResponse>;
  requestAsk(req: AskRequest): Promise<AskResponse>;
}

export interface McpServerOptions {
  input?: ReadableStream<Uint8Array>;
  output?: WritableLog;
  stderr?: WritableLog;
  cwd?: string;
  approvalTimeoutSec?: number;
  askTimeoutSec?: number;
  redactionConfig?: Partial<RedactionConfig>;
  ipc?: McpIpcClient;
}

interface McpToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const DEFAULT_IPC: McpIpcClient = {
  sendNotify: (req) => sendNotify(req),
  requestApproval: (req) => requestApproval(req),
  requestAsk: (req) => requestAsk(req),
};

export async function runMcpServer(options: McpServerOptions = {}): Promise<void> {
  const input = options.input ?? Bun.stdin.stream();
  const output = options.output ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const handler = createMcpRequestHandler(options);

  await runJsonRpcStdioLoop(input, output, handler, stderr);
}

export function createMcpRequestHandler(options: McpServerOptions = {}) {
  const cwd = options.cwd ?? process.cwd();
  const defaultApprovalTimeout = options.approvalTimeoutSec ?? 300;
  const defaultAskTimeout = options.askTimeoutSec ?? 300;
  const ipc = options.ipc ?? DEFAULT_IPC;
  const redactOpts = {
    cwd,
    ...(options.redactionConfig !== undefined ? { config: options.redactionConfig } : {}),
  };

  return async (req: JsonRpcRequest): Promise<unknown> => {
    switch (req.method) {
      case "initialize":
        return {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "devgate", version: "0.2.0" },
        };
      case "notifications/initialized":
        return {};
      case "ping":
        return {};
      case "tools/list":
        return { tools: MCP_TOOLS };
      case "tools/call":
        return handleToolCall(req.params, {
          cwd,
          defaultApprovalTimeout,
          defaultAskTimeout,
          ipc,
          redactOpts,
        });
      default:
        throw new JsonRpcError(RPC_METHOD_NOT_FOUND, `Method not found: ${req.method}`);
    }
  };
}

async function handleToolCall(
  params: unknown,
  ctx: {
    cwd: string;
    defaultApprovalTimeout: number;
    defaultAskTimeout: number;
    ipc: McpIpcClient;
    redactOpts: { cwd: string; config?: Partial<RedactionConfig> };
  },
): Promise<McpToolCallResult> {
  const callObj = requireObject(params, "params");
  const name = requireNonEmptyString(callObj.name, "name");
  const rawArgs = callObj.arguments ?? {};

  try {
    if (name === "notify_user") {
      const args = parseNotifyArgs(rawArgs);
      const titleR = redactText(args.title, ctx.redactOpts);
      const msgR = redactText(args.message, ctx.redactOpts);
      const hits = mergeRedactionHits(titleR.hits, msgR.hits);

      await ctx.ipc.sendNotify({
        source: "mcp",
        title: titleR.sanitized,
        message: msgR.sanitized,
        level: args.level,
        cwd: ctx.cwd,
        ...(hits.length > 0 ? { redactions: hits } : {}),
      });
      return { content: [{ type: "text", text: "Notification sent." }] };
    }

    if (name === "request_approval") {
      const args = parseApprovalArgs(rawArgs);
      const actionR = redactText(args.action, ctx.redactOpts);
      const detailR = redactText(args.command_or_diff, ctx.redactOpts);
      const hits = mergeRedactionHits(actionR.hits, detailR.hits);

      const res = await ctx.ipc.requestApproval({
        source: "mcp",
        action: actionR.sanitized,
        detail: detailR.sanitized,
        riskLevel: args.risk_level,
        cwd: ctx.cwd,
        timeoutSec: args.timeout_sec ?? ctx.defaultApprovalTimeout,
        ...(hits.length > 0 ? { redactions: hits } : {}),
      });
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }

    if (name === "ask_user") {
      const args = parseAskArgs(rawArgs);
      const qR = redactText(args.question, ctx.redactOpts);
      const hitLists: RedactionHit[][] = [qR.hits];
      const options = args.options?.map((opt) => {
        const optR = redactText(opt, ctx.redactOpts);
        hitLists.push(optR.hits);
        return optR.sanitized;
      });
      const hits = mergeRedactionHits(...hitLists);

      const res = await ctx.ipc.requestAsk({
        source: "mcp",
        question: qR.sanitized,
        cwd: ctx.cwd,
        timeoutSec: args.timeout_sec ?? ctx.defaultAskTimeout,
        ...(options !== undefined ? { options } : {}),
        ...(hits.length > 0 ? { redactions: hits } : {}),
      });
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }

    throw new JsonRpcError(RPC_INVALID_PARAMS, `Unknown tool: ${name}`);
  } catch (err) {
    if (err instanceof JsonRpcError) throw err;
    if (err instanceof DaemonUnavailableError) {
      return { content: [{ type: "text", text: err.message }], isError: true };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: msg }], isError: true };
  }
}
