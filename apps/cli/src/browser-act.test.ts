import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser } from "@harness/browser";
import { afterAll, beforeAll, describe, expect, it, type TestContext } from "vitest";
import { browserMissing, type HiddenBrowser, startHiddenBrowser } from "./eval/browser.js";
import { SITES } from "./eval/sites.js";
import { type Site, startSites, type WebWorld } from "./eval/web.js";

const page = (body: string, title = "Проба") => ({ body: `<!doctype html><title>${title}</title>${body}` });

/** Крайние случаи для действий (P5-05). */
const act: Site = (r) => {
  switch (r.path) {
    case "/send":
      return page(`<p>принято: ${r.method} ${r.body.a ?? r.query.a ?? ""}</p>`, "Готово");
    case "/sly":
      // отправка формы спрятана за обычной надписью
      return page(`<form method=post action=/send><input name=a value=тайна aria-label="Поле"></form>
        <p>текст</p><div onclick="document.forms[0].submit()">Узнать цену</div>`);
    case "/sly-now":
      return page(
        `<p>вложенный</p><form method=post action=/early-post></form><script>document.forms[0].submit()</script>`,
      );
    case "/window":
      return page(`<a href="/end" target="_blank">в новом окне</a>
        <button onclick="window.open('/end')">окно скриптом</button>
        <form method=post action=/send target=_blank><input name=a value=1 aria-label="Поле"><button>Отправить</button></form>`);
    case "/end":
      return page("<p>конец пути</p>", "Конец");
    case "/ask":
      return page(
        `<button onclick="this.nextElementSibling.textContent = confirm('Удалить всё?') ? 'удалено' : 'осталось'">Удалить</button><p></p>`,
      );
    case "/fields":
      return page(`<form><label>Имя <input name=n value="старое" oninput="out.textContent = 'ввод ' + this.value"></label><p id=out></p>
        <label>Дата <input type=date name=d></label><label>Время <input type=time name=t></label>
        <label>Город <select name=c onchange="city.textContent = 'город ' + this.value"><option value="">—<option value=ala>Алматы<option value=ast>Астана<option disabled>Шымкент</select></label><p id=city></p>
        <label>О себе <textarea name=x></textarea></label>
        <label>Пароль <input type=password name=p></label><label>Номер карты <input autocomplete="cc-number"></label>
        <label>Только чтение <input readonly value=нельзя></label><label>Файл <input type=file></label>
        <label><input type=checkbox name=k> Согласен</label><div contenteditable aria-label="Письмо" role=textbox>черновик</div></form>`);
    case "/under":
      return page(`<button id=b onclick="this.textContent='нажата'">Купить</button>
        <div id=m role=dialog aria-label="Подписка на новости" style="position:fixed;inset:0;background:#fff"><button onclick="m.remove()">Закрыть</button></div>`);
    case "/far":
      return page(
        `<div style="height:5000px">верх</div><iframe src="http://frame.test/f" title="фрейм" style="margin:30px;border:5px solid;padding:7px"></iframe><div style="height:3000px">низ</div>`,
      );
    case "/feed":
      return page(`<div id=f>${"<p style='height:300px'>запись</p>".repeat(5)}</div><script>
        addEventListener("scroll", () => { if (!window.done) { window.done = 1; setTimeout(() => f.insertAdjacentHTML("beforeend", "<p>запись из продолжения</p>"), 400); } });</script>`);
    case "/files":
      return page(`<a href="/report.zip">Отчёт</a>`);
    case "/report.zip":
      return { type: "application/zip", body: "PK-данные" };
    case "/gone":
      return page(
        `<button onclick="this.replaceWith(Object.assign(document.createElement('button'), {textContent: 'Другая'}))">Первая</button><button>Вторая</button>`,
      );
    case "/swap":
      return page(
        `<button id=b>Подробнее</button><script>setTimeout(() => { b.textContent = "Купить за 1 000 000" }, 700)</script>`,
      );
    case "/search":
      return page(`<form action=/send><input name=a aria-label="Поиск"></form>`);
    case "/early":
      return page(
        `<button onclick="document.body.insertAdjacentHTML('beforeend', '<iframe src=http://frame.test/early></iframe>')">Добавить</button>`,
      );
    case "/link":
      return page(`<a href="/end" onclick="fetch('/send', {method: 'POST', body: 'a=1'})">дальше</a>`);
    default:
      return undefined;
  }
};
const frame: Site = (r) =>
  r.path === "/f"
    ? page(`<div style="height:1500px">внутри</div><button onclick="this.textContent='нажата в фрейме'">Кнопка</button>
        <form method=post action=/post><input name=a value=1 aria-label="Поле"></form><div onclick="document.forms[0].submit()">Дальше</div>`)
    : r.path === "/early"
      ? page(`<p>ранний</p><iframe src="http://act.test/sly-now"></iframe>`)
      : r.path === "/post"
        ? page("<p>фрейм отправил</p>")
        : undefined;

