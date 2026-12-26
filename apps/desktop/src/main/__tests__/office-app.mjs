// Настоящий Electron для office-views.test.ts: документы Office во вкладке. Вместо демона — готовые файлы.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const home = process.env.DOCS_DATA;
app.setPath("userData", join(home, "profile"));
app.dock?.hide();
app.on("window-all-closed", () => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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

async function run() {
  const chat = join(home, "Чат");
  mkdirSync(chat);
  const [word, book, csv] = ["Письмо № 5.docx", "цены.xlsx", "a.csv"].map((n) => join(chat, n));
  writeFileSync(word, "содержимое docx");
  writeFileSync(book, "содержимое xlsx");
  writeFileSync(csv, "a;b\n1;2\n");
  writeFileSync(join(home, "чужой.docx"), "x");
  const [first, second] = ["1.pdf", "2.pdf"].map((n) => join(home, n));
  copyFileSync(process.env.DOCS_PDF, first);
  copyFileSync(process.env.DOCS_PDF2, second);
  const table = join(home, "книга.json");
  writeFileSync(table, JSON.stringify({ sheets: [], styles: [] }));

  const asked = [];
  let answer = { problem: "нужен LibreOffice", need: "libreoffice" };
  const events = [];
  const docs = new DocViews({
    emit: (e) => events.push(e),
    allowed: async () => ({ folder: chat, own: [], picked: new Set() }),
    convert: async (path, as) => {
      asked.push(`${as} ${path.split("/").pop()}`);
      if (answer === "связь") throw new Error("связь оборвалась");
      return answer;
    },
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
  const pages = () =>
    seen()[0]
      ?.webContents.mainFrame.framesInSubtree.find((f) => f.url.startsWith("chrome-extension"))
      ?.executeJavaScript(
        "document.querySelector('pdf-viewer').shadowRoot.querySelector('viewer-toolbar').docLength",
      );
  const out = {};

  out.foreign = await docs.open("чат", join(home, "чужой.docx"));
  const doc = await docs.open("чат", word);
  out.kind = doc.kind;
  // пока страницы не готовы, показывать нечего
  out.missing = await docs.prepare(doc.id);
  await docs.place({ id: doc.id, win, bounds });
  out.before = seen().length;
  answer = "связь";
  out.broken = await docs.prepare(doc.id);

  answer = { file: first };
  out.ready = await docs.prepare(doc.id);
  await docs.place({ id: doc.id, win, bounds });
  out.pages = await until(pages);
  const wc = seen()[0].webContents;
  out.url = decodeURIComponent(new URL(wc.getURL()).pathname);
  // сам docx и соседей по этому адресу не взять
  const code = (path) =>
    wc.executeJavaScript(
      `fetch(${JSON.stringify(`tulpar-doc://${doc.id}/${encodeURIComponent(path)}`)}).then((r) => r.status, () => "отказ")`,
    );
  out.others = [await code("Письмо № 5.docx"), await code("цены.xlsx")];

  // агент поправил файл: сначала сигнал окну, новые страницы — после перевода
  events.length = 0;
  writeFileSync(word, "содержимое docx, исправленное");
  await until(() => events.some((e) => e.type === "changed"));
  out.changed = events.filter((e) => e.type === "changed").length;
  const old = await pages();
  answer = { file: second };
  await docs.prepare(doc.id);
  out.after = await until(async () => {
    const n = await pages();
    return n && n !== old ? n : undefined;
  });

  const sheet = await docs.open("чат", book);
  answer = { file: table };
  out.table = await docs.table(sheet.id);
  out.notTable = await docs.table(doc.id);
  const plain = await docs.open("чат", csv);
  out.csv = [plain.kind, (await docs.text(plain.id)).text, (await docs.prepare(plain.id)).problem];
  out.asked = asked;
  docs.closeAll();
  out.left = seen().length;
  return out;
}

run()
  .catch((e) => ({ error: String(e?.stack ?? e) }))
  .then((r) => {
    process.stdout.write(`ИТОГ ${JSON.stringify(r)}\n`, () => app.exit(0));
  });
