// Настоящий Electron для pages.test.ts: страницы агента в прозрачном окне. Печатает JSON с тем, что вышло.
import http from "node:http";
import { app, BrowserWindow, dialog } from "electron";

app.setPath("userData", process.env.PAGES_DATA);
app.dock?.hide();
app.on("window-all-closed", () => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = {};
let boxes = 0;
dialog.showMessageBox = async () => {
  boxes++;
  return { response: 0, checkboxChecked: false };
};

const PAGE = `<!doctype html><title>Проба</title><body style="margin:0;height:4000px">
  <button id=b style="position:absolute;left:1000px;top:300px;width:100px;height:40px" onclick="n.value=+n.value+1">Нажми</button>
  <form method=post action=/sent><input id=n name=n value=0 style="position:absolute;left:100px;top:300px"></form>
  <iframe src="http://frame.test:PORT/frame" style="position:absolute;left:300px;top:500px;width:400px;height:200px;border:0"></iframe>`;
const FRAME = `<body style="margin:0"><button style="width:400px;height:200px" onclick="parent.postMessage('нажат фрейм','*')">Фрейм</button>`;

async function run() {
  const { AgentPages } = await import("../../../dist/main/agent-pages.js");
  const hits = [];
  const server = http.createServer((q, r) => {
    hits.push(`${q.method} ${q.url} ${q.headers.cookie ?? ""}`.trim());
    r.setHeader("content-type", "text/html; charset=utf-8");
    r.setHeader("set-cookie", "login=1");
    r.end((q.url === "/frame" ? FRAME : PAGE).replace("PORT", port));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const site = `site.test:${port}`;

  const events = [];
  let state = { pages: [], last: {} };
  const nudges = [];
  const pages = new AgentPages((e) => {
    events.push(`${e.name} ${JSON.stringify(e.params)}`);
    if (e.name === "Page.javascriptDialogOpening")
      pages.send(e.tab, "Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
  });
  pages.listen({ state: (s) => (state = s), nudge: (c) => nudges.push(c), note() {} });
  const win = new BrowserWindow({ show: false, width: 1200, height: 800 });
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  await win.loadURL("data:text/html,window");
  // настоящий focus() вывел бы окно теста поверх чужой работы
  let active = false;
  let returned = 0;
  win.isFocused = () => active;
  win.webContents.focus = () => returned++;
  win.showInactive();

  await pages.open("t1", [site, `frame.test:${port}`], "чат");
  await pages.send("t1", "Page.enable");
  await pages.send("t1", "Emulation.setFocusEmulationEnabled", { enabled: true });
  await pages.send("t1", "Page.navigate", { url: `http://${site}/` });
  await wait(900);
  // смотрим на страницу мимо запретов, как будто это сама страница
  const wc = pages.pages.get("t1").wc;
  const js = (code) => wc.executeJavaScript(code);
  let taken = 0;
  wc.focus = () => taken++;
  await js("addEventListener('message', (e) => { window.said = e.data })");
  const size = () => js("[innerWidth, innerHeight]");
  const click = async (x, y) => {
    for (const type of ["mousePressed", "mouseReleased"])
      await pages.send("t1", "Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    await wait(60);
  };
  // нажатие человека: тот же путь через Chromium, но мимо команд агента
  const human = async (x, y) => {
    for (const type of ["mousePressed", "mouseReleased"])
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    await wait(60);
  };
  const count = () => js("Number(n.value)");

  out.hidden = { size: await size(), state };
  await click(1050, 320);
  out.hidden.count = await count();

  // панель открыта
  const bounds = { x: 600, y: 60, width: 560, height: 700 };
  const scale = 560 / 1280;
  await pages.place({ chat: "чат", win, bounds });
  await wait(150);
  out.shown = {
    size: await size(),
    inWindow: win.contentView.children.includes(pages.pages.get("t1").face.view),
  };
  const pressed = click(1050, 320);
  await wait(200);
  out.shown.mark = await js("document.querySelectorAll('html > div[aria-hidden]').length");
  await pressed;
  out.shown.count = await count();
  await human(1050 * scale, 320 * scale);
  await human(500 * scale, 600 * scale);
  out.shown.afterHuman = [await count(), await js("window.said ?? null")];
  out.shown.nudges = nudges.length;
  await click(500, 600);
  out.shown.agentInFrame = await js("window.said ?? null");
  const shot = await pages.send("t1", "Page.captureScreenshot", {
    format: "jpeg",
    clip: { x: 0, y: 0, width: 1280, height: 900, scale: 1 / (await js("devicePixelRatio")) },
  });
  out.shown.shot = shot.data.length > 1000;
  await wait(1000);
  out.shown.markGone = (await js("document.querySelectorAll('html > div[aria-hidden]').length")) === 0;
  out.shown.cover = (await pages.cover("чат"))?.slice(0, 15);
  await pages.place({ chat: "чат", win, bounds });

  // переход на другую страницу забирает фокус у окна
  out.focus = [];
  for (active of [false, true]) {
    returned = 0;
    wc.emit("focus");
    out.focus.push(returned);
  }
  win.emit("focus");
  out.focus.push(returned);

  // вопрос страницы: отвечает агент, системного окна нет
  out.dialog = { agent: await js("confirm('Точно?')"), boxes };

  // управляет человек
  await pages.send("t1", "Host.allowSubmit", { allow: false });
  await pages.control("чат", true);
  await wait(150);
  returned = 0;
  wc.emit("focus");
  out.human = { size: await size(), state: state.pages[0]?.human, focus: [taken, returned] };
  out.human.refused = await pages.send("t1", "Input.insertText", { text: "агент" }).then(
    () => "исполнено",
    (e) => e.message,
  );
  await js("n.value = 'сам'");
  await js("document.forms[0].submit()");
  await wait(500);
  out.human.sent = hits.some((h) => h.startsWith("POST /sent"));
  out.human.back = state.pages[0]?.back;
  pages.go("чат", "back");
  await wait(500);
  out.human.url = state.pages[0]?.url;
  await pages.control("чат", false);
  out.back = { size: await size() };
  await js("document.forms[0].submit()");
  await wait(300);
  out.back.held = hits.filter((h) => h.startsWith("POST /sent")).length === 1;
  out.controls = events.filter((e) => e.startsWith("Host.control"));

  // другой чат и закрытие окна
  await pages.place({ chat: "другой", win, bounds });
  out.other = await size();
  await pages.place({ chat: "чат", win, bounds });
  await pages.control("чат", true);
  win.on("close", () => void pages.leave());
  win.close();
  await wait(200);
  out.closed = { alive: !wc.isDestroyed(), size: await size(), human: state.pages[0]?.human };

  // очистить данные
  out.cookieBefore = hits.some((h) => h.endsWith("login=1"));
  await pages.clear();
  await wait(80);
  out.clear = { pages: pages.count, state, closed: events.filter((e) => e.startsWith("Host.closed")) };
  hits.length = 0;
  await pages.open("t2", [site], "чат");
  await pages.send("t2", "Page.navigate", { url: `http://${site}/clean` });
  await wait(400);
  out.clear.cookie = hits.find((h) => h.includes("/clean"));
}

setTimeout(() => app.exit(2), 20_000);
void app.whenReady().then(async () => {
  try {
    await run();
  } catch (e) {
    out.error = e.stack;
  }
  process.stdout.write(`\nИТОГ ${JSON.stringify(out)}\n`, () => app.exit(0));
});
