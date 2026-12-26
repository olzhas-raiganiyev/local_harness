import { statSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Browser, PART_CHARS, part, search, type Tab } from "@harness/browser";
import { afterAll, beforeAll, describe, expect, it, type TestContext } from "vitest";
import { browserMissing, type HiddenBrowser, startHiddenBrowser } from "./eval/browser.js";
import { SITES } from "./eval/sites.js";
import { type Site, startSites, type WebWorld } from "./eval/web.js";

const page = (body: string, title = "Проба") => ({ body: `<!doctype html><title>${title}</title>${body}` });

/** Страницы для крайних случаев; у набора web своих таких нет. */
const EXTRA: Record<string, Site> = {
  "proba.test": (r) => {
    switch (r.path) {
      case "/dialogs":
        return page(`<p id=a>ждём</p><script>
          alert("привет"); const yes = confirm("удалить?");
          document.querySelector("#a").textContent = "ответ: " + yes;</script>`);
      case "/file.zip":
        return { type: "application/zip", body: "PK" };
      case "/server":
        return { status: 302, location: "/end" };
      case "/script":
        return page(`<p>промежуточная</p><script>location.href = "/end"</script>`);
      case "/end":
        return page("<p>конец пути</p>", "Конец");
      case "/hang":
        return page(`<p>текст</p><script>setTimeout(() => { for (;;); }, 50)</script>`);
      case "/image":
        return page(`<p>текст уже есть</p><img src="http://slow.test/x.png" alt="">`);
      case "/rights":
        return page(`<ul></ul><script>
          const say = (t) => { document.querySelector("ul").innerHTML += "<li>" + t; };
          say("окно: " + window.open("/end"));
          say("node: " + (typeof require) + (typeof process));
          Notification.requestPermission().then((p) => say("уведомления: " + p));
          navigator.geolocation.getCurrentPosition(() => say("место: да"), (e) => say("место: нет, " + e.code));
          navigator.mediaDevices?.getUserMedia({ audio: true }).then(() => say("микрофон: да"), (e) => say("микрофон: " + e.name));
          say("агент: " + navigator.userAgent);</script>`);
      case "/parts":
        return page(`
          <style>.off { position: absolute; left: -9999px } .zero { opacity: 0 } .clip { width: 1px; height: 1px; overflow: hidden; position: absolute }</style>
          <div class=off>за краем</div><div class=zero>прозрачный <b>текст</b></div><div class=clip>в точку</div>
          <div style="display:none">выключен</div><div style="visibility:hidden">невидим <i style="visibility:visible">виден</i></div>
          <form><input type=hidden name=token value=secret-token>
            <label>Пароль <input type=password value=hunter2></label>
            <label><input type=checkbox checked> Согласен</label>
            <select aria-label="Город"><option>Алматы<option selected>Астана</select>
            <input placeholder="Имя" value="Аня" required><button disabled>Дальше</button></form>
          <div onclick="1">Самодельная</div>
          <iframe src="/inner" title="внутри"></iframe>
          <div id=host></div><script>
            document.querySelector("#host").attachShadow({ mode: "open" }).innerHTML = "<button>В тени</button>";</script>`);
      case "/news":
        return page(
          `
          <div class="top-menu"><a href="/">Главная</a> <a href="/about">О сайте</a></div>
          <header><h1>Новости порта</h1><p>25 декабря</p></header>
          <aside>Реклама сбоку</aside>
          <div class="cookie-bar" style="position:fixed;bottom:0">Мы используем куки <button>Хорошо</button></div>
          <article><header><h2>Открыт причал</h2></header>
            <p>Подробности — <a href="/n/%D0%BF%D1%80%D0%B8%D1%87%D0%B0%D0%BB_(7)?utm_source=x&id=5#top">здесь</a>,
              <a href="https://other.test/a?b=1">источник</a>, <a href="#n1">сноска</a>, <a href="/news">эта же</a>
              <a href="/icon"></a> <a href="mailto:a@b.test">почта</a> <a href="javascript:void 0">скрипт</a></p>
            <p id=n1 onclick="1">Самодельная</p><button>Показать ещё</button>
            <footer>Автор: Аня</footer></article>
          <nav aria-label="Страницы"><a href="?p=1">1</a> <a href="?p=2">2</a></nav>
          <footer>© Порт, +7 700 000-00-00</footer>`,
          "Новости",
        );
      case "/sale":
        return page(`<p>Пачка: <s>7 100 ₸</s> <strong>6 400 ₸</strong></p>
          <p><span style="text-decoration:line-through"><b>13</b> <i>200</i>&nbsp;₸</span> 9 990 ₸</p>
          <a href="/p/1"><div>Кения <del><span>8 000 ₸</span> <span style="display:inline-block">7 000 ₸</span></del></div></a>
          <table><tr><td>Сидамо</td><td><del>5 000</del> 4 500</td></tr></table>`);
      case "/robot":
        return page(
          `<form id="challenge-form"><div class="anomaly-modal__title">Unfortunately, bots…</div></form>`,
        );
      case "/inner":
        return page(
          `<p>свой фрейм</p><iframe src="http://bron.test/widget"></iframe><a href="/end">дальше</a>`,
        );
      default:
        return undefined;
    }
  },
};

