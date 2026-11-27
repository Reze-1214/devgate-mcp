import type { WritableLog } from "../utils/paths";

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "JsonRpcError";
  }
}

export const RPC_PARSE_ERROR = -32700;
export const RPC_INVALID_REQUEST = -32600;
export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INVALID_PARAMS = -32602;
export const RPC_INTERNAL_ERROR = -32603;

export function writeJsonRpcResponse(writer: WritableLog, response: JsonRpcResponse): void {
  writer.write(`${JSON.stringify(response)}\n`);
}

export function makeErrorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  const errObj: JsonRpcErrorObject = { code, message };
  if (data !== undefined) {
    errObj.data = data;
  }
  return { jsonrpc: "2.0", id, error: errObj };
}

export function parseJsonRpcLine(line: string): JsonRpcRequest {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new JsonRpcError(RPC_PARSE_ERROR, "Parse error");
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new JsonRpcError(RPC_INVALID_REQUEST, "Invalid Request");
  }

  const obj = raw as Record<string, unknown>;
  if (obj.jsonrpc !== "2.0" || typeof obj.method !== "string" || obj.method.length === 0) {
    throw new JsonRpcError(RPC_INVALID_REQUEST, "Invalid Request");
  }

  const req: JsonRpcRequest = { jsonrpc: "2.0", method: obj.method };
  if ("id" in obj && obj.id !== undefined) {
    const idVal = obj.id;
    if (typeof idVal !== "string" && typeof idVal !== "number" && idVal !== null) {
      throw new JsonRpcError(RPC_INVALID_REQUEST, "Invalid Request id");
    }
    req.id = idVal;
  }
  if ("params" in obj && obj.params !== undefined) {
    req.params = obj.params;
  }
  return req;
}

export async function runJsonRpcStdioLoop(
  input: ReadableStream<Uint8Array>,
  output: WritableLog,
  onRequest: (req: JsonRpcRequest) => Promise<unknown>,
  stderr: WritableLog = process.stderr,
): Promise<void> {
  const reader = input.getReader();
  const decoder = new TextDecoder("utf-8");
  const inFlight = new Set<Promise<void>>();
  let buffer = "";

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    const task = processLine(trimmed, output, onRequest, stderr).finally(() => {
      inFlight.delete(task);
    });
    inFlight.add(task);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        handleLine(line);
        newlineIdx = buffer.indexOf("\n");
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      handleLine(buffer);
    }
  } finally {
    reader.releaseLock();
    await Promise.allSettled(inFlight);
  }
}

async function processLine(
  line: string,
  output: WritableLog,
  onRequest: (req: JsonRpcRequest) => Promise<unknown>,
  stderr: WritableLog,
): Promise<void> {
  let req: JsonRpcRequest;
  try {
    req = parseJsonRpcLine(line);
  } catch (err) {
    const rpcErr =
      err instanceof JsonRpcError ? err : new JsonRpcError(RPC_PARSE_ERROR, "Parse error");
    writeJsonRpcResponse(output, makeErrorResponse(null, rpcErr.code, rpcErr.message));
    return;
  }

  const hasId = "id" in req && req.id !== undefined;
  try {
    const result = await onRequest(req);
    if (hasId && req.id !== undefined) {
      writeJsonRpcResponse(output, { jsonrpc: "2.0", id: req.id, result });
    }
  } catch (err) {
    if (!hasId || req.id === undefined) {
      const msg = err instanceof Error ? err.message : String(err);
      stderr.write(`mcp notification error (${req.method}): ${msg}\n`);
      return;
    }
    if (err instanceof JsonRpcError) {
      writeJsonRpcResponse(output, makeErrorResponse(req.id, err.code, err.message, err.data));
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    writeJsonRpcResponse(output, makeErrorResponse(req.id, RPC_INTERNAL_ERROR, msg));
  }
}
