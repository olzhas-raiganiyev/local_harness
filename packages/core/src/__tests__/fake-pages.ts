import type { BrowserHost, FrameRead, SearchPage } from "@harness/browser";
import type { BrowserEvent } from "@harness/protocol";

export interface FakePage {
  lines?: string[];
  title?: string;
  /** Куда перенаправляет. */
  to?: string;
  /** Локальный узел, к которому обращается сама страница. */
  knocks?: string;
}

/** Браузер без Electron для проверки защиты: что открывали и какие локальные узлы были разрешены. */
export class FakePages implements BrowserHost {
  readonly ready = true;
  readonly visited: string[] = [];
  readonly opened: string[][] = [];
  hits: SearchPage["hits"] = [];
  private readonly at = new Map<string, string>();
  private readonly listeners = new Set<(e: BrowserEvent) => void>();
  private readonly pages: Record<string, FakePage>;
  constructor(pages: Record<string, FakePage> = {}) {
    this.pages = pages;
  }
  async open(_tab: string, _signal?: AbortSignal, local: string[] = []) {
    this.opened.push(local);
  }
  async close() {}
  onEvent(l: (e: BrowserEvent) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  async send(tab: string, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const emit = (name: BrowserEvent["name"], p: Record<string, unknown>) => {
      for (const l of [...this.listeners]) l({ tab, name, params: p });
    };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Page.navigate") {
      const asked = String(params.url);
      this.visited.push(asked);
      const p = this.pages[asked];
      const url = p?.to ?? asked;
      this.at.set(tab, url);
      emit("Page.frameNavigated", { frame: { id: "F", loaderId: "L", url } });
      if (p?.knocks) emit("Host.blocked", { url: p.knocks, type: "xhr" });
      for (const name of ["DOMContentLoaded", "load", "networkAlmostIdle"])
        emit("Page.lifecycleEvent", { frameId: "F", loaderId: "L", name });
      return { frameId: "F", loaderId: "L" };
    }
    if (method === "Runtime.evaluate") {
      const url = this.at.get(tab) ?? "";
      if (url.includes("poisk")) return { result: { value: { hits: this.hits, robot: false, empty: true } } };
      const p = Object.values(this.pages).find((x) => x.to === url) ?? this.pages[url];
      const value: FrameRead = {
        url,
        title: p?.title ?? "Страница",
        lines: p?.lines ?? ["текст"],
        next: 1,
        busy: false,
        hidden: 0,
        cut: false,
      };
      return { result: { value } };
    }
    return {};
  }
}
