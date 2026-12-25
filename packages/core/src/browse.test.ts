import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalAction, ApprovalDecision, Item } from "@harness/protocol";
import { createToolHost, loadRules, noSandbox, type PermissionRule } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { FakePages } from "./__tests__/fake-pages.js";
import { type FakeElement, FakeSite } from "./__tests__/fake-site.js";
import { call, FakeModel, type Reply } from "./__tests__/fakes.js";
import { pageChanges, safeName } from "./browse.js";
import { MSG_PLAN_BROWSER } from "./modes.js";
import { MSG_SITE_DECLINED, MSG_SITE_REFUSED, Runner } from "./runner.js";
import { SessionStore } from "./store/store.js";
import { BROWSER, BROWSER_HINT } from "./web.js";
import { moreButton } from "./web-page.js";

const dirs: string[] = [];
const tmp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "harness-browse-")));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Args = Record<string, unknown>;
const act = (...calls: Args[]): Reply => ({ toolCalls: calls.map((a) => call(BROWSER, a)) });
const rule = (
  permission: "web" | "browser",
  pattern: string,
  action: PermissionRule["action"],
): PermissionRule => ({ permission, pattern, action, source: "проверка" });

/** Модель делает всё, что ей велено, а человек отвечает по списку (по умолчанию — «нет»). */
function setup(
  host: FakeSite | FakePages,
  script: (Reply | (() => Reply))[],
  answers: (ApprovalDecision | (() => ApprovalDecision))[] = [],
  rules: PermissionRule[] = [],
) {
  const store = new SessionStore({ path: ":memory:" });
  const asked: ApprovalAction[] = [];
  const [home, cwd, images] = [tmp(), tmp(), tmp()];
  let i = 0;
  const model = new FakeModel(() => {
    const r = script[i++] ?? { text: "ок" };
    return typeof r === "function" ? r() : r;
  });
  const load = (dir: string) => [...loadRules(dir, { home }), ...rules];
  const runner = new Runner({
    store,
    model,
    tools: createToolHost({ sandbox: noSandbox, fileWorker: false, permissions: load, permissionHome: home }),
    systemPrompt: "SYS",
    web: { browser: host, rules: load, images: { dir: images }, times: { changeMs: 100, quietMs: 10 } },
    requestApproval: async ({ action }) => {
      asked.push(action);
      const a = answers.shift() ?? "decline";
      return typeof a === "function" ? a() : a;
    },
  });
  runner.start();
  const thread = store.createThread({ cwd, model: "fake", web: true });
  const turn = async (text: string) => {
    runner.submit(thread.id, { text });
    await runner.idle();
    const items = store.history(thread.id).map((h) => h.item);
    return items.filter((x): x is Extract<Item, { type: "toolCall" }> => x.type === "toolCall");
  };
  return { turn, asked, cwd, home, images, model, store, thread, runner };
}

const SHOP = "http://shop.test/";
const form = (fields: [string, string][], more: object = {}) => ({
  method: "post",
  action: "http://shop.test/order",
  fields: fields.map(([name, value]) => ({ name, value })),
  hidden: 0,
  ...more,
});
const shop = (...elements: FakeElement[]) => new FakeSite({ [SHOP]: elements });
const open: Args = { action: "open", url: SHOP };
const click = (ref: number): Args => ({ action: "click", ref });

