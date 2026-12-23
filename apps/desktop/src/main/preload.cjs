// Preload (CommonJS: так требует sandbox: true). Рендереру — узкий набор вызовов, без доступа к Node.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("harness", {
  connection: () => ipcRenderer.invoke("harness:connection"),
  pickFolder: () => ipcRenderer.invoke("harness:pickFolder"),
  // вложения и превью (P4-07)
  files: {
    pathFor: (file) => webUtils.getPathForFile(file),
    pick: () => ipcRenderer.invoke("harness:files:pick"),
    savePasted: (type, data) => ipcRenderer.invoke("harness:files:paste", type, data),
    thumbnail: (path, side) => ipcRenderer.invoke("harness:files:thumbnail", path, side),
    preview: (path) => ipcRenderer.invoke("harness:files:preview", path),
  },
  // терминал (P2-10): открыть shell в папке, ввод, размер, закрыть, поток событий
  terminal: {
    open: (req) => ipcRenderer.invoke("harness:term:open", req),
    write: (id, data) => ipcRenderer.send("harness:term:write", id, data),
    resize: (id, cols, rows) => ipcRenderer.send("harness:term:resize", id, cols, rows),
    close: (id) => ipcRenderer.send("harness:term:close", id),
    onEvent: (cb) => {
      const h = (_e, ev) => cb(ev);
      ipcRenderer.on("harness:term", h);
      return () => ipcRenderer.removeListener("harness:term", h);
    },
  },
});
