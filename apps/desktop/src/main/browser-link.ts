import { copyFile, rm } from "node:fs/promises";
import {
  type BrowserCommand,
  type BrowserEvent,
  type ClientParams,
  type ClientResult,
  connectWebSocket,
  RpcClient,
  type ScheduleNotice,
  type Transport,
} from "@harness/protocol";

/** То, что умеет AgentPages; отдельный тип — чтобы проверять канал без Electron. */
export interface Pages {
  /** `local` — локальные узлы, открытые этой вкладке; `chat` — в чьей панели её показывать. */
  open(tab: string, local?: string[], chat?: string): Promise<void>;
  close(tab: string): void;
  closeAll(): void;
  send(
    tab: string,
    method: BrowserCommand,
    params?: Record<string, unknown>,
    session?: string,
  ): Promise<unknown>;
  download?(
    tab: string,
    url: string,
    file: string,
    maxBytes: number,
  ): Promise<{ name: string; type: string; bytes: number }>;
}

const OFFLINE_VOICE = "Агент сейчас не на связи: распознать речь некому.";

/**
 * Своё соединение главного процесса с демоном: по нему приходят команды страницам агента и уходят
 * события (P5-02). Окно чата в этом не участвует. Связь оборвалась — страницы закрываются.
 */
export class BrowserLink {
  private readonly makePages: (emit: (e: BrowserEvent) => void) => Pages;
  private readonly connect: (url: string) => Promise<Transport>;
  private pages: Pages | undefined;
  private client: RpcClient | undefined;
  private url = "";
  /** Ошибки приложения, о которых демон ещё не знает. */
  private unsent: ClientParams<"log/report">[] = [];
  /** Новость расписания (P6-02). */
  onNotice: ((n: ScheduleNotice) => void) | undefined;

  constructor(
    makePages: (emit: (e: BrowserEvent) => void) => Pages,
    connect: (url: string) => Promise<Transport> = connectWebSocket,
  ) {
    this.makePages = makePages;
    this.connect = connect;
  }

  get attached(): boolean {
    return this.client !== undefined && !this.client.isClosed;
  }

  /** Подключиться к демону. С тем же живым демоном второй раз ничего не делает. */
  async attach(url: string): Promise<void> {
    if (this.attached && this.url === url) return;
    this.detach();
    this.url = url;
    // документ Office LibreOffice переводит до двух минут
    const client = new RpcClient(await this.connect(url), { timeoutMs: 150_000 });
    if (this.url !== url || this.attached) {
      client.close();
      return;
    }
    this.client = client;
    this.pages ??= this.makePages((e) => {
      this.client?.request("browser/event", e).catch(() => {});
    });
    const pages = this.pages;
    client.onNotification("schedule/notice", (n) => this.onNotice?.(n));
    client.onServerRequest("browser/open", async ({ tab, local, chat }) => {
      await pages.open(tab, local, chat);
      // пока вкладка открывалась, связь могла оборваться: закрыть её больше некому
      if (this.client !== client) pages.close(tab);
      return {};
    });
    client.onServerRequest("browser/close", ({ tab }) => {
      pages.close(tab);
      return {};
    });
    client.onServerRequest("browser/send", async (p) => ({
      result: (await pages.send(p.tab, p.method, p.params, p.session)) ?? null,
    }));
    client.onServerRequest("browser/download", async (p) => {
      if (!pages.download) throw new Error("Скачивания здесь нет");
      return await pages.download(p.tab, p.url, p.file, p.maxBytes);
    });
    client.onClose(() => {
      if (this.client !== client) return;
      this.client = undefined;
      pages.closeAll();
    });
    await client.request("browser/attach", {});
    this.sendErrors();
  }

  /** Ошибка приложения — в журнал (U-06). Связи нет — уйдёт, когда появится. */
  report(where: "window" | "browser" | "app", e: unknown): void {
    const text = (e instanceof Error ? e.message : String(e)).slice(0, 5_000);
    const stack = e instanceof Error ? e.stack?.slice(0, 20_000) : undefined;
    this.unsent = [...this.unsent, { where, text, ...(stack ? { stack } : {}) }].slice(-20);
    this.sendErrors();
  }

  private sendErrors(): void {
    if (!this.client) return;
    for (const r of this.unsent.splice(0)) this.client.request("log/report", r).catch(() => {});
  }

  /** Журнал текстом — туда, куда выбрал человек. Свой файл демона после этого не нужен. */
  async saveLog(filter: ClientParams<"log/export">, to: string): Promise<void> {
    if (!this.client) throw new Error("Агент сейчас не на связи: журнал хранится у него.");
    const { file } = await this.client.request("log/export", filter);
    try {
      await copyFile(file, to);
    } finally {
      await rm(file, { force: true });
    }
  }

  /** Папка чата — со слов демона: окну в этом не верим (U-04). */
  async folder(chat: string): Promise<string | undefined> {
    const r = await this.client?.request("thread/list", { includeArchived: true }).catch(() => undefined);
    return r?.threads.find((t) => t.id === chat)?.cwd;
  }

  /** Готовый вид документа Office (U-05): переводит демон, в песочнице. */
  async preview(path: string, as: "pdf" | "table"): Promise<ClientResult<"document/preview">> {
    if (!this.client) return { problem: "Агент сейчас не на связи: перевести документ некому." };
    return await this.client.request("document/preview", { path, as });
  }

  /** Диктовка (U-02): модель речи грузится, пока человек говорит. */
  async prepareVoice(): Promise<ClientResult<"dictation/prepare">> {
    if (!this.client) return { problem: OFFLINE_VOICE };
    return await this.client.request("dictation/prepare", {});
  }

  async dictate(p: ClientParams<"dictation/text">): Promise<ClientResult<"dictation/text">> {
    if (!this.client) return { problem: OFFLINE_VOICE };
    return await this.client.request("dictation/text", p);
  }

  detach(): void {
    const c = this.client;
    this.client = undefined;
    this.pages?.closeAll();
    c?.close();
  }
}
