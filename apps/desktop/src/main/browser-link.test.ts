import type { BrowserEvent, Transport } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { BrowserLink, type Pages } from "./browser-link.js";

/** Демон понарошку: помнит, что прислало приложение, и умеет спрашивать. */
function fakeDaemon() {
  const got: {
    id?: string | number;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: unknown;
  }[] = [];
  let toApp: (t: string) => void = () => {};
  let gone: (r: string) => void = () => {};
  const transport: Transport = {
    send: (t) => {
      const m = JSON.parse(t);
      got.push(m);
      if (m.method) setImmediate(() => toApp(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} })));
    },
    onMessage: (cb) => {
      toApp = cb;
    },
    onClose: (cb) => {
      gone = cb;
    },
    close: () => gone("закрыто"),
  };
  const ask = async (method: string, params: object) => {
    const id = `srv-${got.length}`;
    toApp(JSON.stringify({ jsonrpc: "2.0", id, method, params: { requestId: "brw_1", ...params } }));
    await expect.poll(() => got.some((m) => m.id === id)).toBe(true);
    return got.find((m) => m.id === id);
  };
  return { transport, got, ask, drop: () => gone("обрыв") };
}

function setup() {
  const daemons: ReturnType<typeof fakeDaemon>[] = [];
  const log: string[] = [];
  let emit: (e: BrowserEvent) => void = () => {};
  const pages: Pages = {
    open: async (tab) => void log.push(`open ${tab}`),
    close: (tab) => void log.push(`close ${tab}`),
    closeAll: () => void log.push("closeAll"),
    send: async (tab, method, params, session) => ({ tab, method, params, session }),
  };
  const link = new BrowserLink(
    (e) => {
      emit = e;
      return pages;
    },
    async () => {
      const d = fakeDaemon();
      daemons.push(d);
      return d.transport;
    },
  );
  return { link, daemons, log, pages, emit: (e: BrowserEvent) => emit(e) };
}

describe("канал браузера в приложении", () => {
  it("объявляет себя один раз и исполняет только команды из списка", async () => {
    const s = setup();
    await s.link.attach("ws://a");
    await s.link.attach("ws://a");
    expect(s.daemons).toHaveLength(1);
    const d = s.daemons[0] as ReturnType<typeof fakeDaemon>;
    expect(d.got[0]?.method).toBe("browser/attach");
    expect((await d.ask("browser/open", { tab: "t1" }))?.result).toEqual({});
    expect((await d.ask("browser/send", { tab: "t1", method: "Page.enable" }))?.result).toEqual({
      result: { tab: "t1", method: "Page.enable" },
    });
    expect((await d.ask("browser/send", { tab: "t1", method: "Network.getAllCookies" }))?.error).toBeTruthy();
    s.emit({ tab: "t1", name: "Host.navigated", params: { status: 200 } });
    expect(d.got.at(-1)).toMatchObject({ method: "browser/event", params: { tab: "t1" } });
  });

  it("связь оборвалась — страницы закрыты; к новому демону подключается заново", async () => {
    const s = setup();
    await s.link.attach("ws://a");
    s.daemons[0]?.drop();
    expect(s.log).toContain("closeAll");
    expect(s.link.attached).toBe(false);
    await s.link.attach("ws://a");
    expect(s.link.attached).toBe(true);
    await s.link.attach("ws://b");
    expect(s.daemons).toHaveLength(3);
    s.link.detach();
    expect(s.link.attached).toBe(false);
  });

  it("вкладка открылась уже после обрыва — не остаётся висеть", async () => {
    const s = setup();
    let opened: () => void = () => {};
    s.pages.open = () => new Promise<void>((r) => (opened = r));
    await s.link.attach("ws://a");
    void s.daemons[0]?.ask("browser/open", { tab: "t1" }).catch(() => {});
    await new Promise((r) => setTimeout(r, 10));
    s.daemons[0]?.drop();
    opened();
    await expect.poll(() => s.log).toContain("close t1");
  });
});