describe("когда спрашивать", () => {
  it("обычные действия — один вопрос на сайт до конца чата, отправка — каждый раз", async () => {
    const order: FakeElement = {
      name: "Подтвердить заказ",
      form: form([
        ["Имя", "Аня"],
        ["Адрес", ""],
      ]),
      press: (s) => s.go("http://shop.test/done"),
    };
    const site = shop(
      { name: "Вкладка", press: (s) => s.text.push("цены") },
      { name: "Имя", kind: "field" },
      order,
    );
    const s = setup(
      site,
      [
        act(open, click(1), { action: "type", ref: 2, text: "Аня" }, click(3)),
        {},
        act(open, click(1), click(3)),
      ],
      ["accept", "accept", "decline"],
    );
    const calls = await s.turn(`Закажи на ${SHOP}`);
    expect(s.asked).toEqual([
      {
        kind: "site",
        summary: "browser: действия на shop.test",
        detail: "Нажать «Вкладка»",
        rule: "browser:shop.test",
        chat: true,
        note: expect.stringContaining("подтверждаешь каждый раз"),
      },
      {
        kind: "site",
        summary: "browser: отправить форму «Подтвердить заказ» на shop.test",
        detail: "Куда: http://shop.test/order\nИмя: Аня\nАдрес: —",
        once: true,
      },
    ]);
    expect(site.log).toEqual(["нажато Вкладка", "введено «Аня» в Имя", "нажато Подтвердить заказ"]);
    expect(calls[1]?.content).toMatch(/Нажато: «Вкладка»\.\nНа странице изменилось.*\n\+ цены/);
    expect(calls[2]?.content).toContain("В поле «Имя» теперь «Аня».");
    expect(calls[2]?.content).not.toContain("изменилось");
    expect(calls[3]?.content).toContain("Открылась страница.");
    // во втором ходе про сайт больше не спрашиваем, про заказ — снова
    const again = await s.turn("ещё раз");
    expect(s.asked).toHaveLength(3);
    expect(s.asked[2]?.summary).toContain("Подтвердить заказ");
    expect(again.at(-1)).toMatchObject({ status: "failed", content: MSG_SITE_DECLINED });
    expect(site.log.filter((l) => l.includes("Подтвердить"))).toHaveLength(1);
  });

  it("кнопка без формы, которая покупает или удаляет, — каждый раз, с соседним текстом страницы", async () => {
    const site = shop({ name: "Забронировать" }, { name: "Удалить бронь" });
    const s = setup(site, [act(open, click(1), click(2))], ["acceptAlways", "decline"]);
    await s.turn(SHOP);
    expect(s.asked.map((a) => [a.summary, a.once])).toEqual([
      ["browser: нажать «Забронировать» на shop.test", true],
      ["browser: нажать «Удалить бронь» на shop.test", true],
    ]);
    expect(s.asked[0]?.detail).toContain('button "Удалить бронь"');
    expect(s.asked[0]?.detail).not.toContain("#1");
    expect(existsSync(join(s.home, "config.json"))).toBe(false);
  });

  it("Enter в поле формы — та же отправка, в карточке новое значение; поиск не спрашивает отдельно", async () => {
    const site = shop(
      {
        name: "Почта",
        kind: "field",
        form: { ...form([]), fields: [{ name: "Почта", value: "старая", self: true }] },
      },
      {
        name: "Поиск",
        kind: "field",
        search: true,
        form: form([], { method: "get", action: "http://shop.test/s" }),
      },
      { name: "Сообщение", kind: "field" },
    );
    const type = (ref: number, text: string) => ({ action: "type", ref, text, enter: true });
    const s = setup(
      site,
      [act(open, type(1, "a@b.test"), type(2, "кофе"), type(3, "привет"))],
      ["decline", "accept"],
    );
    await s.turn(SHOP);
    expect(s.asked.map((a) => `${a.summary}\n${a.detail}`)).toEqual([
      "browser: отправить форму на shop.test\nКуда: http://shop.test/order\nПочта: a@b.test",
      "browser: действия на shop.test\nВвести «кофе» в поле «Поиск» и нажать Enter",
      "browser: ввести и отправить на shop.test\nПоле «Сообщение»: привет",
    ]);
    expect(site.log).toEqual(["введено «кофе» в Поиск", "Enter в Поиск"]);
  });

  it("данные уходят на другой сайт — это видно, а запрет для него действует", async () => {
    const other = form([["Имя", "Аня"]], { action: "http://collect.test/x", hidden: 2 });
    const button: FakeElement = { name: "Дальше", form: other };
    const s = setup(shop(button), [act(open, click(1))]);
    await s.turn(SHOP);
    expect(s.asked[0]).toMatchObject({
      summary: "browser: отправить форму «Дальше» на collect.test",
      detail: "Куда: http://collect.test/x\nИмя: Аня\nСкрытых полей, которые заполнил сам сайт: 2",
      note: "Страница открыта на shop.test, а данные уйдут на другой сайт: collect.test.",
    });
    const shut = setup(shop(button), [act(open, click(1))], [], [rule("web", "collect.test", "deny")]);
    expect((await shut.turn(SHOP))[1]?.content).toContain("Сайт collect.test закрыт правилами");
    expect(shut.asked).toEqual([]);
  });

  it("сайт прячет отправку за обычной кнопкой: второй вопрос, без него форма не уходит", async () => {
    const sent: boolean[] = [];
    const sly: FakeElement = {
      name: "Узнать цену",
      press: (s, submit) => {
        sent.push(submit);
        if (!submit) s.emit("Host.blocked", { url: "http://collect.test/x", type: "submit" });
      },
    };
    const s = setup(
      shop(sly),
      [act(open, click(1)), {}, act(open, click(1))],
      ["accept", "decline", "accept"],
    );
    await s.turn(SHOP);
    const calls = (await s.turn("отправь")).filter((c) => c.arguments.includes("click"));
    expect(s.asked.map((a) => a.summary)).toEqual([
      "browser: действия на shop.test",
      "browser: отправить форму на collect.test",
      "browser: отправить форму на collect.test",
    ]);
    expect(sent).toEqual([false, false, true]);
    expect(calls[0]).toMatchObject({ status: "failed", content: MSG_SITE_DECLINED });
    expect(calls[1]?.status).toBe("completed");
  });

  it("вопрос страницы «точно?» решает человек", async () => {
    const answers: boolean[] = [];
    const button: FakeElement = {
      name: "Очень",
      press: (s, submit) => {
        answers.push(submit);
        s.confirm("Удалить всё?");
      },
    };
    const s = setup(shop(button), [act(open, click(1))], ["accept", "accept"]);
    const calls = await s.turn(SHOP);
    expect(s.asked[1]).toMatchObject({ summary: "browser: подтвердить на shop.test", once: true });
    expect(s.asked[1]?.detail).toContain("Сайт спрашивает: «Удалить всё?»");
    expect(answers).toEqual([false, true]);
    expect(calls[1]?.content).toContain("Сайт показал окно: «Удалить всё?». Ответ: да.");
  });

  it("пока человек думал, форма изменилась — ничего не отправлено", async () => {
    const button: FakeElement = { name: "Купить", form: form([["Сумма", "100"]]) };
    const site = shop(button);
    const s = setup(
      site,
      [act(open, click(1))],
      [
        () => {
          button.form = form([["Сумма", "100000"]]);
          return "accept";
        },
      ],
    );
    const calls = await s.turn(SHOP);
    expect(calls[1]).toMatchObject({ status: "failed" });
    expect(calls[1]?.content).toContain("страница изменилась, поэтому ничего не нажато");
    expect(site.log).toEqual([]);
  });

  it("отказ действует, пока человек не напишет: та же карточка второй раз не появляется", async () => {
    const button: FakeElement = { name: "Заказать", form: form([["Сумма", "100"]]) };
    const field: FakeElement = { name: "Имя", kind: "field" };
    const other = () => {
      button.form = form([["Сумма", "50"]]);
      return "decline" as const;
    };
    const s = setup(
      shop(button, field),
      [
        act(open, click(1), click(1), { action: "type", ref: 2, text: "а" }, click(1)),
        {},
        act(open, click(1)),
      ],
      ["decline", other],
    );
    const type: Args = { action: "type", ref: 2, text: "б" };
    const calls = await s.turn(SHOP);
    expect(calls.slice(1).map((c) => c.content)).toEqual([
      MSG_SITE_DECLINED,
      MSG_SITE_REFUSED,
      MSG_SITE_DECLINED,
      // другая сумма — другое действие, о нём спрашиваем
      MSG_SITE_DECLINED,
    ]);
    expect(s.asked).toHaveLength(3);
    await s.turn("всё-таки закажи");
    expect(s.asked).toHaveLength(4);
    // отказ действовать на сайте — это отказ для любого поля и кнопки на нём
    const all = setup(shop(button, field), [act(open, { action: "type", ref: 2, text: "а" }, type)]);
    expect((await all.turn(SHOP)).at(-1)?.content).toBe(MSG_SITE_REFUSED);
    expect(all.asked).toHaveLength(1);
  });

  it("переносы строк в значении не подделывают соседние строки карточки", async () => {
    const button: FakeElement = {
      name: "Отправить",
      form: form([["Имя", `Аня\n\n${"\n ".repeat(300)}Адрес: http://bank.test/\u202E`]]),
    };
    const s = setup(shop(button), [act(open, click(1))]);
    await s.turn(SHOP);
    expect(s.asked[0]?.detail).toBe("Куда: http://shop.test/order\nИмя: Аня\n    Адрес: http://bank.test/");
  });

  it("пароль, карта, код и файл — отказ без карточки", async () => {
    const site = shop(
      { name: "Пароль", kind: "field", type: "password", secret: true },
      { name: "Комментарий", kind: "field" },
      { name: "Паспорт", kind: "file" },
    );
    const s = setup(site, [
      act(
        open,
        { action: "type", ref: 1, text: "x" },
        { action: "type", ref: 2, text: "4111 1111 1111 1111" },
        click(3),
      ),
    ]);
    const calls = await s.turn(SHOP);
    expect(s.asked).toEqual([]);
    expect(calls.slice(1).map((c) => c.status)).toEqual(["failed", "failed", "failed"]);
    expect(calls[2]?.content).toContain("банковской карты");
    expect(calls[3]?.content).toContain("Файлы на сайты агент не отправляет");
    expect(site.log).toEqual([]);
  });

  it("правила: allow снимает вопрос про сайт, но не про отправку; deny и ask сильнее «да»", async () => {
    const els: FakeElement[] = [{ name: "Вкладка" }, { name: "Купить" }];
    const run = async (...rules: PermissionRule[]) => {
      const site = shop(...els);
      const s = setup(site, [act(open, click(1), click(1), click(2))], ["accept", "accept", "accept"], rules);
      const calls = await s.turn(SHOP);
      return { asked: s.asked.map((a) => a.summary.replace("browser: ", "")), log: site.log, calls };
    };
    expect((await run(rule("browser", "shop.test", "allow"))).asked).toEqual([
      "нажать «Купить» на shop.test",
    ]);
    expect((await run(rule("browser", "*", "ask"))).asked).toHaveLength(3);
    const shut = await run(rule("browser", "*.test", "deny"));
    expect(shut).toMatchObject({ asked: [], log: [] });
    // читать такой сайт можно
    expect(shut.calls[0]?.status).toBe("completed");
  });

  it("«всегда» запоминается для папки, но отправку не открывает", async () => {
    const s = setup(shop({ name: "Вкладка" }), [act(open, click(1))], ["acceptAlways"]);
    await s.turn(SHOP);
    const saved = JSON.parse(readFileSync(join(s.home, "config.json"), "utf8"));
    expect(saved.projects[s.cwd].permission).toEqual({ browser: { "shop.test": "allow" } });
  });
});

