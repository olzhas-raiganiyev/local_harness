import { describe, expect, it } from "vitest";
import { FakeHost, read } from "./__tests__/fake-host.js";
import { Browser } from "./browser.js";
import { netError, pageUrl } from "./errors.js";
import { assemble, part } from "./snapshot.js";

const TIMES = { loadMs: 300, restMs: 60, quietMs: 40, busyMs: 200, commandMs: 100 };

async function setup() {
  const host = new FakeHost();
  const browser = new Browser(host, { times: TIMES });
  return { host, browser, tab: await browser.open("чат") };
}

describe("адреса и ошибки", () => {
  it("адрес без схемы — https; файлы, скрипты и пароли в адресе не открываются", () => {
    expect(pageUrl(" example.com/a b ")).toBe("https://example.com/a%20b");
    expect(pageUrl("http://example.com")).toBe("http://example.com/");
    expect(pageUrl("example.com:8080/x")).toBe("https://example.com:8080/x");
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "chrome://settings"])
      expect(() => pageUrl(bad), bad).toThrow("только адреса http и https");
    expect(() => pageUrl("https://bank.kz@evil.example/")).toThrow("логином или паролем");
    expect(() => pageUrl("")).toThrow("не адрес");
  });

  it("коды Chromium переводятся, неизвестный остаётся виден", () => {
    expect(netError("net::ERR_NAME_NOT_RESOLVED")).toBe(
      "такого сайта нет: адрес не найден (net::ERR_NAME_NOT_RESOLVED)",
    );
    expect(netError("net::ERR_CERT_DATE_INVALID")).toContain("сертификат");
    expect(netError("net::ERR_WAT")).toBe("страница не открылась (net::ERR_WAT)");
  });
});

describe("снимок", () => {
  const at = { context: 1, first: 1, next: 1 };

  it("фрейм встаёт на своё место с отступом; чужой сайт подписан, пустой фрейм не мешает", () => {
    const leaf = (url: string, lines: string[]) => ({ read: read({ url, lines }), at, inside: new Map() });
    const s = assemble({
      read: read({
        lines: ["до", { frame: 0, name: "Форма" }, { frame: 1, name: "" }, { frame: 2, name: "" }, "после"],
      }),
      at,
      inside: new Map([
        [0, leaf("http://b.test/x", ["поле"])],
        [1, leaf("http://a.test/y", ["своё"])],
        [2, leaf("http://ads.test/", [])],
      ]),
    });
    expect(s.lines).toEqual(["до", 'iframe "Форма" (b.test):', "  поле", "iframe:", "  своё", "после"]);
    expect(s.frames).toHaveLength(4);
  });

  it("части не рвут строк и вместе дают всю страницу", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `строка ${i} ${"х".repeat(i)}`);
    const got: string[] = [];
    for (let from = 1; from <= lines.length; ) {
      const p = part({ lines }, from, 120);
      expect(p).toMatchObject({ from, total: 50 });
      expect(p.text.length).toBeLessThanOrEqual(120);
      got.push(...p.text.split("\n"));
      from = p.to + 1;
    }
    expect(got).toEqual(lines);
    expect(part({ lines: [] })).toEqual({ text: "", from: 0, to: 0, total: 0 });
    expect(part({ lines }, 999, 120)).toMatchObject({ from: 50, to: 50 });
  });

  it("огромная строка делится по словам", () => {
    const long = "слово ".repeat(1_000).trim();
    const s = assemble({ read: read({ lines: [long] }), at, inside: new Map() });
    expect(Math.max(...s.lines.map((l) => l.length))).toBeLessThanOrEqual(1_000);
    expect(s.lines.join(" ")).toBe(long);
  });
});

