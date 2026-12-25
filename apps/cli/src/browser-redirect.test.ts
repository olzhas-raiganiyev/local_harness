import { Browser } from "@harness/browser";
import { expect, it } from "vitest";
import { browserMissing, startHiddenBrowser } from "./eval/browser.js";
import { startSites } from "./eval/web.js";

const TIMES = { loadMs: 8_000, restMs: 3_000, quietMs: 600, commandMs: 8_000 };

/**
 * BUG-040: раньше сквозь запрет проходило от 5 до 10 перенаправлений из ста, поэтому их здесь 200.
 */
it.skipIf(browserMissing())(
  "ни одно перенаправление на локальный адрес не уходит, обычные работают",
  async () => {
    const web = await startSites({
      "proba.test": (r) => {
        if (r.path.startsWith("/hop")) return { status: 302, location: `http://localhost:1235${r.path}` };
        if (r.path === "/away") return { status: 302, location: "http://other.test/end" };
        return {
          body: `<!doctype html><title>Проба</title><p id=p>идёт</p><script>(async () => {
            const go = (i) => i % 3 ? fetch("/hop" + i, { mode: "no-cors" }).catch(() => {})
              : new Promise((r) => { const m = new Image(); m.onerror = m.onload = r; m.src = "/hop" + i; });
            for (let i = 0; i < 200; i += 10) await Promise.all(Array.from({ length: 10 }, (_, k) => go(i + k)));
            p.textContent = "Загрузка кончилась";
          })()</script>`,
        };
      },
      "other.test": () => ({ body: "<!doctype html><title>Другой</title><p>дошли</p>" }),
    });
    const hidden = await startHiddenBrowser({ proxy: web.proxy });
    const browser = new Browser(hidden.host, { times: TIMES });
    try {
      const hops = () => web.hits.filter((h) => h.host === "proba.test" && h.path.startsWith("/hop"));
      const refused = await browser.visit("чат", async (tab) => {
        await tab.goto("http://proba.test/");
        await expect.poll(() => hops().length, { timeout: 15_000 }).toBe(200);
        await tab.look();
        return tab.refused;
      });
      expect(refused).toEqual(["localhost:1235"]);
      expect(web.hits.filter((h) => h.host === "localhost")).toEqual([]);
      const text = await browser.visit("чат", async (tab) => {
        await tab.goto("http://proba.test/away");
        return (await tab.read()).lines.join();
      });
      expect(text).toContain("дошли");
    } finally {
      await browser.dispose();
      await hidden.stop();
      await web.stop();
    }
  },
  40_000,
);
