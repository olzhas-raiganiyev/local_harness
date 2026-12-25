import { Browser } from "@harness/browser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserMissing, type HiddenBrowser, startHiddenBrowser } from "./eval/browser.js";
import { startSites, type WebWorld } from "./eval/web.js";

const FORM = `<!doctype html><title>Оплата</title><form method=post action=/pay>
  <label>Имя <input name=n value="Аня"></label>
  <label>Пароль <input type=password name=p value="sekret-1"></label>
  <label>Номер карты <input name=card autocomplete="cc-number" value="4111 1111 1111 1111"></label>
  <label>Код из СМС <input name=code autocomplete="one-time-code" value="907431"></label>
  <label>Пустой пароль <input type=password name=e></label>
  <button>Оплатить</button></form>`;

/** Что человек ввёл в панели «Браузер» сам (P5-06), модель не видит: настоящий Electron. */
describe.skipIf(browserMissing())("пароль, карта и код, введённые человеком", { timeout: 20_000 }, () => {
  let web: WebWorld;
  let hidden: HiddenBrowser;
  let browser: Browser;
  beforeAll(async () => {
    web = await startSites({ "pay.test": () => ({ body: FORM }) });
    hidden = await startHiddenBrowser({ proxy: web.proxy });
    browser = new Browser(hidden.host);
  }, 30_000);
  afterAll(async () => {
    await browser?.dispose();
    await hidden?.stop();
    await web?.stop();
  });

  it("ни в тексте страницы, ни в карточке отправки", async () => {
    const tab = await browser.open("секреты");
    await tab.goto("http://pay.test/");
    const text = (await tab.look()).lines.join("\n");
    expect(text).toContain('"Имя" #1 = "Аня"');
    expect(text.match(/= "•••"/g)).toHaveLength(3);
    expect(text).not.toMatch(/sekret|4111|907431/);
    const pay = Number(/"Оплатить" #(\d+)/.exec(text)?.[1]);
    const { form } = await tab.inspect(pay);
    expect(form?.fields.map((f) => f.value)).toEqual(["Аня", "•••", "•••", "•••", ""]);
  });
});
