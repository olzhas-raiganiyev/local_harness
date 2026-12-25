import { APP_NAME } from "@harness/protocol";
import { BrowserError } from "./errors.js";
import type { BrowserHost } from "./host.js";
import { Tab, type TabTimes } from "./tab.js";

export interface BrowserOptions {
  /** Вкладок на один чат; лишняя закрывает ту, которой дольше не пользовались. */
  maxTabs?: number;
  times?: Partial<TabTimes>;
}

/** Вкладки агента, у каждого чата (`owner`) свои. Когда их закрывать, решает тот, кто открыл. */
export class Browser {
  private readonly host: BrowserHost;
  private readonly maxTabs: number;
  private readonly times: Partial<TabTimes>;
  private readonly tabs = new Map<string, { owner: string; used: number; tab: Tab; kept?: boolean }>();
  private readonly off: () => void;
  private nextId = 1;
  private clock = 0;

  constructor(host: BrowserHost, o: BrowserOptions = {}) {
    this.host = host;
    this.maxTabs = o.maxTabs ?? 3;
    this.times = o.times ?? {};
    this.off = host.onEvent((e) => {
      const t = this.tabs.get(e.tab);
      t?.tab.handle(e);
      if (t?.tab.closed) this.tabs.delete(e.tab);
    });
  }

  /** Есть ли окно, в котором можно открывать страницы. */
  get ready(): boolean {
    return this.host.ready;
  }

  /** Можно ли на страницах действовать, а не только читать. */
  get acts(): boolean {
    return this.host.acts === true;
  }

  /** Новая вкладка чата; `local` — локальные узлы, которые ей открыты. */
  async open(owner: string, signal?: AbortSignal, local?: string[]): Promise<Tab> {
    if (!this.host.ready)
      throw new BrowserError(`Браузер доступен, только когда открыто приложение ${APP_NAME}`);
    const mine = this.list(owner);
    // страницу, на которой агент действует или работает человек, не вытесняем: там может быть форма
    const spare = mine.filter((t) => !t.kept && !t.tab.human).sort((a, b) => a.used - b.used)[0];
    if (spare && mine.length >= this.maxTabs) await this.drop(spare.tab);
    const id = `tab_${this.nextId++}`;
    const tab = new Tab(this.host, id, this.times);
    // в таблицу — до открытия: события приходят раньше ответа
    this.tabs.set(id, { owner, used: ++this.clock, tab });
    try {
      await tab.start(signal, local, owner);
      return tab;
    } catch (e) {
      await this.drop(tab);
      throw e;
    }
  }

  /**
   * Вкладка на одно дело: открыть, прочитать и сразу закрыть. Пока модель думает, страница не должна
   * держать память: тяжёлая занимает до 1,4 ГБ.
   */
  async visit<T>(
    owner: string,
    work: (tab: Tab) => Promise<T>,
    signal?: AbortSignal,
    local?: string[],
  ): Promise<T> {
    const tab = await this.open(owner, signal, local);
    try {
      return await work(tab);
    } finally {
      // человек взял управление: закрыть страницу у него под руками нельзя
      await tab.free(signal).catch(() => {});
      await this.drop(tab);
    }
  }

  /** Вкладка чата по id; пользование ею отмечается. */
  tab(owner: string, id: string): Tab {
    const t = this.tabs.get(id);
    if (!t || t.owner !== owner) throw new BrowserError(`Нет вкладки ${id}`);
    t.used = ++this.clock;
    return t.tab;
  }

  /** То же, но без ошибки, если вкладки уже нет. */
  find(owner: string, id: string): Tab | undefined {
    return this.tabs.get(id)?.owner === owner ? this.tab(owner, id) : undefined;
  }

  /** Эту вкладку не закрывать ради новых. */
  keep(owner: string, id: string): void {
    const t = this.tabs.get(id);
    if (t?.owner === owner) t.kept = true;
  }

  async closeTab(owner: string, id: string): Promise<void> {
    const tab = this.find(owner, id);
    if (tab) await this.drop(tab);
  }

  /** Последняя вкладка, с которой работал чат. */
  current(owner: string): Tab | undefined {
    return this.list(owner).sort((a, b) => b.used - a.used)[0]?.tab;
  }

  /** Закрыть вкладки чата, кроме `except`. */
  async close(owner: string, except?: string): Promise<void> {
    const extra = this.list(owner).filter((t) => t.tab.id !== except);
    await Promise.all(extra.map((t) => this.drop(t.tab)));
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.tabs.values()].map((t) => this.drop(t.tab)));
    this.off();
  }

  private list(owner: string) {
    return [...this.tabs.values()].filter((t) => t.owner === owner);
  }

  private async drop(tab: Tab): Promise<void> {
    this.tabs.delete(tab.id);
    await tab.close();
  }
}