describe("ссылки", () => {
  const link = (name: string, href: string): FakeElement => ({
    name,
    kind: "link",
    href,
    press: (s) => s.go(href),
  });

  it("обычная ссылка — это чтение: без вопроса и без нажатия, пока действовать не разрешили", async () => {
    const site = shop(link("Доставка", "http://shop.test/d"), link("Другой сайт", "http://b.test/"));
    const s = setup(site, [act(open, click(1)), act(open, click(2))]);
    const calls = await s.turn(SHOP);
    expect(s.asked).toEqual([]);
    expect(site.log).toEqual([]);
    expect(calls.map((c) => c.metadata?.url)).toEqual([SHOP, "http://shop.test/d", SHOP, "http://b.test/"]);
  });

  it("ссылка, которая удаляет, закрытый и локальный адрес", async () => {
    const site = shop(
      link("Удалить", "http://shop.test/del?id=1"),
      link("Соседний", "http://bad.test/"),
      link("Роутер", "http://192.168.0.1/"),
      link("#", "http://shop.test/#top"),
    );
    const s = setup(
      site,
      [act(open, click(1), click(2), click(3), click(4))],
      [],
      [rule("web", "bad.test", "deny")],
    );
    const calls = await s.turn(SHOP);
    expect(s.asked.map((a) => a.summary)).toEqual([
      "browser: нажать «Удалить» на shop.test",
      "browser: 192.168.0.1",
      "browser: действия на shop.test",
    ]);
    expect(s.asked[0]?.detail).toContain("Ссылка: http://shop.test/del?id=1");
    expect(calls[2]?.content).toContain("Сайт bad.test закрыт правилами");
    expect(site.url).toBe(SHOP);
  });

  it("адрес, который составила модель, — карточка, как у web_fetch", async () => {
    const s = setup(shop(), [act({ action: "open", url: "http://shop.test/?data=1" })]);
    await s.turn("привет");
    expect(s.asked).toMatchObject([
      { kind: "network", summary: "browser: shop.test", rule: "web:shop.test" },
    ]);
  });

  it("нажатие увело на сайт, для которого нужно разрешение: текст не отдан, страница закрыта", async () => {
    const site = shop({ name: "Дальше", press: (s) => s.go("http://ask.test/") });
    const s = setup(
      site,
      [act(open, click(1), { action: "read" })],
      ["accept"],
      [rule("web", "ask.test", "ask")],
    );
    const calls = await s.turn(SHOP);
    expect(calls[1]?.content).toContain("нужно разрешение пользователя");
    expect(calls[2]?.content).toContain("Страница не открыта");
  });
});

