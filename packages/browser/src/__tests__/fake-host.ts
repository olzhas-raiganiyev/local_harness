import type { BrowserCommand, BrowserEvent } from "@harness/protocol";
import type { BrowserHost, SendOptions } from "../host.js";
import type { FrameRead } from "../read-page.js";

export const read = (over: Partial<FrameRead> = {}): FrameRead => ({
  url: "http://a.test/",
  title: "А",
  lines: ["текст"],
  next: 1,
  busy: false,
  hidden: 0,
  cut: false,
  ...over,
});

/** Окно без Electron: отвечает на команды тем, что задал тест, и помнит, что было спрошено. */
export class FakeHost implements BrowserHost {
  ready = true;
  opened: string[] = [];
  closed: string[] = [];
  calls: { tab: string; method: string; params: Record<string, unknown>; o: SendOptions }[] = [];
  /** Ответы страницы на чтение, по очереди; последний повторяется. */
  reads: (FrameRead | Error)[] = [read()];
  /** Что происходит при переходе; по умолчанию страница сразу загружена. */
  onNavigate: (tab: string, url: string) => unknown = (tab, url) => {
    this.loaded(tab, "L1", url);
    return { frameId: "F", loaderId: "L1" };
  };
  private readonly listeners = new Set<(e: BrowserEvent) => void>();

  async open(tab: string): Promise<void> {
    this.opened.push(tab);
  }
  async close(tab: string): Promise<void> {
    this.closed.push(tab);
  }
  onEvent(l: (e: BrowserEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  event(tab: string, name: BrowserEvent["name"], params: Record<string, unknown> = {}): void {
    for (const l of [...this.listeners]) l({ tab, name, params });
  }
  life(tab: string, loaderId: string, ...names: string[]): void {
    for (const name of names) this.event(tab, "Page.lifecycleEvent", { frameId: "F", loaderId, name });
  }
  loaded(tab: string, loaderId: string, url: string): void {
    this.event(tab, "Page.frameNavigated", { frame: { id: "F", loaderId, url } });
    this.event(tab, "Host.navigated", { url, status: 200 });
    this.life(tab, loaderId, "DOMContentLoaded", "load", "networkAlmostIdle");
  }
  async send(
    tab: string,
    method: BrowserCommand,
    params: Record<string, unknown> = {},
    o: SendOptions = {},
  ): Promise<unknown> {
    this.calls.push({ tab, method, params, o });
    if (method === "Page.navigate") return this.onNavigate(tab, String(params.url));
    if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
    if (method === "Runtime.evaluate") {
      const r = this.reads.length > 1 ? this.reads.shift() : this.reads[0];
      if (r instanceof Error) throw r;
      return { result: { value: r } };
    }
    return {};
  }
}
