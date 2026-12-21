// Preload (CommonJS: так требует sandbox: true). Рендереру — узкий набор вызовов, без доступа к Node.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("harness", {
  connection: () => ipcRenderer.invoke("harness:connection"),
  pickFolder: () => ipcRenderer.invoke("harness:pickFolder"),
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