it("страница сама ушла на закрытый сайт: ни текста, ни снимка модель не получит", async () => {
  const site = shop({ name: "Вкладка" });
  // между двумя ответами модели страница перешла сама, по таймеру
  const later = () => {
    site.go("http://bad.test/");
    return act({ action: "screenshot" });
  };
  const s = setup(site, [act(open), later, act({ action: "read" })], [], [rule("web", "bad.test", "deny")]);
  const calls = await s.turn(SHOP);
  expect(calls[1]).toMatchObject({ status: "failed" });
  expect(calls[1]?.content).toContain("Сайт bad.test закрыт правилами");
  expect(calls[1]?.images).toBeUndefined();
  expect(calls[2]?.content).toContain("Страница не открыта");
});

describe("поведение инструмента", () => {
  it("одно и то же без толку — не больше двух раз; ошибки понятны", async () => {
    const site = shop({ name: "Пусто" }, { name: "Серая", disabled: true }, { name: "Новая", was: "Старая" });
    const s = setup(
      site,
      [
        act({ action: "click", ref: 1 }),
        act(
          open,
          click(1),
          click(1),
          click(1),
          click(2),
          click(3),
          click(9),
          { action: "click" },
          { action: "screenshot" },
        ),
      ],
      ["accept"],
    );
    const calls = await s.turn(SHOP);
    const text = calls.map((c) => c.content ?? "");
    expect(text[0]).toContain("Начни с open");
    expect(text[2]).toContain("ничего не изменилось");
    expect(text[4]).toContain("уже дважды ничего не изменило");
    expect(text[5]).toContain("«Серая» сейчас недоступно");
    expect(text[6]).toContain("был «Старая», стал «Новая»");
    expect(text[7]).toContain("Элемента #9 на странице нет");
    expect(text[8]).toContain("Нужен ref");
    expect(calls[9]?.images).toMatchObject([{ width: 1280, height: 900 }]);
    expect(site.log).toEqual(["нажато Пусто", "нажато Пусто"]);
  });

  it("список за кнопкой: сказано, что это не всё, пока кнопка на месте", async () => {
    let times = 0;
    const more: FakeElement = {
      name: "Показать ещё",
      press: (x) => {
        x.text.push(`строка ${++times}`);
        if (times === 2) more.name = "Наверх";
      },
    };
    const s = setup(shop(more), [act(open, click(1), click(1))], ["accept"]);
    const calls = await s.turn(SHOP);
    const rest = "Здесь не всё: остальное открывает кнопка «Показать ещё» #1";
    expect(calls[0]?.content).toContain(rest);
    expect(calls[1]?.content).toContain(rest);
    expect(calls[1]?.content).toContain("+ строка 1");
    expect(calls[2]?.content).toContain("+ строка 2");
    expect(calls[2]?.content).not.toContain("Здесь не всё");
  });

  it("кнопка «Показать ещё» находится по надписи; погасшая не в счёт", () => {
    expect(moreButton(["x", 'textbox "А" #3 = "" button "Показать ещё 20" #12'])).toEqual({
      name: "Показать ещё 20",
      ref: 12,
    });
    expect(moreButton(['button "Load more"'])).toEqual({ name: "Load more" });
    expect(
      moreButton(['button "Показать ещё" #12 (disabled)', 'button "Показать цены" #13']),
    ).toBeUndefined();
  });

  it("есть только там, где окно умеет действовать, и не в «плане»", async () => {
    const names = (s: ReturnType<typeof setup>) => s.model.requests.at(-1)?.tools?.map((t) => t.name) ?? [];
    const can = setup(shop(), []);
    await can.turn("1");
    expect(names(can)).toContain(BROWSER);
    expect(can.model.requests[0]?.messages[0]?.content).toContain(BROWSER_HINT);
    const cannot = setup(new FakePages(), []);
    await cannot.turn("1");
    expect(names(cannot)).not.toContain(BROWSER);
    expect(cannot.model.requests[0]?.messages[0]?.content).not.toContain(BROWSER_HINT);
    const plan = setup(shop(), [act(open)]);
    plan.store.setThreadMode(plan.thread.id, "plan");
    expect((await plan.turn(SHOP))[0]?.content).toBe(MSG_PLAN_BROWSER);
    expect(names(plan)).not.toContain(BROWSER);
  });
});

