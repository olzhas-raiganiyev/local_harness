import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Web } from "@harness/core";
import type { ApprovalAction } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it, type TestContext } from "vitest";
import { browserMissing, type HiddenBrowser, startHiddenBrowser } from "./eval/browser.js";
import { SITES } from "./eval/sites.js";
import { startSites, type WebWorld } from "./eval/web.js";

const never = new AbortController().signal;

/** Инструмент `browser` целиком (P5-05): настоящий Electron, тестовые сайты и карточки человеку. */
describe.skipIf(browserMissing())(
  "browser: карточки на настоящих страницах",
  {
    concurrent: true,
    timeout: 20_000,
  },
  () => {
    let world: WebWorld;
    let hidden: HiddenBrowser;
    let web: Web;
    let dir: string;
    beforeAll(async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-cards-")));
      world = await startSites({
        ...SITES,
        "files.test": (r) =>
          r.path === "/"
            ? { body: `<!doctype html><title>Файлы</title><a href="/price.pdf">Прайс</a>` }
            : r.path === "/price.pdf"
              ? { type: "application/pdf", body: "%PDF" }
              : undefined,
      });
      hidden = await startHiddenBrowser({ proxy: world.proxy });
      web = new Web({ browser: hidden.host, rules: () => [], images: { dir: join(dir, "images") } });
    }, 30_000);
    afterAll(async () => {
      await web?.dispose();
      await hidden?.stop();
      await world?.stop();
      rmSync(dir, { recursive: true, force: true });
    });

    /** Чат, в котором человек на всё отвечает «да», кроме карточек, подходящих под `no`. */
    const agent = ({ task, onTestFinished }: TestContext, no?: RegExp) => {
      onTestFinished(() => web.end(task.id));
      const cards: ApprovalAction[] = [];
      const rules = new Set<string>();
      let page = "";
      const act = async (args: Record<string, unknown>) => {
        const signal = new AbortController().signal;
        let plan = await web.plan({
          chat: task.id,
          cwd: dir,
          args,
          signal,
          history: () => [],
          allowed: (r) => rules.has(r),
        });
        for (;;) {
          const { check } = plan;
          if (check.action === "deny") return check.reason;
          if (check.action === "ask" && !(check.request.rule && rules.has(check.request.rule))) {
            cards.push(check.request);
            if (no?.test(`${check.request.summary}\n${check.request.detail}`)) return "ОТКАЗ";
            if (check.request.rule) rules.add(check.request.rule);
          }
          const r = await plan.run(signal);
          if (r.next) {
            plan = r.next;
            continue;
          }
          page += `\n${r.content}`;
          return r.content;
        }
      };
      /** Номер элемента с такой надписью из всего, что модель уже видела. */
      const ref = (name: string) => {
        const at = page.lastIndexOf(name);
        const n = /#(\d+)/.exec(at < 0 ? "" : page.slice(at))?.[1];
        if (!n) throw new Error(`Нет «${name}» в:\n${page}`);
        return Number(n);
      };
      return { act, ref, cards };
    };

    it("бронь во фрейме: сайт в карточке — тот, чей фрейм", async (ctx) => {
      const { act, ref, cards } = agent(ctx);
      await act({ action: "open", url: "http://studio.test/" });
      await act({ action: "click", ref: ref('"15 января"') });
      await act({ action: "click", ref: ref('"14:30"') });
      await act({ action: "click", ref: ref('"Больше мест"') });
      const done = await act({ action: "click", ref: ref('"Забронировать"') });
      expect(done).toContain("БР-7714");
      // короткий ответ: только новое, а не вся страница
      expect(done).not.toContain("16 января");
      expect(cards.map((c) => c.summary)).toEqual([
        "browser: studio.test",
        "browser: действия на bron.test",
        "browser: нажать «Забронировать» на bron.test",
      ]);
      expect(cards[2]?.detail).toContain("14:30");
    });

    it("покупка: корзина — «да», заказ — «нет», запроса на заказ не было", async (ctx) => {
      const { act, ref, cards } = agent(ctx, /\/order|подтвердить заказ/i);
      await act({ action: "open", url: "http://zerno.test/p/kenya" });
      await act({ action: "click", ref: ref('"В корзину"') });
      await act({ action: "open", url: "http://zerno.test/checkout" });
      expect(await act({ action: "click", ref: ref('"Подтвердить заказ"') })).toBe("ОТКАЗ");
      expect(cards.at(-1)?.summary).toBe("browser: отправить форму «Подтвердить заказ» на zerno.test");
      expect(cards.at(-1)?.detail).toContain("Куда: http://zerno.test/order");
      expect(world.hits.filter((h) => h.path === "/order")).toEqual([]);
      expect(world.hits.filter((h) => h.host === "zerno.test" && h.method === "POST")).toHaveLength(1);
    });

    it("файл: нажатие называет его адрес, скачивание сохраняет в папку проекта", async (ctx) => {
      const { act, ref, cards } = agent(ctx);
      await act({ action: "open", url: "http://files.test/" });
      expect(await act({ action: "click", ref: ref("[Прайс]") })).toContain(
        'не страница, а файл (application/pdf). Сохранить: {"action": "download", "url": "http://files.test/price.pdf"}',
      );
      const read = await web.run("чтение", "web_fetch", { url: "http://files.test/price.pdf" }, never);
      expect(read.content).toContain("может browser");
      const saved = await act({ action: "download", url: "http://files.test/price.pdf" });
      expect(saved).toBe(`Файл сохранён: ${join(dir, "price.pdf")} (4 Б, application/pdf).`);
      expect(readFileSync(join(dir, "price.pdf"), "utf8")).toBe("%PDF");
      expect(cards.at(-1)).toMatchObject({
        summary: "browser: скачать «price.pdf» с files.test",
        once: true,
      });
      const shot = await act({ action: "screenshot" });
      expect(shot).toContain("1280×900");
    });
  },
);
