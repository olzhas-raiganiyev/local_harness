import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell, webContents } from "electron";
import { devLaunch, ensureDaemon, packagedLaunch } from "./daemon.js";
import { type OpenRequest, TerminalHost } from "./terminal.js";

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
    title: "Local Harness",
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
    if (d.isMainFrame && !d.isSameDocument) terminals.closeOwner(owner);
  });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) void win.loadURL(dev);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return win;
}

// собранный .app запускает демон своим Node (Electron в режиме node), из монорепо — системным
const launch = app.isPackaged ? packagedLaunch(process.resourcesPath, process.execPath) : devLaunch();
ipcMain.handle("harness:connection", () => ensureDaemon(launch));
ipcMain.handle("harness:pickFolder", async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const opts = {
    title: "Рабочая папка агента",
    properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">,
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : (r.filePaths[0] ?? null);
});

ipcMain.handle("harness:term:open", (e, req: OpenRequest) => terminals.open(e.sender.id, req));
ipcMain.on("harness:term:write", (e, id: string, data: string) => terminals.write(e.sender.id, id, data));
ipcMain.on("harness:term:resize", (e, id: string, cols: number, rows: number) =>
  terminals.resize(e.sender.id, id, cols, rows),
);
ipcMain.on("harness:term:close", (e, id: string) => terminals.close(e.sender.id, id));
app.on("before-quit", () => terminals.dispose());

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