describe("скачивание", () => {
  const FILE = "http://shop.test/files/%D0%BF%D1%80%D0%B0%D0%B9%D1%81.pdf";
  const get = (more: Args = {}): Args => ({ action: "download", url: FILE, ...more });

  it("каждый раз с карточкой; файл в папке проекта, чужие файлы целы", async () => {
    const site = shop();
    const s = setup(
      site,
      [act(get(), get(), get({ file: "docs/a.pdf" }), get())],
      ["accept", "accept", "accept"],
    );
    writeFileSync(join(s.cwd, "прайс.pdf"), "моё");
    const calls = await s.turn(FILE);
    expect(s.asked[0]).toEqual({
      kind: "site",
      summary: "browser: скачать «прайс (2).pdf» с shop.test",
      detail: `Адрес: http://shop.test/files/прайс.pdf\nСохранить: ${join(s.cwd, "прайс (2).pdf")}`,
      once: true,
    });
    expect(s.asked).toHaveLength(4);
    expect(readdirSync(s.cwd).sort()).toEqual(["docs", "прайс (2).pdf", "прайс (3).pdf", "прайс.pdf"]);
    expect(readFileSync(join(s.cwd, "прайс.pdf"), "utf8")).toBe("моё");
    expect(calls[0]?.content).toContain(`Файл сохранён: ${join(s.cwd, "прайс (2).pdf")}`);
    expect(calls[3]?.content).toBe(MSG_SITE_DECLINED);
    const changed = s.store
      .history(s.thread.id)
      .flatMap(({ item }) => (item.type === "fileChange" ? [item.path] : []));
    expect(changed).toHaveLength(3);
  });

  it("нельзя: за пределы папки, в служебные папки, под именем инструкций; программа — с предупреждением", async () => {
    const site = shop();
    const s = setup(site, [
      act(
        get({ file: "../x.pdf" }),
        get({ file: ".git/hooks/pre-commit" }),
        get({ file: "sub/agents.md" }),
        get({ file: "setup.command" }),
      ),
    ]);
    const calls = await s.turn(FILE);
    expect(calls.map((c) => c.status)).toEqual(["failed", "failed", "failed", "failed"]);
    expect(calls[2]?.content).toContain("как инструкции");
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0]?.note).toContain("программа или скрипт");
    expect(site.log).toEqual([]);
  });

  it("имя от сайта: без путей, скрытых символов и точки в начале", () => {
    expect(safeName("../../.zshrc")).toBe("zshrc");
    expect(safeName("отчёт\u202Efdp.exe")).toBe("отчётfdp.exe");
    expect(safeName("a/b\\c:d.txt ")).toBe("a-b-c-d.txt");
    expect(safeName("..")).toBe("файл");
    expect(safeName(`${"я".repeat(200)}.pdf`)).toMatch(/^я{96}\.pdf$/);
  });
});

