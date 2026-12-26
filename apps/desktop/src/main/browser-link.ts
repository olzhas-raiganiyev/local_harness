import {
  type BrowserCommand,
  type BrowserEvent,
  type ClientResult,
  connectWebSocket,
  RpcClient,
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

  detach(): void {
    const c = this.client;
    this.client = undefined;
    this.pages?.closeAll();
    c?.close();
  }
}
