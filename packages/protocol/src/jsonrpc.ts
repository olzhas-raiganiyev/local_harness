import { z } from "zod";

/** JSON-RPC 2.0 поверх WebSocket (и stdio для тестов). Форма — как у Codex App Server. */

export const RequestId = z.union([z.string().min(1), z.number().int()]);
export type RequestId = z.infer<typeof RequestId>;

export const RpcRequest = z.object({
  jsonrpc: z.literal("2.0"),
  id: RequestId,
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export type RpcRequest = z.infer<typeof RpcRequest>;

export const RpcNotification = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export type RpcNotification = z.infer<typeof RpcNotification>;

export const RpcError = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type RpcError = z.infer<typeof RpcError>;

export const RpcSuccess = z.object({ jsonrpc: z.literal("2.0"), id: RequestId, result: z.unknown() });
export const RpcFailure = z.object({ jsonrpc: z.literal("2.0"), id: RequestId.nullable(), error: RpcError });
export const RpcResponse = z.union([RpcSuccess, RpcFailure]);
export type RpcResponse = z.infer<typeof RpcResponse>;

/** Любое входящее сообщение: запрос (есть id и method), уведомление (method без id), ответ (id без method). */
export const RpcMessage = z.union([RpcRequest, RpcNotification, RpcSuccess, RpcFailure]);
export type RpcMessage = z.infer<typeof RpcMessage>;

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  Internal: -32603,
  // коды приложения
  ThreadNotFound: -32001,
  TurnNotFound: -32002,
  TurnBusy: -32003,
  Unauthorized: -32004,
  ModelUnavailable: -32005,
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
