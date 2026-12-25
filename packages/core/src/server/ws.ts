import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WebSocketServer } from "ws";
import type { ServerTransport } from "./rpc-server.js";

export interface WsListenOptions {
  /** Только 127.0.0.1: демон не слушает сеть. */
  host?: string;
  /** 0 — свободный порт. */
  port?: number;
  /** Одноразовый тикет из daemon.json; клиент передаёт его в URL: ws://127.0.0.1:PORT/?ticket=… */
  ticket: string;
}

export interface WsListener {
  port: number;
  url: string;
  close(): Promise<void>;
}

function sameTicket(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Браузерные страницы с чужих сайтов не должны дотянуться до демона (защита в глубину поверх тикета):
 * разрешены запросы без Origin (Node, CLI), file:// и app:// (Electron), localhost (dev-сервер UI).
 */
export function allowedOrigin(origin: string | undefined): boolean {
  if (!origin || origin === "null") return true;
  try {
    const u = new URL(origin);
    if (u.protocol === "file:" || u.protocol === "app:") return true;
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
    );
  } catch {
    return false;
  }
}

/** Кому отдавать соединения: RpcServer демона или один браузер в evals. */
export interface WsServer {
  connect(transport: ServerTransport): void;
}

export function listenWebSocket(server: WsServer, opts: WsListenOptions): Promise<WsListener> {
  const host = opts.host ?? "127.0.0.1";
  const wss = new WebSocketServer({
    host,
    port: opts.port ?? 0,
    maxPayload: 16 * 1024 * 1024,
    verifyClient: (
      info: { origin: string; req: IncomingMessage },
      cb: (ok: boolean, code?: number, msg?: string) => void,
    ) => {
      const url = new URL(info.req.url ?? "/", "http://localhost");
      const ticket = url.searchParams.get("ticket") ?? "";
      if (!sameTicket(ticket, opts.ticket)) return cb(false, 401, "Unauthorized");
      if (!allowedOrigin(info.origin)) return cb(false, 403, "Forbidden origin");
      cb(true);
    },
  });
  wss.on("connection", (ws) => {
    server.connect({
      send: (text) => ws.send(text),
      onMessage: (cb) => ws.on("message", (data) => cb(data.toString())),
      onClose: (cb) => ws.on("close", cb),
      close: () => ws.close(1001, "server shutdown"),
    });
  });
  return new Promise((resolve, reject) => {
    wss.once("error", reject);
    wss.once("listening", () => {
      const addr = wss.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        url: `ws://${host}:${port}/`,
        close: () =>
          new Promise<void>((r) => {
            for (const c of wss.clients) c.terminate();
            wss.close(() => r());
          }),
      });
    });
  });
}
