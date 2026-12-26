import { z } from "zod";
import { DurableEvent, ItemDelta } from "./events.js";
import { ApprovalAction, ApprovalDecision, Item, Thread, Turn, TurnMode, TurnStatus } from "./items.js";
import { RpcMessage } from "./jsonrpc.js";
import { LogEntry } from "./log.js";
import { ClientRequests, ServerNotifications, ServerRequests } from "./methods.js";
import { APP_NAME } from "./names.js";
import { Schedule } from "./schedule.js";
import { PROTOCOL_VERSION } from "./version.js";

/** Метод "thread/start" → "ThreadStart" (имя определения в JSON Schema). */
const defName = (method: string) =>
  method
    .split(/[/_-]/)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");

/**
 * Полная JSON Schema протокола — для клиентов на других языках (Swift, Python) и для документации.
 * Генерируется из zod-схем: источник истины один. Общие сущности описаны один раз в $defs и
 * подключаются через $ref.
 */
export function protocolJsonSchema(): Record<string, unknown> {
  const reg = z.registry<{ id: string }>();
  const add = (id: string, s: z.ZodType) => reg.add(s, { id });

  add("Thread", Thread);
  add("Turn", Turn);
  add("TurnStatus", TurnStatus);
  add("TurnMode", TurnMode);
  add("Item", Item);
  add("ApprovalAction", ApprovalAction);
  add("ApprovalDecision", ApprovalDecision);
  add("DurableEvent", DurableEvent);
  add("ItemDelta", ItemDelta);
  add("RpcMessage", RpcMessage);
  add("LogEntry", LogEntry);
  add("Schedule", Schedule);

  const index = (kind: string, reg2: Record<string, { params: z.ZodType; result: z.ZodType }>) =>
    Object.fromEntries(
      Object.entries(reg2).map(([m, { params, result }]) => {
        add(`${defName(m)}Params`, params);
        add(`${defName(m)}Result`, result);
        return [
          m,
          {
            params: { $ref: `#/$defs/${defName(m)}Params` },
            result: { $ref: `#/$defs/${defName(m)}Result` },
            kind,
          },
        ];
      }),
    );

  const clientRequests = index("request", ClientRequests);
  const serverRequests = index("request", ServerRequests);
  const serverNotifications = Object.fromEntries(
    Object.entries(ServerNotifications).map(([m, s]) => {
      const id = `${defName(m)}Notification`;
      if (!reg.has(s)) add(id, s);
      return [m, { params: { $ref: `#/$defs/${reg.get(s)?.id ?? id}` }, kind: "notification" }];
    }),
  );

  const bundle = z.toJSONSchema(reg, {
    io: "input",
    unrepresentable: "any",
    uri: (id) => `#/$defs/${id}`,
  }) as { schemas: Record<string, Record<string, unknown>> };

  const defs = Object.fromEntries(
    Object.entries(bundle.schemas).map(([id, s]) => {
      const { $schema: _drop, $id: _sid, id: _id, ...rest } = s;
      return [id, rest];
    }),
  );

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: `${APP_NAME} protocol`,
    version: PROTOCOL_VERSION,
    transport: "JSON-RPC 2.0 over WebSocket (127.0.0.1, one-time ticket) or stdio",
    clientRequests,
    serverNotifications,
    serverRequests,
    $defs: defs,
  };
}
