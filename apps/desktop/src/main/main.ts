import { basename, join } from "node:path";
import { APP_NAME } from "@harness/protocol";
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, shell, webContents } from "electron";
import { AgentPages } from "./agent-pages.js";
import { BrowserLink } from "./browser-link.js";
import { type DaemonConn, devLaunch, ensureDaemon, packagedLaunch } from "./daemon.js";
import { canPreview, PasteStore } from "./files.js";
import { keepSettings } from "./settings.js";
import { type OpenRequest, TerminalHost } from "./terminal.js";

keepSettings(app.getPath("appData"), app.getPath("userData"));

// Терминал (P2-10): shell'ы живут здесь, рендереру уходят только байты по каналу harness:term
const terminals = new TerminalHost((owner, ev) => {
  const wc = webContents.fromId(owner);
  if (wc && !wc.isDestroyed()) wc.send("harness:term", ev);
});

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    title: APP_NAME,
    // шапку рисует само окно; кнопки системы стоят над списком тредов
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 19, y: 19 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#12141D" : "#FFFFFF",
    webPreferences: {
      preload: join(import.meta.dirname, "../../src/main/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // ссылки — во внешний браузер, навигация внутри окна запрещена
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  // окно закрыли или перезагрузили — его shell'ы больше никто не читает
  const owner = win.webContents.id;
  win.webContents.on("destroyed", () => terminals.closeOwner(owner));
  win.webContents.on("did-start-navigation", (d) => {
    if (!d.isMainFrame || d.isSameDocument) return;
    terminals.closeOwner(owner);
    void agentPages?.leave();
  });
  // страница из панели не должна пропасть вместе с окном: агент может ещё работать
  win.on("close", () => void agentPages?.leave());
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) void win.loadURL(dev);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return win;
}

// собранный .app запускает демон своим Node (Electron в режиме node), из монорепо — системным
const launch = app.isPackaged ? packagedLaunch(process.resourcesPath, process.execPath) : devLaunch();
// окно спрашивает адрес и при переподключении: вопрос о старой версии — один на всех
let connecting: Promise<DaemonConn> | undefined;
ipcMain.handle("harness:connection", () => {
  connecting ??= ensureDaemon(launch, undefined, askReplace)
    .then((conn) => {
      attachBrowser(conn);
      return conn;
    })
    .finally(() => {
      connecting = undefined;
    });
  return connecting;
});

// страницы агента (P5-02): соединение с демоном отдельное, чат от браузера не зависит
let agentPages: AgentPages | undefined;
const browser = new BrowserLink((emit) => {
  const pages = new AgentPages(emit);
  pages.listen({
    state: (s) => tellPanel({ type: "state", ...s }),
    nudge: (chat) => {
      // набранное дальше пусть попадёт в окно, а не пропадёт
      BrowserWindow.getAllWindows()[0]?.webContents.focus();
      tellPanel({ type: "nudge", chat });
    },
    note: (chat, text) => tellPanel({ type: "note", chat, text }),
  });
  agentPages = pages;
  return pages;
});
function tellPanel(event: object): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("harness:browser", event);
}
function attachBrowser(conn: DaemonConn): void {
  const url = new URL(conn.url);
  url.searchParams.set("ticket", conn.ticket);
  // демон прежней версии про браузер не знает — тогда просто нет веб-инструментов
  browser.attach(url.href).catch((e: Error) => console.warn(`Браузер агента: ${e.message}`));
}

// панель «Браузер» (P5-06)
ipcMain.handle("harness:browser:state", () => agentPages?.state() ?? { pages: [], last: {} });
ipcMain.on("harness:browser:place", (e, chat: string, box: Electron.Rectangle | null) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || !box) return void agentPages?.place();
  // размеры — в точках страницы окна, а его масштаб меняют Cmd+ и Cmd−
  const zoom = e.sender.getZoomFactor();
  const px = (n: number) => Math.round(Number(n) * zoom);
  const bounds = { x: px(box.x), y: px(box.y), width: px(box.width), height: px(box.height) };
  void agentPages?.place({ chat: String(chat), win, bounds });
});
ipcMain.handle("harness:browser:cover", (_e, chat: string) => agentPages?.cover(chat) ?? null);
ipcMain.on("harness:browser:control", (_e, chat: string, human: unknown) => {
  void agentPages?.control(chat, human === true);
});
ipcMain.on("harness:browser:go", (_e, chat: string, where: unknown) =>
  agentPages?.go(chat, where === "back" ? "back" : "reload"),
);
ipcMain.handle("harness:browser:clear", () => agentPages?.clear());

async function askReplace(): Promise<boolean> {
  const r = await dialog.showMessageBox({
    type: "question",
    message: `Работает фоновый процесс от другой версии ${APP_NAME}`,
    detail:
      "Новые возможности появятся после его перезапуска. Если агент сейчас выполняет задачу, она прервётся. Переписка сохранится.",
    buttons: ["Перезапустить", "Не сейчас"],
    defaultId: 0,
    cancelId: 1,
  });
  return r.response === 0;
}
ipcMain.handle("harness:pickFolder", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const opts = {
    title: "Рабочая папка агента",
    properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">,
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : (r.filePaths[0] ?? null);
});

// вложения и превью (P4-07)
const pasted = new PasteStore(app.getPath("temp"));
ipcMain.handle("harness:files:pick", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const opts = {
    title: "Файлы для агента",
    properties: ["openFile", "multiSelections"] as Array<"openFile" | "multiSelections">,
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle("harness:files:paste", (_e, type: unknown, data: unknown) => pasted.save(type, data));
ipcMain.handle("harness:files:thumbnail", async (_e, path: unknown, side: unknown) => {
  if (!canPreview(path)) return null;
  const px = Math.min(1024, Math.max(16, Number(side) || 160));
  try {
    const image = await nativeImage.createThumbnailFromPath(path, { width: px, height: px });
    return image.isEmpty() ? null : image.toDataURL();
  } catch {
    return null; // миниатюры нет — в окне останется значок
  }
});
ipcMain.handle("harness:files:preview", (e, path: unknown) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || !canPreview(path)) return false;
  win.previewFile(path, basename(path));
  return true;
});

ipcMain.handle("harness:term:open", (e, req: OpenRequest) => terminals.open(e.sender.id, req));
ipcMain.on("harness:term:write", (e, id: string, data: string) => terminals.write(e.sender.id, id, data));
ipcMain.on("harness:term:resize", (e, id: string, cols: number, rows: number) =>
  terminals.resize(e.sender.id, id, cols, rows),
);
ipcMain.on("harness:term:close", (e, id: string) => terminals.close(e.sender.id, id));
app.on("before-quit", () => {
  browser.detach();
  terminals.dispose();
  pasted.dispose();
});

void app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// демон живёт дольше окна: ход продолжается, окно откроется и догонит его по replay
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
