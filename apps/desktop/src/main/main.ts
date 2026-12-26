import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { APP_NAME } from "@harness/protocol";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  nativeImage,
  nativeTheme,
  session,
  shell,
  systemPreferences,
  webContents,
} from "electron";
import { AgentPages } from "./agent-pages.js";
import { BrowserLink } from "./browser-link.js";
import { type DaemonConn, devLaunch, ensureDaemon, harnessHome, packagedLaunch } from "./daemon.js";
import { DocViews, registerDocScheme } from "./doc-views.js";
import { canPreview, PasteStore } from "./files.js";
import { Notices } from "./notices.js";
import { keepSettings } from "./settings.js";
import { type OpenRequest, TerminalHost } from "./terminal.js";

keepSettings(app.getPath("appData"), app.getPath("userData"));
registerDocScheme();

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
    documents.closeAll();
  });
  // страница из панели не должна пропасть вместе с окном: агент может ещё работать
  win.on("close", () => {
    void agentPages?.leave();
    documents.closeAll();
  });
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
  browser.attach(url.href).catch((e: Error) => {
    console.warn(`Браузер агента: ${e.message}`);
    browser.report("browser", e);
  });
}

// уведомления о задачах расписания (P6-02)
/** Что открыть после нажатия на уведомление: чат или «schedule». Окно заберёт это, когда будет готово. */
let toOpen: string | undefined;
const notices = new Notices({
  watching: () => BrowserWindow.getFocusedWindow() !== null,
  make: (text) => new Notification(text),
  open: (threadId) => {
    toOpen = threadId ?? "schedule";
    const win = BrowserWindow.getAllWindows()[0] ?? createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    app.focus({ steal: true });
    win.webContents.send("harness:notices:open");
  },
  failed: (error) => browser.report("app", `Уведомление не показано: ${error}`),
});
browser.onNotice = (n) => notices.take(n);
ipcMain.handle("harness:notices:take", () => {
  const id = toOpen ?? null;
  toOpen = undefined;
  return id;
});
ipcMain.on("harness:notices:seen", (_e, threadId: unknown) => notices.drop(String(threadId)));

// панель «Браузер» (P5-06)
ipcMain.handle("harness:browser:state", () => agentPages?.state() ?? { pages: [], last: {} });
ipcMain.on("harness:browser:place", (e, chat: string, box: Electron.Rectangle | null) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || !box) return void agentPages?.place();
  void agentPages?.place({ chat: String(chat), win, bounds: inWindow(e.sender, box) });
});
/** Размеры приходят в точках страницы окна, а его масштаб меняют Cmd+ и Cmd−. */
function inWindow(wc: Electron.WebContents, box: Electron.Rectangle): Electron.Rectangle {
  const zoom = wc.getZoomFactor();
  const px = (n: number) => Math.round(Number(n) * zoom);
  return { x: px(box.x), y: px(box.y), width: px(box.width), height: px(box.height) };
}
ipcMain.handle("harness:browser:cover", (_e, chat: string) => agentPages?.cover(chat) ?? null);
ipcMain.on("harness:browser:control", (_e, chat: string, human: unknown) => {
  void agentPages?.control(chat, human === true);
});
ipcMain.on("harness:browser:go", (_e, chat: string, where: unknown) =>
  agentPages?.go(chat, where === "back" ? "back" : "reload"),
);
ipcMain.handle("harness:browser:clear", () => agentPages?.clear());

// ошибки приложения — в журнал (U-06); сам сбой обрабатывается как раньше
process.on("uncaughtExceptionMonitor", (e) => browser.report("app", e));
process.on("unhandledRejection", (e) => {
  console.error(e);
  browser.report("app", e);
});
app.on("render-process-gone", (_e, wc, { reason }) => {
  if (reason === "clean-exit") return;
  const own = BrowserWindow.getAllWindows().some((w) => w.webContents === wc);
  browser.report(own ? "window" : "browser", `Страница упала: ${reason}`);
});
app.on("child-process-gone", (_e, { type, reason }) => {
  if (reason !== "clean-exit" && reason !== "killed")
    browser.report("app", `Процесс ${type} упал: ${reason}`);
});
ipcMain.handle("harness:log:save", async (e, filter: Parameters<BrowserLink["saveLog"]>[0]) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const day = new Date().toLocaleDateString("sv");
  const opts = {
    title: "Сохранить журнал",
    defaultPath: join(app.getPath("downloads"), `Журнал ${APP_NAME} ${day}.txt`),
  };
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (r.canceled || !r.filePath) return null;
  await browser.saveLog(filter, r.filePath);
  return r.filePath;
});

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
/** Файлы, которые человек выбрал сам: их можно открыть вкладкой и до отправки. */
const picked = new Set<string>();

