import { describe, expect, it } from "vitest";
import { FakeHost } from "./__tests__/fake-host.js";
import { Browser } from "./browser.js";

const URL_ = "http://a.test/";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(maxTabs = 3) {
  const host = new FakeHost();
  const browser = new Browser(host, { maxTabs });
  const tab = await browser.open("чат");
  await tab.goto(URL_);
  return { host, browser, tab, human: (on: boolean) => host.event(tab.id, "Host.control", { human: on }) };
}

describe("страницей управляет человек (P5-06)", () => {
  it("агент ждёт; что человек был здесь, видно до следующего чтения", async () => {
    const { tab, human } = await setup();
    expect(tab.touched).toBe(false);
    human(true);
    let free = false;
    const waiting = tab.free().then(() => {
      free = true;
    });
    await wait(20);
    expect(free).toBe(false);
    human(false);
    await waiting;
    expect(tab.touched).toBe(true);
    await tab.look();
    expect(tab.touched).toBe(false);
  });

  it("ожидание прерывается «Стопом» и закрытой страницей", async () => {
    const { host, tab, human } = await setup();
    human(true);
    const stop = new AbortController();
    const stopped = tab.free(stop.signal);
    stop.abort();
    await expect(stopped).rejects.toThrow();
    const waiting = tab.free();
    host.event(tab.id, "Host.closed", { reason: "пользователь очистил данные браузера" });
    await waiting.catch(() => {});
    expect(tab.closed).toBeTruthy();
  });

  it("на вопросы страницы отвечает он, а не агент", async () => {
    const { host, tab, human } = await setup();
    const answers = () => host.calls.filter((c) => c.method === "Page.handleJavaScriptDialog").length;
    human(true);
    host.event(tab.id, "Page.javascriptDialogOpening", { type: "confirm", message: "Точно?" });
    expect(answers()).toBe(0);
    human(false);
    host.event(tab.id, "Page.javascriptDialogOpening", { type: "confirm", message: "Точно?" });
    expect(answers()).toBe(1);
  });

  it("его страницу и страницу с формой не вытесняют новые", async () => {
    const { host, browser, tab, human } = await setup(2);
    human(true);
    const form = await browser.open("чат");
    browser.keep("чат", form.id);
    await browser.open("чат");
    expect(host.closed).toEqual([]);
    await browser.close("чат", form.id);
    expect(host.closed).toContain(tab.id);
    expect(host.closed).not.toContain(form.id);
  });

  it("страница, которую агент только читал, не закрывается у человека под руками", async () => {
    const { host, browser } = await setup();
    let id = "";
    const read = browser.visit("чат", async (tab) => {
      id = tab.id;
      host.event(id, "Host.control", { human: true });
      return "текст";
    });
    await wait(20);
    expect(host.closed).toEqual([]);
    host.event(id, "Host.control", { human: false });
    expect(await read).toBe("текст");
    expect(host.closed).toEqual([id]);
  });
});