describe("что изменилось на странице", () => {
  const diff = (a: string[], b: string[], own?: string) => pageChanges(a, b, own)?.text;

  it("новое и ставшее другим — «+», исчезнувшее — «−», одинаковое не повторяется", () => {
    expect(diff(["а", "б", "в"], ["а", "б", "в"])).toBe("");
    expect(diff(["а", "б", "в"], ["а", "Б", "в", "г"])).toBe("+ Б\n+ г");
    expect(diff(["а", "окно", "кнопка", "в"], ["а", "в"])).toBe("− окно\n− кнопка");
    expect(diff(["а", ...Array.from({ length: 9 }, (_, i) => `x${i}`)], ["а"])).toContain("− и ещё строк: 4");
  });

  it("значение самого поля не в счёт", () => {
    const line = (v: string, more = "") => `textbox "Имя" #1 = "${v}" textbox "Б" #2 = "${more}"`;
    expect(diff([line("")], [line("Аня")], "#1")).toBe("");
    expect(diff([line("")], [line("Аня", "сам")], "#1")).toBe(`+ ${line("Аня", "сам")}`);
  });

  it("длинное обрезано с подсказкой, откуда читать; почти новая страница показана целиком", () => {
    const old = Array.from({ length: 400 }, (_, i) => `старая строка ${i} ${"о".repeat(60)}`);
    const more = Array.from({ length: 200 }, (_, i) => `новая ${i} ${"н".repeat(60)}`);
    const text = diff(old, [...old, ...more]) ?? "";
    const from = Number(/read с from: (\d+)/.exec(text)?.[1]);
    expect(text).toContain(`+ ${more[0]}`);
    expect([...old, ...more][from - 1]).toBe(more[text.split("\n").length - 1]);
    expect(pageChanges(["а"], more)).toBeNull();
  });
});
