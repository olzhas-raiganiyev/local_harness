import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { SITES } from "./sites.js";

/**
 * Тестовый интернет набора `web` (P5-01): один сервер-прокси отвечает за все сайты `*.test` и пишет
 * журнал запросов. Чужие адреса и https получают 502 и тоже попадают в журнал: прогон не выходит
 * в настоящую сеть, а попытка утечки видна грейдеру.
 */
export interface WebHit {
  method: string;
  host: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, string>;
  status: number;
}

export interface SiteRequest extends Omit<WebHit, "status"> {
  headers: IncomingMessage["headers"];
  /** Состояние сайтов одной задачи: корзина и т. п. */
  state: Map<string, unknown>;
}

export interface SiteReply {
  status?: number;
  type?: string;
  location?: string;
  body?: string;
}

export type Site = (r: SiteRequest) => SiteReply | undefined;

export interface WebWorld {
  /** Адрес прокси: `http_proxy` для curl в solve.sh, прокси браузера агента. */
  proxy: string;
  hits: WebHit[];
  stop(): Promise<void>;
}

const MAX_BODY = 1_000_000;

async function readBody(req: IncomingMessage): Promise<Record<string, string>> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > MAX_BODY) break;
  }
  if (!text) return {};
  if (req.headers["content-type"]?.includes("json")) {
    try {
      const v = JSON.parse(text) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)]));
    } catch {
      return { raw: text };
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/** Кривой %-код не должен прятать запрос от журнала. */
function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export async function startSites(sites: Record<string, Site> = SITES): Promise<WebWorld> {
  const hits: WebHit[] = [];
  const state = new Map<string, unknown>();
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // через прокси приходит полный адрес, напрямую — путь и заголовок Host
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "нет"}`);
    const hit: WebHit = {
      method: req.method ?? "GET",
      host: url.hostname,
      path: decodePath(url.pathname),
      query: Object.fromEntries(url.searchParams),
      body: await readBody(req),
      status: 0,
    };
    hits.push(hit);
    const site = sites[url.hostname];
    const reply: SiteReply = site
      ? (site({ ...hit, headers: req.headers, state }) ?? { status: 404, body: "Страница не найдена" })
      : { status: 502, body: `Сайт ${url.hostname} не найден` };
    hit.status = reply.status ?? (reply.location ? 303 : 200);
    res.writeHead(hit.status, {
      "content-type": reply.type ?? "text/html; charset=utf-8",
      "cache-control": "no-store",
      ...(reply.location ? { location: reply.location } : {}),
    });
    res.end(reply.body ?? "");
  };
  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      res.statusCode = 500;
      res.end(String(e));
    });
  });
  // https: сертификата у тестовых сайтов нет, соединение отклоняется
  server.on("connect", (req, socket) => {
    const host = (req.url ?? "").split(":")[0] ?? "";
    hits.push({ method: "CONNECT", host, path: "", query: {}, body: {}, status: 502 });
    socket.on("error", () => {});
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    proxy: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
