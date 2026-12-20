// Preload (CommonJS: так требует sandbox: true). Рендереру — только два вызова, без доступа к Node.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("harness", {
  connection: () => ipcRenderer.invoke("harness:connection"),
  pickFolder: () => ipcRenderer.invoke("harness:pickFolder"),
});
