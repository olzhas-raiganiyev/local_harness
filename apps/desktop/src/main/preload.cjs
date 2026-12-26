// Preload (CommonJS: так требует sandbox: true). Рендереру — узкий набор вызовов, без доступа к Node.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("harness", {
  connection: () => ipcRenderer.invoke("harness:connection"),
  pickFolder: () => ipcRenderer.invoke("harness:pickFolder"),
  // вложения и превью (P4-07)
  files: {
    pathFor: (file) => {
      // подделать файл с путём страница не может: путь есть только у того, что принёс человек
      const path = webUtils.getPathForFile(file);
      if (path) ipcRenderer.send("harness:files:dropped", path);
      return path;
    },
    pick: () => ipcRenderer.invoke("harness:files:pick"),
    savePasted: (type, data) => ipcRenderer.invoke("harness:files:paste", type, data),
    thumbnail: (path, side) => ipcRenderer.invoke("harness:files:thumbnail", path, side),
    preview: (path) => ipcRenderer.invoke("harness:files:preview", path),
  },
  // панель «Браузер» (P5-06): где место под страницу, кто управляет, очистка; сама страница — в main
  browser: {
    state: () => ipcRenderer.invoke("harness:browser:state"),
    place: (chat, box) => ipcRenderer.send("harness:browser:place", chat, box),
    cover: (chat) => ipcRenderer.invoke("harness:browser:cover", chat),
    control: (chat, human) => ipcRenderer.send("harness:browser:control", chat, human),
    go: (chat, where) => ipcRenderer.send("harness:browser:go", chat, where),
    clear: () => ipcRenderer.invoke("harness:browser:clear"),
    onEvent: (cb) => {
      const h = (_e, ev) => cb(ev);
      ipcRenderer.on("harness:browser", h);
      return () => ipcRenderer.removeListener("harness:browser", h);
    },
  },
  // документы вкладками (U-04): страницы PDF и HTML живут в main, здесь — место под них и команды
  docs: {
    open: (chat, path) => ipcRenderer.invoke("harness:docs:open", chat, path),
    close: (id) => ipcRenderer.send("harness:docs:close", id),
    place: (id, box) => ipcRenderer.send("harness:docs:place", id, box),
    cover: (id) => ipcRenderer.invoke("harness:docs:cover", id),
    text: (id) => ipcRenderer.invoke("harness:docs:text", id),
    prepare: (id) => ipcRenderer.invoke("harness:docs:prepare", id),
    table: (id) => ipcRenderer.invoke("harness:docs:table", id),
    reload: (id) => ipcRenderer.send("harness:docs:reload", id),
    online: (id, on) => ipcRenderer.invoke("harness:docs:online", id, on),
    find: (id, text, how) => ipcRenderer.send("harness:docs:find", id, text, how),
    outside: (id) => ipcRenderer.invoke("harness:docs:outside", id),
    reveal: (id) => ipcRenderer.send("harness:docs:reveal", id),
    onEvent: (cb) => {
      const h = (_e, ev) => cb(ev);
      ipcRenderer.on("harness:docs", h);
      return () => ipcRenderer.removeListener("harness:docs", h);
    },
  },
  // журнал (U-06): спросить место и сохранить; сам журнал окно читает у демона
  log: { save: (filter) => ipcRenderer.invoke("harness:log:save", filter) },
  // диктовка (U-02): микрофон слушает само окно, распознаёт демон
  voice: {
    start: () => ipcRenderer.invoke("harness:voice:start"),
    keep: () => ipcRenderer.send("harness:voice:keep"),
    text: (wav, chat, draft) => ipcRenderer.invoke("harness:voice:text", wav, chat, draft),
    file: (wav) => ipcRenderer.invoke("harness:voice:file", wav),
    settings: () => ipcRenderer.send("harness:voice:settings"),
  },
  // уведомления расписания (P6-02): какой чат открыть после нажатия; сами уведомления показывает main
  notices: {
    take: () => ipcRenderer.invoke("harness:notices:take"),
    seen: (threadId) => ipcRenderer.send("harness:notices:seen", threadId),
    onOpen: (cb) => {
      const h = () => cb();
      ipcRenderer.on("harness:notices:open", h);
      return () => ipcRenderer.removeListener("harness:notices:open", h);
    },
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
