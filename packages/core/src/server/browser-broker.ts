import { BrowserError, type BrowserHost, type Downloaded, type SendOptions } from "@harness/browser";
import {
  type BrowserCommand,
  type BrowserEvent,
  ErrorCode,
  isClientMethod,
  parseClientParams,
  ServerRequests,
} from "@harness/protocol";
import type { ServerTransport } from "./rpc-server.js";

/** Клиент, у которого живут страницы агента. */
export interface BrowserPeer {
  askBrowser(requestId: string, method: string, params: object): void;
}

type Method = "browser/open" | "browser/close" | "browser/send" | "browser/download";

interface Pending {
  peer: BrowserPeer;
  method: Method;
  resolve: (result: unknown) => void;
  reject: (e: Error) => void;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/**
 * Страницы агента на другом конце протокола (P5-02, D-082). Окно одно: кто последним сказал
 * browser/attach, тот и открывает страницы. Отвечать на команды и слать события может только он.
 * Окно закрылось — ждущие команды получают ошибку, вкладки считаются закрытыми.
 */
export class BrowserBroker implements BrowserHost {
  readonly acts = true;
  private peer: BrowserPeer | undefined;
  private readonly pending = new Map<string, Pending>();
  private readonly tabs = new Set<string>();
  private readonly listeners = new Set<(e: BrowserEvent) => void>();
  private nextId = 1;

  get ready(): boolean {
    return this.peer !== undefined;
  }

  attach(peer: BrowserPeer): void {
    if (this.peer === peer) return;
    if (this.peer) this.detach(this.peer, "страницы перешли в другое окно");
    this.peer = peer;
  }

  detach(peer: BrowserPeer, reason = "приложение закрыто"): void {
    if (this.peer !== peer) return;
    this.peer = undefined;
    for (const p of [...this.pending.values()]) p.reject(new BrowserError(`Браузер недоступен: ${reason}`));
    for (const tab of [...this.tabs]) this.emit({ tab, name: "Host.closed", params: { reason } });
  }

  event(peer: BrowserPeer, e: BrowserEvent): void {
    if (this.peer === peer && this.tabs.has(e.tab)) this.emit(e);
  }

  /** Ответ на команду; чужие и опоздавшие ответы пропускаются. */
  settle(peer: BrowserPeer, requestId: string, result: unknown, error?: unknown): void {
    const p = this.pending.get(requestId);
    if (!p || p.peer !== peer) return;
    if (error !== undefined) {
      const message = (error as { message?: unknown } | null)?.message;
      p.reject(new Error(typeof message === "string" ? message : "Ошибка браузера"));
      return;
    }
    const r = ServerRequests[p.method].result.safeParse(result);
    if (r.success) p.resolve(r.data);
    else p.reject(new Error(`Неверный ответ браузера на ${p.method}`));
  }

  onEvent(listener: (e: BrowserEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async open(tab: string, signal?: AbortSignal, local: string[] = [], chat?: string): Promise<void> {
    this.tabs.add(tab);
    try {
      const more = { ...(local.length ? { local } : {}), ...(chat ? { chat } : {}) };
      await this.ask("browser/open", { tab, ...more }, { signal });
    } catch (e) {
      // прервали или не дождались: вкладка всё равно могла появиться
      void this.close(tab).catch(() => {});
      throw e;
    }
  }

  async close(tab: string): Promise<void> {
    if (!this.tabs.delete(tab) || !this.peer) return;
    await this.ask("browser/close", { tab }, {});
  }

  async send(
    tab: string,
    method: BrowserCommand,
    params: Record<string, unknown> = {},
    o: SendOptions = {},
  ): Promise<unknown> {
    const body = { tab, method, params, ...(o.session ? { session: o.session } : {}) };
    return ((await this.ask("browser/send", body, o)) as { result: unknown }).result;
  }

  async download(
    tab: string,
    url: string,
    file: string,
    { maxBytes, signal }: { maxBytes: number; signal?: AbortSignal | undefined },
  ): Promise<Downloaded> {
    const body = { tab, url, file, maxBytes };
    return (await this.ask("browser/download", body, {
      signal,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    })) as Downloaded;
  }

  private emit(e: BrowserEvent): void {
    if (e.name === "Host.closed") this.tabs.delete(e.tab);
    for (const l of [...this.listeners]) l(e);
  }

  private ask(
    method: Method,
    params: object,
    { signal, timeoutMs = DEFAULT_TIMEOUT_MS }: Pick<SendOptions, "signal" | "timeoutMs">,
  ): Promise<unknown> {
    const peer = this.peer;
    if (signal?.aborted) return Promise.reject(new DOMException("Прервано", "AbortError"));
    if (!peer) return Promise.reject(new BrowserError("Браузер недоступен: приложение закрыто"));
    const requestId = `brw_${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const end = (fn: () => void) => {
        if (!this.pending.delete(requestId)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        fn();
      };
      const stop = () => end(() => reject(new DOMException("Прервано", "AbortError")));
      const timer = setTimeout(
        () =>
          end(() => reject(new BrowserError(`Страница не ответила за ${Math.round(timeoutMs / 1000)} с`))),
        timeoutMs,
      );
      signal?.addEventListener("abort", stop, { once: true });
      this.pending.set(requestId, {
        peer,
        method,
        resolve: (r) => end(() => resolve(r)),
        reject: (e) => end(() => reject(e)),
      });
      peer.askBrowser(requestId, method, { requestId, ...params });
    });
  }
}

/** Канал только для браузера, без демона: так evals подключают скрытое окно (P5-02). */
export function browserOnlyServer(broker: BrowserBroker): { connect(t: ServerTransport): void } {
  return {
    connect(t) {
      const send = (msg: object) => {
        try {
          t.send(JSON.stringify({ jsonrpc: "2.0", ...msg }));
        } catch {
          // клиент ушёл — его уберёт onClose
        }
      };
      const peer: BrowserPeer = {
        askBrowser: (requestId, method, params) => send({ id: requestId, method, params }),
      };
      t.onClose(() => broker.detach(peer));
      t.onMessage((text) => {
        let msg: {
          id?: string | number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: unknown;
        };
        try {
          msg = JSON.parse(text) as typeof msg;
        } catch {
          return;
        }
        if (msg.method === undefined) {
          broker.settle(peer, String(msg.id), msg.result, msg.error);
          return;
        }
        const known = msg.method === "browser/attach" || msg.method === "browser/event";
        if (!known || !isClientMethod(msg.method)) {
          send({
            id: msg.id,
            error: { code: ErrorCode.MethodNotFound, message: `Нет метода ${msg.method}` },
          });
          return;
        }
        if (msg.method === "browser/attach") broker.attach(peer);
        else {
          const p = parseClientParams("browser/event", msg.params);
          if (p.ok) broker.event(peer, p.value);
        }
        send({ id: msg.id, result: {} });
      });
    },
  };
}
