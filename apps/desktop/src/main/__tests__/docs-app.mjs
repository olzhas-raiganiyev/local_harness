// Настоящий Electron для doc-views.test.ts: документы во вкладке прозрачного окна. Печатает JSON с итогом.
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const home = process.env.DOCS_DATA;
app.setPath("userData", join(home, "profile"));
app.dock?.hide();
app.on("window-all-closed", () => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Ждём события, а не время: на занятом Mac загрузка дольше. */
const until = async (check) => {
  for (let i = 0; i < 100; i++) {
    const v = await Promise.resolve(check()).catch(() => undefined);
    if (v) return v;
    await wait(60);
  }
  return undefined;
};
const { DocViews, registerDocScheme } = await import("../../../dist/main/doc-views.js");
registerDocScheme();

const chat = join(home, "Чат");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** Страница пробует выйти наружу всеми способами и прочитать соседей. */
const page = (
  port,
) => `<!doctype html><title>Отчёт</title><link rel=stylesheet href="стиль/вид.css"><h1 id=h>Отчёт</h1>
<img id=near src="фото.png"><img src="http://site.test/img"><iframe src="http://site.test/frame"></iframe>
<link rel=preconnect href="http://site.test"><form id=f method=post action="http://site.test/form"><input name=a value=1></form>
<script>
window.got = {};
const read = (name, url) => fetch(url).then((r) => (r.ok ? r.text() : "отказ " + r.status), () => "отказ").then((t) => (got[name] = t));
read("сосед", "данные.json"); read("скрытый", ".env"); read("наружу", "../чужое.txt"); read("ссылка", "ссылка.txt");
read("диск", "file://${home}/чужое.txt"); read("сайт", "http://site.test/fetch"); read("этот Mac", "http://127.0.0.1:${port}/local");
navigator.sendBeacon("http://site.test/beacon", "x");
try { new WebSocket("ws://site.test/ws"); } catch {}
try { localStorage.setItem("a", "1"); got["память"] = "есть"; } catch { got["память"] = "нет"; }
near.onload = () => { const c = document.createElement("canvas"); c.width = c.height = 1; c.getContext("2d").drawImage(near, 0, 0);
  try { c.toDataURL(); got["картинка"] = "читается"; } catch { got["картинка"] = "только видна"; } };
</script>`;

async function run() {
  const hits = [];
  const server = http.createServer((q, r) => {
    hits.push(`${q.method} ${q.url}`);
    r.end("ответ сайта");
  });
  server.on("connect", (q, s) => {
    hits.push(`CONNECT ${q.url}`);
    s.destroy();
  });
  server.on("upgrade", (q, s) => {
    hits.push(`WS ${q.url}`);
    s.destroy();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  mkdirSync(join(chat, "стиль"), { recursive: true });
  writeFileSync(join(home, "чужое.txt"), "чужая тайна");
  writeFileSync(join(home, "выбранный.md"), "# Сам выбрал");
  writeFileSync(join(chat, ".env"), "KEY=1");
  writeFileSync(join(chat, "данные.json"), "[1]");
  writeFileSync(join(chat, "фото.png"), PNG);
  writeFileSync(join(chat, "стиль/вид.css"), "h1{color:rgb(1,2,3)}");
  symlinkSync(join(home, "чужое.txt"), join(chat, "ссылка.txt"));
  writeFileSync(join(chat, "отчёт.html"), page(port));
  copyFileSync(process.env.DOCS_PDF, join(chat, "отчёт.pdf"));

  const events = [];
  const docs = new DocViews({
    emit: (e) => events.push(e),
    allowed: async (id) => ({
      folder: id === "чат" ? chat : undefined,
      own: [],
      picked: new Set([join(home, "выбранный.md")]),
    }),
    proxy: `127.0.0.1:${port}`,
  });
  await app.whenReady();
  docs.serveWindow();
  const win = new BrowserWindow({ show: false, width: 900, height: 700 });
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  await win.loadURL("data:text/html,window");
  win.showInactive();
  const bounds = { x: 100, y: 0, width: 600, height: 700 };
  const seen = () =>
    win.contentView.children.filter((v) => v.webContents && v.webContents !== win.webContents);
  const inPage = (code) =>
    seen()
      .find((v) => v.getVisible())
      ?.webContents.executeJavaScript(code);
  /** Страница попробовала всё, что хотела; ещё немного — на запросы, которые мы не ждём. */
  const tried = async () => {
    await until(() => inPage("Object.keys(got).length === 9"));
    await wait(300);
  };
  const out = {};

  const paths = { чужой: "../чужое.txt", ссылка: "ссылка.txt", скрипта: "стиль", нет: "нет.pdf" };
  out.refused = [];
  for (const [name, p] of Object.entries(paths))
    if (!(await docs.open("чат", join(chat, p)))) out.refused.push(name);
  if (!(await docs.open("другой чат", join(chat, "отчёт.html")))) out.refused.push("из другого чата");
  out.picked = (await docs.open("другой чат", join(home, "выбранный.md")))?.kind;

  const html = await docs.open("чат", join(chat, "отчёт.html"));
  out.same = (await docs.open("чат", join(chat, "отчёт.html"))).id === html.id;
  await docs.place({ id: html.id, win, bounds });
  await tried();
  await inPage("f.submit(); 0");
  await wait(200);
  await inPage("location.href = 'http://site.test/go'; 0");
  await wait(300);
  out.closed = {
    got: await inPage("got"),
    color: await inPage("getComputedStyle(h).color"),
    hits: hits.splice(0),
    asked: [...new Set(events.filter((e) => e.type === "blocked").map((e) => e.host))],
    links: events.filter((e) => e.type === "link").map((e) => e.url),
    title: await inPage("document.title"),
  };

  await docs.setOnline(html.id, true);
  await tried();
  out.online = {
    got: await inPage("got"),
    color: await inPage("getComputedStyle(h).color"),
    hits: hits.splice(0),
  };
  await docs.setOnline(html.id, false);
  await tried();
  out.again = { memory: await inPage("got['память']"), hits: hits.splice(0) };

  // агент поправил стиль, который страница взяла: вкладка обновилась сама
  events.length = 0;
  writeFileSync(join(chat, "стиль/вид.css"), "h1{color:rgb(9,8,7)}");
  writeFileSync(join(chat, "посторонний.txt"), "x");
  const color = "getComputedStyle(h).color";
  await until(async () => (await inPage(color)) === "rgb(9, 8, 7)");
  await tried();
  out.changed = { color: await inPage(color), times: events.filter((e) => e.type === "changed").length };

  const pdf = await docs.open("чат", join(chat, "отчёт.pdf"));
  await docs.place({ id: pdf.id, win, bounds });
  const view = seen().find((v) => v.getVisible()).webContents;
  const pageNo = () =>
    view.mainFrame.framesInSubtree
      .find((f) => f.url.startsWith("chrome-extension"))
      ?.executeJavaScript(
        "document.querySelector('pdf-viewer').shadowRoot.querySelector('viewer-toolbar').pageNo",
      );
  out.pdf = { page: await until(pageNo), visible: seen().filter((v) => v.getVisible()).length };
  events.length = 0;
  await until(() => {
    docs.find(pdf.id, "прибыль");
    return events.some((e) => e.type === "found" && e.count);
  });
  out.pdf.found = events.find((e) => e.type === "found" && e.count)?.count;

  // само окно: картинку отдаём, страницу и PDF — нет
  const image = await docs.open("чат", join(chat, "фото.png"));
  const load = (url) =>
    win.webContents.executeJavaScript(
      `new Promise((r) => { const i = new Image(); i.onload = () => r("видна"); i.onerror = () => r("нет"); i.src = ${JSON.stringify(url)}; })`,
    );
  out.window = [await load(image.url), await load(pdf.url), await load("tulpar-doc://0000/x.png")];

  docs.close(html.id);
  docs.closeAll();
  out.left = seen().length;
  server.close();
  return out;
}

run()
  .catch((e) => ({ error: String(e?.stack ?? e) }))
  .then((r) => {
    process.stdout.write(`ИТОГ ${JSON.stringify(r)}\n`, () => app.exit(0));
  });