// диктовка (U-02): окно пишет звук, демон распознаёт; запись после этого удаляется
const MIC_CLOSED = {
  problem: `macOS не даёт доступ к микрофону. Включи ${APP_NAME} в настройках: Конфиденциальность → Микрофон.`,
  need: "permission",
};
ipcMain.handle("harness:voice:start", async () => {
  const r = await browser.prepareVoice();
  if (r.problem) return r;
  return (await systemPreferences.askForMediaAccess("microphone")) ? {} : MIC_CLOSED;
});
ipcMain.on("harness:voice:keep", () => void browser.prepareVoice().catch(() => {}));
ipcMain.handle("harness:voice:text", async (_e, wav: unknown, chat: unknown, draft: unknown) => {
  const path = pasted.saveVoice(wav);
  try {
    return await browser.dictate({
      path,
      ...(typeof chat === "string" ? { threadId: chat } : {}),
      ...(typeof draft === "string" ? { draft: draft.slice(-10_000) } : {}),
    });
  } finally {
    rmSync(path, { force: true });
  }
});
ipcMain.handle("harness:voice:file", (_e, wav: unknown) => {
  const file = pasted.saveVoice(wav);
  picked.add(file);
  return file;
});
ipcMain.on("harness:voice:settings", () => {
  void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
});
/** Что можно странице самого окна: слушать микрофон и класть текст в буфер. Остальным — ничего. */
function guardWindow(): void {
  const own = (wc: Electron.WebContents | null) =>
    BrowserWindow.getAllWindows().some((w) => w.webContents === wc);
  session.defaultSession.setPermissionRequestHandler((wc, permission, allow, details) => {
    const sound = permission === "media" && "mediaTypes" in details && !details.mediaTypes?.includes("video");
    allow(own(wc) && (sound || permission === "clipboard-sanitized-write"));
  });
  session.defaultSession.setPermissionCheckHandler(
    (wc, permission, _origin, details) =>
      own(wc) &&
      ((permission === "media" && details.mediaType !== "video") ||
        permission === "clipboard-sanitized-write"),
  );
  session.defaultSession.setDevicePermissionHandler(() => false);
}

// документы вкладками рядом с чатом (U-04)
const documents = new DocViews({
  emit: (event) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send("harness:docs", event);
  },
  allowed: async (chat) => ({
    folder: await browser.folder(chat),
    own: ["attachments", "images"].map((d) => join(harnessHome(), d)),
    picked,
  }),
  convert: (path, as) => browser.preview(path, as),
});
ipcMain.handle("harness:docs:open", (_e, chat: unknown, path: unknown) => documents.open(chat, path));
ipcMain.on("harness:docs:close", (_e, id: unknown) => documents.close(id));
ipcMain.on("harness:docs:place", (e, id: unknown, box: Electron.Rectangle | null) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || !box) return void documents.place();
  void documents.place({ id: String(id), win, bounds: inWindow(e.sender, box) });
});
ipcMain.handle("harness:docs:cover", (_e, id: unknown) => documents.cover(id));
ipcMain.handle("harness:docs:text", (_e, id: unknown) => documents.text(id));
ipcMain.handle("harness:docs:prepare", (_e, id: unknown) => documents.prepare(id));
ipcMain.handle("harness:docs:table", (_e, id: unknown) => documents.table(id));
ipcMain.on("harness:docs:reload", (_e, id: unknown) => documents.reload(id));
ipcMain.handle("harness:docs:online", (_e, id: unknown, on: unknown) => documents.setOnline(id, on));
ipcMain.on("harness:docs:find", (_e, id: unknown, text: unknown, how: unknown) =>
  documents.find(id, text, (how ?? {}) as { back?: boolean; next?: boolean }),
);
ipcMain.handle("harness:docs:outside", (_e, id: unknown) => documents.openOutside(id));
ipcMain.on("harness:docs:reveal", (_e, id: unknown) => documents.reveal(id));
ipcMain.handle("harness:files:pick", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const opts = {
    title: "Файлы для агента",
    properties: ["openFile", "multiSelections"] as Array<"openFile" | "multiSelections">,
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (r.canceled) return [];
  for (const f of r.filePaths) picked.add(f);
  return r.filePaths;
});
// путь сообщает preload, и только для файла, который человек перетащил или вставил
ipcMain.on("harness:files:dropped", (_e, path: unknown) => {
  if (typeof path === "string") picked.add(path);
});
ipcMain.handle("harness:files:paste", (_e, type: unknown, data: unknown) => {
  const file = pasted.save(type, data);
  picked.add(file);
  return file;
});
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
  documents.serveWindow();
  guardWindow();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// демон живёт дольше окна: ход продолжается, окно откроется и догонит его по replay
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
