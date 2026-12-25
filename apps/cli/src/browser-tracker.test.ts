import { Browser } from "@harness/browser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browserMissing, type HiddenBrowser, startHiddenBrowser } from "./eval/browser.js";
import { type Site, startSites, type WebWorld } from "./eval/web.js";

/** Как счётчик соцсети: по нажатию страница создаёт форму с невидимым фреймом и отправляет её туда. */
const send = (to: string, style: string) =>
  `(() => {
  const f = Object.assign(document.createElement("form"), { method: "post", action: "${to}", target: "px" });
  const i = Object.assign(document.createElement("iframe"), { name: "px" });
  i.style.cssText = "${style}";
  f.append(i, Object.assign(document.createElement("input"), { type: "hidden", name: "ev", value: "click" }));
  document.body.append(f);
  f.submit();
  document.querySelector("p").textContent = "объём выбран";
})()`.replaceAll('"', "&quot;");

const shop: Site = () => ({
  body: `<!doctype html><title>Духи</title><p>объём не выбран</p>
    <button onclick="${send("http://social.test/tr", "display:none")}">100 мл</button>
    <button onclick="${send("http://social.test/tr", "width:1px;height:1px;border:0")}">50 мл</button>
    <button onclick="${send("http://social.test/pay", "width:300px;height:200px")}">Оплата</button>
    <button onclick="${send("http://api.shop.test/cart", "display:none")}">Другой объём</button>`,
});

describe.skipIf(browserMissing())("счётчики сайтов (BUG-044)", { timeout: 20_000 }, () => {
  let web: WebWorld;
  let hidden: HiddenBrowser;
  let browser: Browser;
  beforeAll(async () => {
    const got: Site = () => ({ body: "<p>принято</p>" });
    web = await startSites({ "shop.test": shop, "social.test": got, "api.shop.test": got });
    hidden = await startHiddenBrowser({ proxy: web.proxy });
    browser = new Browser(hidden.host);
  }, 30_000);
  afterAll(async () => {
    await browser?.dispose();
    await hidden?.stop();
    await web?.stop();
  });

  it.each([
    ["100 мл", undefined],
    ["50 мл", undefined],
    // видимый фрейм и свой сайт — это уже может быть дело человека
    ["Оплата", "social.test"],
    ["Другой объём", "api.shop.test"],
  ])("«%s»: вопрос человеку — %s, без согласия не уходит ничего", async (name, held) => {
    const tab = await browser.open(name);
    await tab.goto("http://shop.test/");
    const line = (await tab.look()).lines.join("\n").match(new RegExp(`"${name}" #(\\d+)`));
    const r = await tab.click(Number(line?.[1]));
    expect(r.snapshot.lines.join("\n")).toContain("объём выбран");
    expect(r.held).toBe(held);
    expect(web.hits.filter((h) => h.method === "POST")).toHaveLength(0);
    await browser.close(name);
  });
});
