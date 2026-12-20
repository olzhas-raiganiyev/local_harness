import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { ensureDaemon } from "./daemon.js";

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    title: "local_harness",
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
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) void win.loadURL(dev);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return win;
}

ipcMain.handle("harness:connection", () => ensureDaemon());
ipcMain.handle("harness:pickFolder", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const opts = {
    title: "Рабочая папка агента",
    properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">,
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : (r.filePaths[0] ?? null);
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
