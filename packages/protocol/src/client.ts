import { ErrorCode, type RequestId } from "./jsonrpc.js";
import {
  type ClientMethod,
  type ClientParams,
  type ClientResult,
  type NotificationParams,
  parseClientResult,
  parseNotification,
  type ServerNotificationMethod,
  type ServerParams,
  type ServerRequestMethod,
  ServerRequests,
  type ServerResult,
} from "./methods.js";

/**
 * Клиент JSON-RPC 2.0 для UI, CLI и тестов. Не зависит от Node и DOM: транспорт — любой
 * канал текстовых сообщений (WebSocket, stdio, IPC Electron).
 */
export interface Transport {
  send(text: string): void;
  onMessage(cb: (text: string) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): void;
}

export class RpcClientError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcClientError";
    this.code = code;
    this.data = data;
  }
}

interface Pending {
  method: ClientMethod;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

type AnyHandler = (params: unknown) => unknown;

export interface RpcClientOptions {
  /** Таймаут запроса; 0 — без таймаута. По умолчанию 30 с. */
  timeoutMs?: number;
  /** Проверять результаты и уведомления zod-схемами (по умолчанию да). */
  validate?: boolean;
}

export class RpcClient {
  private readonly transport: Transport;
  private readonly timeoutMs: number;
  private readonly validate: boolean;
  private readonly pending = new Map<RequestId, Pending>();
  private readonly notifications = new Map<string, Set<AnyHandler>>();
  private readonly serverHandlers = new Map<string, AnyHandler>();
  private readonly closeHandlers = new Set<(reason: string) => void>();
  private nextId = 1;
  private closed = false;

  constructor(transport: Transport, opts: RpcClientOptions = {}) {
    this.transport = transport;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.validate = opts.validate ?? true;
    transport.onMessage((text) => this.receive(text));
    transport.onClose((reason) => this.shutdown(reason));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  request<M extends ClientMethod>(method: M, params: ClientParams<M>): Promise<ClientResult<M>> {
    if (this.closed) return Promise.reject(new RpcClientError(ErrorCode.Internal, "Соединение закрыто"));
    const id = this.nextId++;
    return new Promise<ClientResult<M>>((resolve, reject) => {
      const timer =
        this.timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new RpcClientError(ErrorCode.Internal, `Таймаут запроса ${method}`));
            }, this.timeoutMs)
          : undefined;
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      this.transport.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  onNotification<M extends ServerNotificationMethod>(
    method: M,
    handler: (params: NotificationParams<M>) => void,
  ): () => void {
    let set = this.notifications.get(method);
    if (!set) {
      set = new Set();
      this.notifications.set(method, set);
    }
    set.add(handler as AnyHandler);
    return () => set.delete(handler as AnyHandler);
  }

  /** Обработчик запроса сервер → клиент (approval/request). Ответ уходит, когда промис разрешится. */
  onServerRequest<M extends ServerRequestMethod>(
    method: M,
    handler: (params: ServerParams<M>) => Promise<ServerResult<M>> | ServerResult<M>,
  ): void {
    this.serverHandlers.set(method, handler as AnyHandler);
  }

  onClose(cb: (reason: string) => void): () => void {
    this.closeHandlers.add(cb);
    return () => this.closeHandlers.delete(cb);
  }

  close(): void {
    this.transport.close();
    this.shutdown("закрыто клиентом");
  }

  private receive(text: string): void {
    let msg: { id?: RequestId | null; method?: string; params?: unknown; result?: unknown; error?: unknown };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.method === "string" && msg.id !== undefined && msg.id !== null) {
      void this.answer(msg.id, msg.method, msg.params);
      return;
    }
    if (typeof msg.method === "string") {
      const set = this.notifications.get(msg.method);
      if (!set?.size) return;
      let params = msg.params;
      if (this.validate && (msg.method === "thread/event" || msg.method === "item/delta")) {
        const r = parseNotification(msg.method, msg.params);
        if (!r.ok) return;
        params = r.value;
      }
      for (const h of set) h(params);
      return;
    }
    if (msg.id === undefined || msg.id === null) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (p.timer) clearTimeout(p.timer);
    if (msg.error) {
      const e = msg.error as { code?: number; message?: string; data?: unknown };
      p.reject(new RpcClientError(e.code ?? ErrorCode.Internal, e.message ?? "ошибка", e.data));
      return;
    }
    if (this.validate) {
      const r = parseClientResult(p.method, msg.result);
      if (!r.ok) {
        p.reject(new RpcClientError(ErrorCode.Internal, `Неверный ответ ${p.method}: ${r.error}`));
        return;
      }
      p.resolve(r.value);
    } else p.resolve(msg.result);
  }

  private async answer(id: RequestId, method: string, params: unknown): Promise<void> {
    const handler = this.serverHandlers.get(method);
    const reply = (body: object) => {
      if (!this.closed) this.transport.send(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
    };
    if (!handler || !Object.hasOwn(ServerRequests, method)) {
      reply({ error: { code: ErrorCode.MethodNotFound, message: `Клиент не обрабатывает ${method}` } });
      return;
    }
    const schema = ServerRequests[method as ServerRequestMethod];
    const parsed = schema.params.safeParse(params);
    if (!parsed.success) {
      reply({ error: { code: ErrorCode.InvalidParams, message: "Неверные параметры" } });
      return;
    }
    try {
      const result = await handler(parsed.data);
      reply({ result });
    } catch (e) {
      reply({ error: { code: ErrorCode.Internal, message: (e as Error).message } });
    }
  }

  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new RpcClientError(ErrorCode.Internal, `Соединение закрыто: ${reason}`));
    }
    this.pending.clear();
    for (const cb of this.closeHandlers) cb(reason);
  }
}

/** Минимум WebSocket, общий для браузера, Electron и Node 26. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (ev: { data?: unknown; reason?: string }) => void,
  ): void;
}

export function webSocketTransport(ws: WebSocketLike): Transport {
  return {
    send: (text) => ws.send(text),
    onMessage: (cb) =>
      ws.addEventListener("message", (ev) => cb(typeof ev.data === "string" ? ev.data : String(ev.data))),
    onClose: (cb) => ws.addEventListener("close", (ev) => cb(ev.reason || "соединение закрыто")),
    close: () => ws.close(1000, "bye"),
  };
}

type WebSocketCtor = new (url: string) => WebSocketLike;

/** Открывает WebSocket и ждёт соединения. Тикет демона передаётся в URL (`?ticket=`). */
export function connectWebSocket(url: string, Impl?: WebSocketCtor, timeoutMs = 5000): Promise<Transport> {
  const Ctor = Impl ?? (globalThis as unknown as { WebSocket?: WebSocketCtor }).WebSocket;
  if (!Ctor) return Promise.reject(new Error("WebSocket недоступен в этой среде"));
  return new Promise((resolve, reject) => {
    const ws = new Ctor(url);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`Не удалось подключиться к ${url.replace(/ticket=[^&]+/, "ticket=…")}`));
    }, timeoutMs);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(webSocketTransport(ws));
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`Ошибка соединения с ${url.replace(/ticket=[^&]+/, "ticket=…")}`));
    });
  });
}
