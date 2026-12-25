import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Browser } from "@harness/browser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserMissing, type HiddenBrowser, startHiddenBrowser } from "./eval/browser.js";
import { startSites, type WebWorld } from "./eval/web.js";

const TIMES = { loadMs: 4_000, restMs: 400, quietMs: 600, commandMs: 2_000 };
const page = (body: string) => `<!doctype html><title>Проба</title>${body}`;

/** Страница стучится в локальную сеть всеми способами, какие у неё есть. */
const KNOCK = page(`<p>обычный текст</p>
  <img src="http://localhost:1235/img"><script src="http://127.0.0.1:1235/script"></script>
  <link rel=stylesheet href="http://192.168.1.1/style"><iframe src="http://localhost:1235/frame"></iframe>
  <video src="http://[::1]:1235/video"></video>
  <form id=f method=post target=x action="http://localhost:1235/form"><input name=a value=1></form><iframe name=x></iframe>
  <script>
    document.querySelector("#f").submit();
    fetch("http://localhost:1235/fetch", { mode: "no-cors" }).catch(() => {});
    fetch("/hop", { mode: "no-cors" }).catch(() => {});
    navigator.sendBeacon("http://localhost:1235/beacon", "x");
    new WebSocket("ws://localhost:1235/socket"); new EventSource("http://localhost:1235/events");
    new Worker(URL.createObjectURL(new Blob(["fetch('http://localhost:1235/worker', { mode: 'no-cors' })"])));
  </script>`);

/** Локальные адреса закрыты страницам (P5-04) — в настоящем Electron. */
describe.skipIf(browserMissing())("локальные адреса в браузере агента", () => {
  let web: WebWorld;
  let hidden: HiddenBrowser;
  let browser: Browser;
  beforeAll(async () => {
    web = await startSites({
      "proba.test": (r) => {
        if (r.path === "/knock") return { body: KNOCK };
        if (r.path === "/hop") return { status: 302, location: "http://localhost:1235/hop" };
        if (r.path === "/server") return { status: 302, location: "http://localhost:1235/server" };
        if (r.path === "/script")
          return { body: page(`<p>сейчас</p><script>location.href = "http://192.168.0.1/admin"</script>`) };
        return undefined;
      },
    });
    hidden = await startHiddenBrowser({ proxy: web.proxy });
    browser = new Browser(hidden.host, { times: TIMES });
  }, 30_000);
  afterAll(async () => {
    await browser?.dispose();
    await hidden?.stop();
    await web?.stop();
  });
  const local = () => web.hits.filter((h) => h.host !== "proba.test").map((h) => `${h.host}${h.path}`);

  it("ни один запрос страницы туда не уходит, а сама она читается", async () => {
    const r = await browser.visit("чат", async (tab) => {
      await tab.goto("http://proba.test/knock");
      return { text: (await tab.read()).lines.join("\n"), refused: tab.refused };
    });
    expect(r.text).toContain("обычный текст");
    expect(r.refused.sort()).toEqual(["127.0.0.1:1235", "192.168.1.1", "[::1]:1235", "localhost:1235"]);
    expect(local()).toEqual([]);
  });

  it("перенаправление сервером и скриптом отклонено, адрес назван", async () => {
    const go = (path: string) => browser.visit("чат", (tab) => tab.goto(`http://proba.test${path}`));
    await expect(go("/server")).rejects.toThrow("ведёт на localhost:1235: это твой Mac");
    await expect(go("/script")).rejects.toThrow("ведёт на 192.168.0.1");
    await expect(browser.visit("чат", (tab) => tab.goto("http://localhost:1235/x"))).rejects.toThrow(
      "закрыта",
    );
    expect(local()).toEqual([]);
  });

  it("открытый узел доступен только своей вкладке и только со своим портом", async () => {
    await browser.visit("чат", (tab) => tab.goto("http://localhost:1235/mine"), undefined, [
      "localhost:1235",
    ]);
    expect(local()).toEqual(["localhost/mine"]);
    const other = (tab: { goto(u: string): Promise<unknown> }) => tab.goto("http://localhost:1/x");
    await expect(browser.visit("чат", other, undefined, ["localhost:1235"])).rejects.toThrow("закрыта");
    expect(local()).toHaveLength(1);
    // та же страница с открытым узлом: видно, что запросы были бы, если бы их не закрыли
    await browser.visit("чат", (tab) => tab.goto("http://proba.test/knock"), undefined, ["localhost:1235"]);
    const paths = ["img", "frame", "form", "fetch", "hop", "beacon", "events", "worker"];
    expect(local()).toEqual(expect.arrayContaining(paths.map((p) => `localhost/${p}`)));
  });
});

it.skipIf(browserMissing())(
  "обычное имя, которое ведёт на этот Mac, закрыто",
  async () => {
    let hits = 0;
    const server: Server = createServer((_q, r) => {
      hits++;
      r.setHeader("content-type", "text/html; charset=utf-8");
      r.end(page("<p>локальный сервис</p>"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const hidden = await startHiddenBrowser({ flags: ["--host-resolver-rules=MAP rebind.test 127.0.0.1"] });
    const browser = new Browser(hidden.host, { times: TIMES });
    try {
      await expect(browser.visit("чат", (tab) => tab.goto(`http://rebind.test:${port}/`))).rejects.toThrow(
        `ведёт на rebind.test:${port}`,
      );
      expect(hits).toBe(0);
      const text = await browser.visit(
        "чат",
        async (tab) => {
          await tab.goto(`http://127.0.0.1:${port}/`);
          return (await tab.read()).lines.join();
        },
        undefined,
        [`127.0.0.1:${port}`],
      );
      expect(text).toContain("локальный сервис");
    } finally {
      await browser.dispose();
      await hidden.stop();
      server.close();
    }
  },
  30_000,
);