describe("вкладка", () => {
  it("готовит страницу, ждёт загрузку, отдаёт адрес и код ответа", async () => {
    const { host, tab } = await setup();
    expect(host.calls.map((c) => c.method)).toEqual([
      "Page.enable",
      "DOM.enable",
      "Page.setLifecycleEventsEnabled",
      "Target.setAutoAttach",
      "Emulation.setFocusEmulationEnabled",
    ]);
    expect(await tab.goto("http://a.test/")).toEqual({ url: "http://a.test/", status: 200, partial: false });
    expect((await tab.read()).lines).toEqual(["текст"]);
  });

  it("страница сменилась скриптом — ждёт новую", async () => {
    const { host, tab } = await setup();
    host.onNavigate = (id) => {
      host.event(id, "Page.frameNavigated", { frame: { id: "F", loaderId: "L1", url: "http://a.test/1" } });
      host.life(id, "L1", "DOMContentLoaded");
      setTimeout(() => host.loaded(id, "L2", "http://a.test/2"), 20);
      return { frameId: "F", loaderId: "L1" };
    };
    expect((await tab.goto("http://a.test/1")).url).toBe("http://a.test/2");
  });

  it("реклама грузится без конца — ждёт недолго; нет самой страницы — partial и остановка", async () => {
    const { host, tab } = await setup();
    host.onNavigate = (id) => {
      host.life(id, "L1", "DOMContentLoaded");
      return { frameId: "F", loaderId: "L1" };
    };
    const t0 = Date.now();
    expect((await tab.goto("http://a.test/")).partial).toBe(false);
    expect(Date.now() - t0).toBeLessThan(250);
    host.onNavigate = () => ({ frameId: "F", loaderId: "L9" });
    expect((await tab.goto("http://a.test/")).partial).toBe(true);
    expect(host.calls.at(-1)?.method).toBe("Page.stopLoading");
  });

  it("пока на странице «Загрузка…», читает снова, но не вечно", async () => {
    const { host, tab } = await setup();
    await tab.goto("http://a.test/");
    host.reads = [read({ busy: true, lines: ["Загрузка…"] }), read({ lines: ["данные"] })];
    expect((await tab.read()).lines).toEqual(["данные"]);
    host.reads = [read({ busy: true })];
    expect((await tab.read()).busy).toBe(true);
  });

  it("страница сменилась посреди чтения — читает заново", async () => {
    const { host, tab } = await setup();
    await tab.goto("http://a.test/");
    host.reads = [new Error("Cannot find context with specified id"), read({ lines: ["новая"] })];
    expect((await tab.read()).lines).toEqual(["новая"]);
    host.reads = [new Error("Cannot find context with specified id")];
    await expect(tab.read()).rejects.toThrow("Cannot find context");
  });

  it("прерывание и пропавшая вкладка обрывают ожидание сразу", async () => {
    const { host, browser, tab } = await setup();
    host.onNavigate = () => ({ frameId: "F", loaderId: "L9" });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    await expect(tab.goto("http://a.test/", stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    setTimeout(() => host.event(tab.id, "Host.closed", { reason: "страница упала" }), 20);
    await expect(tab.goto("http://a.test/")).rejects.toThrow("Вкладки больше нет: страница упала");
    expect(browser.current("чат")).toBeUndefined();
  });

  it("на вопрос страницы — «нет», alert и уход со страницы — «да»", async () => {
    const { host, tab } = await setup();
    for (const type of ["alert", "confirm", "beforeunload"])
      host.event(tab.id, "Page.javascriptDialogOpening", { type });
    const answers = host.calls.filter((c) => c.method === "Page.handleJavaScriptDialog");
    expect(answers.map((c) => c.params.accept)).toEqual([true, false, true]);
  });
});

describe("вкладки чатов", () => {
  it("четвёртая закрывает ту, которой дольше не пользовались", async () => {
    const { host, browser, tab: first } = await setup();
    const second = await browser.open("чат");
    await browser.open("чат");
    browser.tab("чат", first.id);
    await browser.open("другой");
    await browser.open("чат");
    expect(host.closed).toEqual([second.id]);
    await browser.dispose();
    expect(new Set(host.closed)).toEqual(new Set(host.opened));
  });

  it("окна нет — понятная ошибка; не открылась — вкладка не остаётся", async () => {
    const { host, browser } = await setup();
    host.send = async () => {
      throw new Error("нет ответа");
    };
    await expect(browser.open("чат")).rejects.toThrow("нет ответа");
    expect(host.closed).toEqual([host.opened.at(-1)]);
    host.ready = false;
    expect(browser.ready).toBe(false);
    await expect(browser.open("чат")).rejects.toThrow("только когда открыто приложение");
  });
});