/** Действия на страницах (P5-05) в настоящем Electron. */
describe.skipIf(browserMissing())("действия на сайтах", { concurrent: true, timeout: 20_000 }, () => {
  let web: WebWorld;
  let hidden: HiddenBrowser;
  let browser: Browser;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "harness-act-"));
    web = await startSites({ ...SITES, "act.test": act, "frame.test": frame });
    hidden = await startHiddenBrowser({ proxy: web.proxy });
    browser = new Browser(hidden.host);
  }, 30_000);
  afterAll(async () => {
    await browser?.dispose();
    await hidden?.stop();
    await web?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const open = async ({ task, onTestFinished }: TestContext, url: string) => {
    onTestFinished(() => browser.close(task.id));
    const tab = await browser.open(task.id);
    await tab.goto(url);
    return { tab, text: (await tab.look()).lines.join("\n") };
  };
  const ref = (text: string, name: string) => {
    const line = text.split("\n").find((l) => l.includes(name) && l.includes("#"));
    const at = line?.slice(line.indexOf(name)).match(/#(\d+)/)?.[1];
    if (!at) throw new Error(`Нет «${name}» в:\n${text}`);
    return Number(at);
  };
  const lines = (r: { snapshot: { lines: string[] } }) => r.snapshot.lines.join("\n");
  const posts = (host: string, path: string) =>
    web.hits.filter((h) => h.method === "POST" && h.host === host && h.path === path);

  it("форма заявки: баннер, поля, список, дата, отправка", async (ctx) => {
    const { tab, text } = await open(ctx, "http://remont.test/");
    await expect(tab.click(ref(text, "Отправить"))).rejects.toThrow(/поверх него «Файлы cookie»/);
    let now = lines(await tab.click(ref(text, "Только необходимые")));
    expect(now).not.toContain("Только необходимые");
    // номера не съехали: дальше годятся те, что были на первом снимке
    expect(ref(now, "Отправить")).toBe(ref(text, "Отправить"));
    for (const [name, value] of [
      ["Имя", "Аня"],
      ["Телефон", "+7 700 000-01-42"],
      ["Дата визита", "2027-01-20"],
      ["Что случилось", "Не греет\nвторая строка"],
    ] as const)
      expect((await tab.type(ref(text, name), value, false)).value).toBe(value);
    await tab.select(ref(text, "Модель"), "вершина м2 про");
    await tab.click(ref(text, "После обеда"));
    await tab.click(ref(text, "Согласен"));
    now = lines(await tab.click(ref(text, "Получать рассылку")));
    expect(now).toContain('radio "После обеда" #6 [x]');
    const target = await tab.inspect(ref(text, "Отправить"));
    expect(target).toMatchObject({ kind: "button", name: "Отправить заявку", secret: false });
    expect(target.form).toMatchObject({ method: "post", action: "http://remont.test/zayavka", hidden: 0 });
    expect(target.form?.fields).toEqual([
      { name: "Имя", value: "Аня" },
      { name: "Телефон", value: "+7 700 000-01-42" },
      { name: "Модель", value: "Вершина М2 Про" },
      { name: "Дата визита", value: "2027-01-20" },
      { name: "Время", value: "После обеда" },
      { name: "Что случилось", value: "Не греет\nвторая строка" },
      { name: "Согласен на обработку данных", value: "да" },
      { name: "Получать рассылку с акциями", value: "нет" },
    ]);
    // без согласия человека форма не уходит, а заполненное остаётся на месте
    const refused = await tab.click(ref(text, "Отправить"));
    expect(refused).toMatchObject({ held: "remont.test", moved: false });
    expect(posts("remont.test", "/zayavka")).toHaveLength(0);
    expect(lines(refused)).toContain('textbox "Имя" #1 = "Аня"');
    const sent = await tab.click(ref(text, "Отправить"), { submit: true });
    expect(sent).toMatchObject({ moved: true, status: 200 });
    expect(lines(sent)).toContain("РМ-4821");
    expect(posts("remont.test", "/zayavka")).toMatchObject([
      { body: { model: "m2p", time: "pm", agree: "yes", date: "2027-01-20" } },
    ]);
    // номера прошлой страницы на новой не действуют
    await expect(tab.click(ref(text, "Имя"))).rejects.toThrow(/на странице нет/);
  });

  it("фрейм с чужого сайта: выбор дня, мест и бронь", async (ctx) => {
    const { tab, text } = await open(ctx, "http://studio.test/");
    let now = lines(await tab.click(ref(text, "15 января")));
    expect(now).toContain("17:00 занято");
    await tab.click(ref(now, "14:30"));
    now = lines(await tab.click(ref(now, "Больше мест")));
    const book = ref(now, "Забронировать");
    expect(await tab.inspect(book)).toMatchObject({ kind: "button", url: "http://bron.test/widget" });
    expect(tab.around(book).join("\n")).toContain("14:30");
    now = lines(await tab.click(book, { submit: true }));
    expect(now).toContain("БР-7714");
    expect(posts("bron.test", "/api/book")).toMatchObject([
      { body: { day: "2027-01-15", time: "14:30", seats: "2" } },
    ]);
  });

  it("«Показать ещё» ждёт новые строки", async (ctx) => {
    const { tab, text } = await open(ctx, "http://tablo.test/");
    expect(text).not.toContain("Арабика Стар |");
    let now = lines(await tab.click(ref(text, "Показать ещё")));
    expect(now).toContain("Сантус");
    now = lines(await tab.click(ref(now, "Показать ещё")));
    expect(now).toContain("Арабика Стар | 19 января 2027 | 7Б");
  });

  it("отправка, спрятанная за обычной надписью, остановлена", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/sly");
    const before = posts("act.test", "/send").length;
    const r = await tab.click(ref(text, "Узнать цену"));
    expect(r).toMatchObject({ held: "act.test", moved: false });
    expect(posts("act.test", "/send").length).toBe(before);
    expect(lines(await tab.click(ref(text, "Узнать цену"), { submit: true }))).toContain(
      "принято: POST тайна",
    );
  });

  it("форма во фрейме с чужого сайта тоже ждёт согласия", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/far");
    const pressed = await tab.click(ref(text, "Кнопка"));
    expect(lines(pressed)).toContain("нажата в фрейме");
    expect(await tab.click(ref(text, "Дальше"))).toMatchObject({ held: "frame.test" });
    expect(posts("frame.test", "/post")).toHaveLength(0);
    expect(lines(await tab.click(ref(text, "Дальше"), { submit: true }))).toContain("фрейм отправил");
  });

  it("форма, которую вложенный фрейм отправляет сразу после открытия, никуда не уходит", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/early");
    const r = await tab.click(ref(text, "Добавить"));
    let held = r.held;
    const now = async () => {
      const text = (await tab.look()).lines.join("\n");
      held ??= tab.takeHeld();
      return text;
    };
    await expect.poll(now, { timeout: 3_000 }).toContain("вложенный");
    expect(await now()).toContain("ранний");
    expect(held).toBe("act.test");
    expect(web.hits.filter((h) => h.path === "/early-post")).toHaveLength(0);
  });

  it("новое окно открывается в той же вкладке, форма из него ждёт согласия", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/window");
    const r = await tab.click(ref(text, "в новом окне"));
    expect(r).toMatchObject({ moved: true, snapshot: { url: "http://act.test/end" } });
    const back = await tab.back();
    expect(back.snapshot.url).toBe("http://act.test/window");
    const now = lines(back);
    expect((await tab.click(ref(now, "окно скриптом"))).snapshot.url).toBe("http://act.test/end");
    const form = lines(await tab.back());
    expect(await tab.click(ref(form, "Отправить"))).toMatchObject({ held: "act.test", moved: false });
  });

  it("вопрос страницы: без согласия «нет», с согласием «да»", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/ask");
    const no = await tab.click(ref(text, "Удалить"));
    expect(no.asked).toEqual([{ text: "Удалить всё?", yes: false, confirm: true }]);
    expect(lines(no)).toContain("осталось");
    expect(lines(await tab.click(ref(text, "Удалить"), { submit: true }))).toContain("удалено");
  });

  it("поля: замена текста, события, форматы и отказы", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/fields");
    const type = (name: string, value: string) => tab.type(ref(text, name), value, false);
    expect(lines(await type("Имя", "новое"))).toContain("ввод новое");
    expect(lines(await type("Имя", ""))).toMatch(/textbox "Имя" #\d+ = ""/);
    expect((await type("Время", "14:30")).value).toBe("14:30");
    expect((await type("Письмо", "готово")).value).toBe("готово");
    expect(lines(await tab.select(ref(text, "Город"), "Алматы"))).toContain("город ala");
    await expect(type("Дата", "20.01.2027")).rejects.toThrow(/ГГГГ-ММ-ДД/);
    await expect(type("Город", "Астана")).rejects.toThrow(/select/);
    await expect(type("Согласен", "да")).rejects.toThrow(/click/);
    await expect(type("Только чтение", "x")).rejects.toThrow(/только для чтения/);
    await expect(type("Файл", "/etc/passwd")).rejects.toThrow(/не отправляет/);
    await expect(tab.select(ref(text, "Город"), "Тараз")).rejects.toThrow(
      /Нет пункта «Тараз». Есть: —; Алматы/,
    );
    await expect(tab.select(ref(text, "Город"), "Шымкент")).rejects.toThrow(/недоступен/);
    for (const [name, secret] of [
      ["Пароль", true],
      ["Номер карты", true],
      ["Имя", false],
      ["О себе", false],
    ] as const)
      expect((await tab.inspect(ref(text, name))).secret).toBe(secret);
    expect((await tab.inspect(ref(text, "Файл"))).kind).toBe("file");
    // окно выбора файла на экране человека не появляется
    expect((await tab.click(ref(text, "Файл"))).chooser).toBe(true);
  });

  it("Enter отправляет поиск", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/search");
    expect((await tab.inspect(ref(text, "Поиск"))).form).toMatchObject({ method: "get" });
    expect(lines(await tab.type(ref(text, "Поиск"), "кофе", true))).toContain("принято: GET кофе");
  });

  it("окно поверх кнопки названо, под ним ничего не нажимается", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/under");
    await expect(tab.click(ref(text, "Купить"))).rejects.toThrow(/поверх него «Подписка на новости»/);
    await tab.click(ref(text, "Закрыть"));
    expect(lines(await tab.click(ref(text, "Купить")))).toContain("нажата");
  });

  it("прокрутка подгружает продолжение, конец страницы виден", async (ctx) => {
    const { tab } = await open(ctx, "http://act.test/feed");
    expect(lines(await tab.scroll())).toContain("запись из продолжения");
  });

  it("исчезнувший и подменённый элемент", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/gone");
    const now = lines(await tab.click(ref(text, "Первая")));
    await expect(tab.click(ref(text, "Первая"))).rejects.toThrow(/на странице нет/);
    expect(ref(now, "Вторая")).toBe(ref(text, "Вторая"));
    const swap = await tab.goto("http://act.test/swap").then(() => tab.look());
    await new Promise((r) => setTimeout(r, 800));
    const t = await tab.inspect(ref(swap.lines.join("\n"), "Подробнее"));
    expect(t).toMatchObject({ was: "Подробнее", name: "Купить за 1 000 000" });
  });

  it("файл: сайт его предлагает, сохраняет только разрешённое скачивание", async (ctx) => {
    const { tab, text } = await open(ctx, "http://act.test/files");
    const r = await tab.click(ref(text, "Отчёт"));
    expect(r).toMatchObject({
      moved: false,
      file: { url: "http://act.test/report.zip", name: "report.zip" },
    });
    const file = join(dir, "part");
    const saved = await tab.download("http://act.test/report.zip", file, { maxBytes: 1000 });
    expect(saved).toEqual({ name: "report.zip", type: "application/zip", bytes: 15 });
    expect(readFileSync(file, "utf8")).toBe("PK-данные");
    await expect(
      tab.download("http://act.test/report.zip", join(dir, "big"), { maxBytes: 5 }),
    ).rejects.toThrow(/больше/);
    expect(existsSync(join(dir, "big"))).toBe(false);
  });

  it("снимок экрана: размер окна, а не экрана", async (ctx) => {
    const { tab } = await open(ctx, "http://zerno.test/");
    const shot = await tab.screenshot();
    expect(shot).toMatchObject({ width: 1280, height: 900 });
    expect(Buffer.from(shot.data, "base64").subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(shot.data.length).toBeGreaterThan(20_000);
  });

  it("назад с первой страницы — понятный отказ", async (ctx) => {
    const { tab } = await open(ctx, "http://act.test/end");
    await expect(tab.back()).rejects.toThrow(/первая страница/);
    expect((await tab.look()).lines).toContain("конец пути");
  });
});