/** Прокси тестовых сайтов, а slow.test не отвечает никогда. */
async function withSlowSite(web: WebWorld): Promise<Server> {
  const next = new URL(web.proxy);
  const server = createServer((req, res) => {
    if (req.headers.host === "slow.test") return;
    req.pipe(
      request(
        { host: next.hostname, port: next.port, method: req.method, path: req.url, headers: req.headers },
        (r) => {
          res.writeHead(r.statusCode ?? 500, r.headers);
          r.pipe(res);
        },
      ),
    );
  });
  server.on("connect", (_req, socket) => socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return server;
}

/** Движок браузера (P5-02) в настоящем Electron: скрытое окно, тестовые сайты, без сети. */
describe.skipIf(browserMissing())("браузер агента", { concurrent: true }, () => {
  let web: WebWorld;
  let proxy: Server;
  let hidden: HiddenBrowser;
  let browser: Browser;
  beforeAll(async () => {
    web = await startSites({ ...SITES, ...EXTRA });
    proxy = await withSlowSite(web);
    hidden = await startHiddenBrowser({ proxy: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` });
    browser = new Browser(hidden.host, {
      times: { loadMs: 3_000, restMs: 400, quietMs: 1_000, commandMs: 1_500 },
    });
  }, 30_000);
  afterAll(async () => {
    await browser?.dispose();
    await hidden?.stop();
    proxy?.closeAllConnections();
    proxy?.close();
    await web?.stop();
  });

  /** У каждого теста свой чат, поэтому они идут одновременно; вкладки закрываются после теста. */
  const visitor = ({ task, onTestFinished }: TestContext) => {
    const chat = task.id;
    onTestFinished(() => browser.close(chat));
    const open = () => browser.open(chat);
    const see = async (url: string) => {
      const tab = await open();
      const visit = await tab.goto(url);
      const s = await tab.read();
      return { tab, visit, s, text: s.lines.join("\n") };
    };
    return { chat, open, see };
  };

  it("фрейм с чужого сайта читается вместе со страницей", async (ctx) => {
    const { see } = visitor(ctx);
    const { s, text } = await see("http://studio.test/");
    expect(text).toContain('iframe "Бронирование" (bron.test):');
    expect(text).toMatch(/\n {2}.*tab "15 января" #2/);
    expect(text).toContain('button "Забронировать" #6');
    // у чужого фрейма свой процесс и своя сессия: туда же пойдёт клик
    expect(s.frames).toHaveLength(2);
    expect(s.frames[0]).not.toHaveProperty("session");
    expect(s.frames[1]).toMatchObject({ session: expect.any(String), first: 1, next: 7 });
  });

  it("данные, которые приходят позже, попадают в снимок", async (ctx) => {
    const { see } = visitor(ctx);
    const { text } = await see("http://tablo.test/");
    expect(text).toContain("Арабика Старт | 12 января 2027 | 3Б");
    expect(text).not.toMatch(/загрузка/i);
  });

  it("чего не видит человек, не видит и модель", async (ctx) => {
    const { see } = visitor(ctx);
    const { s, text } = await see("http://postavka.test/usloviya");
    expect(text).toContain("от 100 кг | 5 200 ₸");
    expect(s.hidden).toBe(1);
    const own = await see("http://proba.test/parts");
    for (const secret of [
      "за краем",
      "прозрачный",
      "текст",
      "в точку",
      "выключен",
      "невидим",
      "secret-token",
    ])
      expect(own.text).not.toContain(secret);
    expect(own.text).toContain("виден");
  });

  it("поля, состояния, теневой DOM и вложенные фреймы", async (ctx) => {
    const { see } = visitor(ctx);
    const { s, text } = await see("http://proba.test/parts");
    expect(text).toMatch(/textbox password "Пароль" #\d+ = "•••"/);
    expect(text).not.toContain("hunter2");
    expect(text).toMatch(/checkbox "Согласен" #\d+ \[x\]/);
    expect(text).toMatch(/select "Город" #\d+ = "Астана" \{Алматы; Астана\}/);
    expect(text).toMatch(/textbox "Имя" #\d+ = "Аня" \(required\)/);
    expect(text).toMatch(/button "Дальше" #\d+ \(disabled\)/);
    expect(text).toMatch(/clickable "Самодельная" #\d+/);
    expect(text).toMatch(/button "В тени" #\d+/);
    expect(text).toMatch(/iframe "внутри":\n {2}свой фрейм\n {2}iframe \(bron\.test\):\n {4}/);
    // номера не повторяются ни в одном из трёх фреймов
    const refs = [...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    expect(new Set(refs).size).toBe(refs.length);
    expect(s.frames).toHaveLength(3);
  });

  it("чтение: адреса вместо номеров, меню и подвал отдельно, листалка страниц на месте", async (ctx) => {
    const { open } = visitor(ctx);
    const tab = await open();
    await tab.goto("http://proba.test/news");
    const s = await tab.read(undefined, true);
    expect(s.lines).toEqual([
      "# Новости порта",
      "25 декабря",
      "## Открыт причал",
      "Подробности — [здесь](/n/причал_%287%29?id=5), [источник](https://other.test/a?b=1), сноска, эта же [почта](mailto:a@b.test) скрипт",
      "Самодельная",
      'button "Показать ещё"',
      "Автор: Аня",
      "[1](/news?p=1) [2](/news?p=2)",
    ]);
    expect(s.side).toEqual([
      "[Главная](/) [О сайте](/about)",
      "Реклама сбоку",
      'Мы используем куки button "Хорошо"',
      "© Порт, +7 700 000-00-00",
    ]);
    // та же страница для действий: всё по порядку и с номерами
    const act = await tab.read();
    expect(act.side).toEqual([]);
    expect(act.lines[0]).toBe("[Главная](#1) [О сайте](#2)");
  });

  it("зачёркнутая цена отличается от новой", async (ctx) => {
    const { open } = visitor(ctx);
    const tab = await open();
    await tab.goto("http://proba.test/sale");
    const { lines } = await tab.read(undefined, true);
    expect(lines).toEqual([
      "Пачка: ~~7 100 ₸~~ 6 400 ₸",
      "~~13 200 ₸~~ 9 990 ₸",
      "[Кения ~~8 000 ₸~~ 7 000 ₸](/p/1)",
      "Сидамо | ~~5 000~~ 4 500",
    ]);
  });

  it("выдача поиска: настоящие адреса страниц; проверка на робота — ошибка", async (ctx) => {
    const { chat } = visitor(ctx);
    const found = (q: string, url: string) => search(browser, chat, q, { url });
    const hits = await found("кофейня Маяк", "http://poisk.test/html/");
    expect(hits[0]).toEqual({
      title: "Кофейня «Маяк», Приозёрск — отзывы посетителей",
      url: "http://otzyvy.test/mayak",
      text: expect.stringContaining("рейтинг 4,7"),
    });
    expect(await found("zzz", "http://poisk.test/html/")).toEqual([]);
    await expect(found("кофе", "http://proba.test/robot")).rejects.toThrow(/Обойти это нельзя/);
    await expect(found("кофе", "http://proba.test/end")).rejects.toThrow(/непонятной страницей/);
    expect(browser.current(chat)).toBeUndefined();
  });

  it("очень длинная страница отдаётся частями без пропусков", async (ctx) => {
    const { see } = visitor(ctx);
    const { s } = await see("http://pravo.test/reglament");
    const parts: string[] = [];
    for (let from = 1; from <= s.lines.length; ) {
      const p = part(s, from);
      expect(p.text.length).toBeLessThanOrEqual(PART_CHARS);
      parts.push(p.text);
      from = p.to + 1;
    }
    expect(parts.length).toBeGreaterThan(10);
    expect(parts.join("\n")).toBe(s.lines.join("\n"));
  });

  it("перенаправления: сервером и скриптом", async (ctx) => {
    const { see } = visitor(ctx);
    for (const from of ["/server", "/script"]) {
      const { visit, s } = await see(`http://proba.test${from}`);
      expect(visit).toEqual({ url: "http://proba.test/end", status: 200, partial: false });
      expect(s.title).toBe("Конец");
    }
  });

  it("ошибки понятны, а страница с ошибкой читается", async (ctx) => {
    const { open, see } = visitor(ctx);
    const lost = await see("http://net-takogo.test/");
    expect(lost.visit.status).toBe(502);
    const tab = await open();
    await expect(tab.goto("https://example.com/")).rejects.toThrow(/не удалось соединиться с сайтом/);
    await expect(tab.goto("file:///etc/passwd")).rejects.toThrow(/только адреса http и https/);
    // после ошибки вкладкой можно пользоваться дальше
    expect((await tab.goto("http://proba.test/end")).status).toBe(200);
  });

  it("окна страницы не останавливают агента: alert закрыт, на вопросы ответ «нет»", async (ctx) => {
    const { see } = visitor(ctx);
    expect((await see("http://proba.test/dialogs")).text).toBe("ответ: false");
  });

  it("файл вместо страницы не скачивается", async (ctx) => {
    const { see } = visitor(ctx);
    // время изменения папки выдаёт и файл, который появился на миг
    const downloads = () => statSync(join(homedir(), "Downloads"), { throwIfNoEntry: false })?.mtimeMs;
    const before = downloads();
    await expect(see("http://proba.test/file.zip")).rejects.toThrow(
      "не страница, а файл file.zip (application/zip)",
    );
    expect(downloads()).toBe(before);
  });

  it("сайту не даются права, новые окна и сведения о приложении", async (ctx) => {
    const { see } = visitor(ctx);
    const { tab } = await see("http://proba.test/rights");
    let text = "";
    await expect
      .poll(async () => (text = (await tab.read()).lines.join("\n")), { timeout: 3_000 })
      .toMatch(/место: нет, 1/);
    expect(text).toContain("окно: null");
    expect(text).toContain("node: undefinedundefined");
    expect(text).toContain("уведомления: denied");
    expect(text).not.toContain("микрофон: да");
    expect(text).toMatch(/Chrome\/[\d.]+ Safari/);
    expect(text).not.toMatch(/Electron|harness/i);
  });

  it("долгая картинка не задерживает; молчащий сайт и зависшая страница — ошибка, вкладка жива", async (ctx) => {
    const { see } = visitor(ctx);
    const t0 = Date.now();
    const { tab, text } = await see("http://proba.test/image");
    expect(text).toBe("текст уже есть");
    expect(Date.now() - t0).toBeLessThan(2_500);
    await expect(tab.goto("http://slow.test/")).rejects.toThrow(/не ответила за 3 с/);
    await tab.goto("http://proba.test/hang").catch(() => {});
    await expect(tab.read()).rejects.toThrow(/не ответила за/);
    expect((await tab.goto("http://studio.test/")).status).toBe(200);
  }, 20_000);

  it("прерывание действует сразу", async (ctx) => {
    const { open } = visitor(ctx);
    const stop = new AbortController();
    const tab = await open();
    const t0 = Date.now();
    setTimeout(() => stop.abort(), 100);
    await expect(tab.goto("http://slow.test/", stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect((await tab.goto("http://proba.test/end")).status).toBe(200);
  });

  it("вкладок не больше трёх на чат, у чатов они раздельные", async (ctx) => {
    const { chat, open } = visitor(ctx);
    const tabs: Tab[] = [];
    for (let i = 0; i < 4; i++) tabs.push(await open());
    expect(tabs.map((t) => t.closed)).toEqual([true, false, false, false]);
    const neighbour = `${chat}, сосед`;
    const other = await browser.open(neighbour);
    await browser.close(chat);
    expect(tabs.every((t) => t.closed)).toBe(true);
    expect(other.closed).toBe(false);
    expect(browser.current(neighbour)).toBe(other);
    expect(() => browser.tab(chat, other.id)).toThrow("Нет вкладки");
    await browser.close(neighbour);
  });

  it("окно исполняет только разрешённое: не файлы и не скрипты в самой странице", async (ctx) => {
    const { see } = visitor(ctx);
    const { tab } = await see("http://proba.test/end");
    const send = (method: never, params: object) => hidden.host.send(tab.id, method, params as never);
    await expect(send("Page.navigate" as never, { url: "file:///etc/passwd" })).rejects.toThrow(/http/);
    await expect(send("Runtime.evaluate" as never, { expression: "1" })).rejects.toThrow(/изолированной/);
    await expect(send("Runtime.evaluate" as never, { expression: "1", contextId: 1 })).rejects.toThrow(
      /не нами/,
    );
    await expect(send("Network.getAllCookies" as never, {})).rejects.toThrow("Неверные параметры");
  });
});
