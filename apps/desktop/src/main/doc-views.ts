import { randomBytes } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { Workbook } from "@harness/protocol";
import {
  type BrowserWindow,
  nativeImage,
  protocol,
  type Rectangle,
  type Session,
  session,
  shell,
  type WebContents,
  WebContentsView,
} from "electron";
import {
  type Allowed,
  canOpenOutside,
  type DocKind,
  type DocPlace,
  type DocText,
  docKind,
  docName,
  docPath,
  findDoc,
  findResource,
  isTextTable,
  needsConversion,
  type OfficeKind,
  officeKind,
  readText,
  serveFile,
  TABLE_LIMIT,
} from "./doc-files.js";
import { isClosed, redirectTarget } from "./local-guard.js";

export const DOC_SCHEME = "tulpar-doc";
/** Страниц документов в памяти; старые закрываем, при возврате на вкладку они откроются снова. */
const MAX_LIVE = 4;
/** Файл пишут по частям: ждём, пока размер перестанет меняться. */
const SETTLE_MS = 250;
const PICTURE = 2400;
/**
 * С открытой сетью страница теряет свой адрес: соседние файлы она показать может, а прочитать и отправить
 * — нет. Без сети это ограничение не нужно, и работают localStorage и остальное.
 */
const ONLINE_POLICY = "sandbox allow-scripts allow-modals allow-popups";

export interface DocInfo {
  id: string;
  chat: string;
  name: string;
  path: string;
  kind: DocKind | OfficeKind;
  /** Адрес для картинки, звука и видео в самом окне. */
  url: string;
  /** Меняется вместе с файлом. */
  version: string;
  /** Есть программа, в которой его можно открыть без риска что-то запустить. */
  outside: boolean;
}

/** Почему документ Office не показать и чего для этого не хватает. */
export interface DocProblem {
  problem: string;
  need?: "libreoffice" | "docs" | undefined;
}
/** Перевод документа Office демоном: путь к готовому PDF или книге. */
export type Convert = (path: string, as: "pdf" | "table") => Promise<{ file: string } | DocProblem>;

export type DocEvent =
  | { type: "changed"; id: string; version: string }
  | { type: "gone"; id: string }
  /** Страница просила интернет, а он закрыт. */
  | { type: "blocked"; id: string; host: string }
  | { type: "link"; id: string; url: string }
  | { type: "found"; id: string; count: number; now: number }
  /** ⌘F внутри документа. */
  | { type: "find"; id: string };

interface Doc {
  id: string;
  chat: string;
  /** Как файл назвало окно: до раскрытия ссылок. */
  path: string;
  kind: DocKind | OfficeKind;
  place: DocPlace;
  /** Готовый PDF документа Office. */
  pdf?: string;
  version: string;
  online: boolean;
  /** Файлы, которые страница уже брала: изменился один из них — обновляем. */
  used: Set<string>;
  watchers: Map<string, FSWatcher>;
  live?: { view: WebContentsView; win: BrowserWindow } | undefined;
  /** Страница загружается: фокус она сейчас берёт сама, а не по просьбе человека. */
  loading: boolean;
}

/** До готовности приложения: иначе у страниц не будет ни своего адреса, ни перемотки видео. */
export function registerDocScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: DOC_SCHEME,
      privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
    },
  ]);
}

/**
 * Документы вкладками рядом с чатом (U-04, D-092). PDF и HTML — отдельные страницы Chromium в песочнице,
 * без доступа к приложению и к сети; остальное рисует окно, а байты берёт отсюда по адресу
 * `tulpar-doc://<номер документа>/…`. Путь проверяет главный процесс, окну на слово не верим.
 * Word, PowerPoint и Excel переводит демон в песочнице (U-05, D-093).
 */
export class DocViews {
  private readonly emit: (e: DocEvent) => void;
  private readonly allowed: (chat: string) => Promise<Allowed>;
  private readonly convert: Convert;
  private readonly proxy: string | undefined;
  private readonly docs = new Map<string, Doc>();
  private readonly sessions = new Map<boolean, Promise<Session>>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  /** Чья страница сейчас в панели. */
  private shown: Doc | undefined;

  /** `proxy` — для тестов: имена сайтов узнаёт он, а не этот Mac (как у AgentPages). */
  constructor(o: {
    emit: (e: DocEvent) => void;
    allowed: (chat: string) => Promise<Allowed>;
    convert?: Convert;
    proxy?: string;
  }) {
    this.emit = o.emit;
    this.allowed = o.allowed;
    this.convert = o.convert ?? (async () => ({ problem: "Переводить документы здесь некому" }));
    this.proxy = o.proxy;
  }

  /** После app.whenReady: окно берёт отсюда картинки, звук и видео, и только сам файл. */
  serveWindow(): void {
    protocol.handle(DOC_SCHEME, async (req) => {
      const doc = this.docs.get(new URL(req.url).hostname);
      if (!doc || !["image", "audio", "video"].includes(doc.kind)) return refuse();
      if (!needsConversion(doc.place.file)) return await answer(doc.place.file, req.headers.get("range"));
      const size = { width: PICTURE, height: PICTURE };
      const image = await nativeImage.createThumbnailFromPath(doc.place.file, size).catch(() => null);
      if (!image || image.isEmpty()) return refuse();
      return new Response(new Uint8Array(image.toPNG()), { headers: { "content-type": "image/png" } });
    });
  }

  /** Открыть файл из папки чата; null — здесь его не показать. */
  async open(chat: unknown, path: unknown): Promise<DocInfo | null> {
    if (typeof chat !== "string" || typeof path !== "string") return null;
    const kindOf = (p: string) => docKind(p) ?? officeKind(p);
    const place = kindOf(path) && (await findDoc(path, await this.allowed(chat)));
    const kind = place && kindOf(place.file); // у ссылки имя может быть каким угодно
    if (!place || !kind) return null;
    const same = [...this.docs.values()].find((d) => d.chat === chat && d.place.file === place.file);
    if (same) return this.info(same);
    const doc: Doc = {
      id: randomBytes(12).toString("hex"),
      chat,
      path,
      kind,
      place,
      version: await versionOf(place.file),
      online: false,
      used: new Set([place.file]),
      watchers: new Map(),
      loading: false,
    };
    this.docs.set(doc.id, doc);
    this.follow(doc, place.file);
    return this.info(doc);
  }

  close(id: unknown): void {
    const doc = this.docs.get(String(id));
    if (!doc) return;
    this.docs.delete(doc.id);
    for (const w of doc.watchers.values()) w.close();
    clearTimeout(this.pending.get(doc.id));
    this.pending.delete(doc.id);
    this.drop(doc);
  }

  /** Окно закрыли или перезагрузили: его вкладок больше нет. */
  closeAll(): void {
    for (const id of [...this.docs.keys()]) this.close(id);
  }

  /** Поставить страницу документа на место панели; без аргумента — убрать. */
  async place(at?: { id: string; win: BrowserWindow; bounds: Rectangle }): Promise<void> {
    const doc = at && this.docs.get(at.id);
    if (this.shown !== doc) this.shown?.live?.view.setVisible(false);
    this.shown = undefined;
    if (!at || !doc || !(doc.kind === "pdf" || doc.kind === "html" || doc.pdf)) return;
    this.shown = doc;
    const view = doc.live?.view ?? (await this.create(doc, at.win));
    // пока страница создавалась, вкладку могли переключить или закрыть
    if (this.shown !== doc || doc.live?.view !== view) return;
    this.docs.delete(doc.id);
    this.docs.set(doc.id, doc); // последняя показанная — последней и закроется
    view.setBounds(at.bounds);
    view.setVisible(true);
  }

  /** Поверх документа открылось меню или вопрос: убрать его, а на место поставить снимок. */
  async cover(id: unknown): Promise<string | null> {
    const view = this.docs.get(String(id))?.live?.view;
    if (!view) return null;
    const image = await view.webContents.capturePage().catch(() => undefined);
    view.setVisible(false);
    return image && !image.isEmpty() ? image.toDataURL() : null;
  }

  async text(id: unknown): Promise<DocText | null> {
    const doc = this.docs.get(String(id));
    if (doc && isTextTable(doc.place.file)) return await readText(doc.place.file, TABLE_LIMIT);
    const readable = doc && (/^(html|markdown|text)$/.test(doc.kind) || /\.svg$/i.test(doc.place.file));
    return readable ? await readText(doc.place.file) : null;
  }

  /** Приготовить PDF документа Office; null — готов, страницу можно показывать. */
  async prepare(id: unknown): Promise<DocProblem | null> {
    const doc = this.docs.get(String(id));
    if (!doc || !officeKind(doc.place.file) || isTextTable(doc.place.file)) return NOT_HERE;
    const made = await this.converted(doc, "pdf");
    if ("problem" in made) return made;
    if (doc.pdf !== made.file) {
      doc.pdf = made.file;
      // страница прежняя: просмотрщик остаётся на том же листе
      doc.live?.view.webContents.reload();
    }
    return null;
  }

  /** Книга Excel для таблицы в окне. */
  async table(id: unknown): Promise<Workbook | DocProblem> {
    const doc = this.docs.get(String(id));
    if (doc?.kind !== "table" || isTextTable(doc.place.file)) return NOT_HERE;
    const made = await this.converted(doc, "table");
    return "problem" in made ? made : (JSON.parse(await readFile(made.file, "utf8")) as Workbook);
  }

  reload(id: unknown): void {
    this.docs.get(String(id))?.live?.view.webContents.reload();
  }

  /** Открыть или закрыть странице интернет. Страница новая: в старой могло остаться прочитанное. */
  async setOnline(id: unknown, on: unknown): Promise<void> {
    const doc = this.docs.get(String(id));
    if (doc?.kind !== "html" || doc.online === (on === true)) return;
    doc.online = on === true;
    const at = this.shown === doc && doc.live && { win: doc.live.win, bounds: doc.live.view.getBounds() };
    this.drop(doc);
    if (at) await this.place({ id: doc.id, ...at });
  }

  find(id: unknown, text: unknown, how: { back?: boolean; next?: boolean } = {}): void {
    const wc = this.docs.get(String(id))?.live?.view.webContents;
    if (!wc) return;
    if (typeof text !== "string" || !text) wc.stopFindInPage("clearSelection");
    else wc.findInPage(text, { forward: !how.back, findNext: !how.next });
  }

  async openOutside(id: unknown): Promise<string> {
    const doc = this.docs.get(String(id));
    if (!doc || !canOpenOutside(doc.place.file)) return "Этот файл здесь открыть нельзя";
    return await shell.openPath(doc.place.file);
  }

  reveal(id: unknown): void {
    const doc = this.docs.get(String(id));
    if (doc) shell.showItemInFolder(doc.place.file);
  }

  // ───────────────────────── внутреннее ─────────────────────────

  private async converted(doc: Doc, as: "pdf" | "table"): Promise<{ file: string } | DocProblem> {
    return await this.convert(doc.place.file, as).catch((e: Error) => ({ problem: e.message }));
  }

  private info(d: Doc): DocInfo {
    return {
      id: d.id,
      chat: d.chat,
      name: docName(d.place),
      path: d.path,
      kind: d.kind,
      url: `${DOC_SCHEME}://${d.id}${docPath(d.place)}`,
      version: d.version,
      outside: canOpenOutside(d.place.file),
    };
  }

  private drop(doc: Doc): void {
    const { live } = doc;
    doc.live = undefined;
    if (this.shown === doc) this.shown = undefined;
    if (!live) return;
    if (!live.win.isDestroyed()) live.win.contentView.removeChildView(live.view);
    // при закрытии окна страница исчезает раньше
    if (live.view.webContents && !live.view.webContents.isDestroyed()) live.view.webContents.close();
  }

  private async create(doc: Doc, win: BrowserWindow): Promise<WebContentsView> {
    const s = await this.sessionFor(doc.online);
    if (doc.live) return doc.live.view;
    const view = new WebContentsView({
      webPreferences: {
        session: s,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // просмотрщик PDF внутри Chromium — это плагин
        plugins: this.isPdf(doc),
        safeDialogs: true,
        spellcheck: false,
        autoplayPolicy: "document-user-activation-required",
      },
    });
    doc.live = { view, win };
    view.setBackgroundColor("#ffffff");
    view.setVisible(false);
    this.guard(doc, view.webContents, win);
    win.contentView.addChildView(view);
    const others = [...this.docs.values()].filter((d) => d.live && d !== doc);
    for (const old of others.slice(0, Math.max(0, others.length - MAX_LIVE + 1))) this.drop(old);
    // у документа Office адрес оканчивается на .pdf: под этим именем его и сохранят
    const url = doc.pdf
      ? `${DOC_SCHEME}://${doc.id}/${encodeURIComponent(pdfName(doc))}`
      : this.info(doc).url;
    view.webContents.loadURL(url + (this.isPdf(doc) ? "#navpanes=0&view=FitH" : "")).catch(() => {});
    return view;
  }

  private isPdf(doc: Doc): boolean {
    return doc.kind === "pdf" || doc.pdf !== undefined;
  }

  private guard(doc: Doc, wc: WebContents, win: BrowserWindow): void {
    const mine = (url: string) => {
      const u = URL.parse(url);
      return u?.protocol === `${DOC_SCHEME}:` && u.hostname === doc.id;
    };
    const link = (url: string) => {
      if (/^(https?|mailto):/i.test(url)) this.emit({ type: "link", id: doc.id, url });
    };
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(({ url }) => {
      if (mine(url)) void wc.loadURL(url).catch(() => {});
      else link(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (e) => {
      if (mine(e.url)) return;
      e.preventDefault();
      link(e.url);
    });
    // «Точно уйти со страницы?» помешало бы обновить её после правки агента
    wc.on("will-prevent-unload", (e) => e.preventDefault());
    wc.on("did-start-loading", () => {
      doc.loading = true;
    });
    wc.on("did-stop-loading", () => setTimeout(() => (doc.loading = false), SETTLE_MS));
    // страница при загрузке сама забирает фокус, и набранное в чате пропадало бы (как у PageView)
    wc.on("focus", () => {
      if (doc.loading && !win.isDestroyed() && win.isFocused()) win.webContents.focus();
    });
    wc.on("before-mouse-event", (_e, m) => {
      if (m.type === "mouseDown") doc.loading = false;
    });
    wc.on("before-input-event", (e, k) => {
      if (k.type !== "keyDown" || !k.meta || k.code !== "KeyF") return;
      e.preventDefault();
      if (win.isFocused()) win.webContents.focus();
      this.emit({ type: "find", id: doc.id });
    });
    wc.on("found-in-page", (_e, r) => {
      if (r.finalUpdate)
        this.emit({ type: "found", id: doc.id, count: r.matches, now: r.activeMatchOrdinal });
    });
  }

  /** Две среды, обе только в памяти: закрытая и с интернетом. */
  private sessionFor(online: boolean): Promise<Session> {
    let s = this.sessions.get(online);
    if (!s) {
      s = this.createSession(online);
      this.sessions.set(online, s);
    }
    return s;
  }

  private async createSession(online: boolean): Promise<Session> {
    const s = session.fromPartition(online ? "documents-online" : "documents");
    s.setPermissionRequestHandler((_wc, _permission, allow) => allow(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    s.protocol.handle(DOC_SCHEME, async (req) => {
      const url = new URL(req.url);
      const doc = this.docs.get(url.hostname);
      if (!doc || doc.online !== online) return refuse();
      const own = doc.pdf && asksPdf(doc, url.pathname) ? doc.pdf : null;
      const file = own ?? (officeKind(doc.place.file) ? null : await findResource(doc.place, url.pathname));
      if (!file) return refuse();
      if (doc.kind === "html") this.follow(doc, file);
      return await answer(
        file,
        req.headers.get("range"),
        online ? { "content-security-policy": ONLINE_POLICY } : {},
      );
    });
    const docOf = (wcId: number | undefined) =>
      [...this.docs.values()].find((d) => d.live?.view.webContents?.id === wcId);
    if (online) {
      if (this.proxy) await s.setProxy({ proxyRules: this.proxy, proxyBypassRules: "<-loopback>" });
      const lookup = this.proxy
        ? undefined
        : async (host: string) => (await s.resolveHost(host)).endpoints.map((e) => e.address);
      const decide = (url: string, done: (r: { cancel: boolean }) => void) =>
        void isClosed(url, undefined, lookup).then(
          (cancel) => done({ cancel }),
          () => done({ cancel: true }),
        );
      s.webRequest.onBeforeRequest((d, done) => decide(d.url, done));
      s.webRequest.onHeadersReceived((d, done) => {
        const to = redirectTarget(d);
        if (to === undefined) done({});
        else decide(to, done);
      });
    } else {
      // запросы отменяем сами, а прокси в никуда закрывает остальное: узнавание имён, WebRTC, WebTransport
      await s.setProxy({ proxyRules: "127.0.0.1:1", proxyBypassRules: "<-loopback>" });
      s.webRequest.onBeforeRequest((d, done) => {
        const url = URL.parse(d.url);
        const net = !url || /^(https?|wss?|ftp|file):$/.test(url.protocol);
        const doc = net ? docOf(d.webContentsId) : undefined;
        if (doc && url?.hostname) this.emit({ type: "blocked", id: doc.id, host: url.hostname });
        done({ cancel: net });
      });
    }
    // сохраняет только человек: macOS спросит, куда. Два окна сразу страница открыть не может
    let saving = false;
    s.on("will-download", (e, item, wc) => {
      const doc = docOf(wc?.id);
      if (!doc || saving) return e.preventDefault();
      saving = true;
      item.setSaveDialogOptions({ defaultPath: join(dirname(doc.place.file), item.getFilename()) });
      item.once("done", () => (saving = false));
    });
    return s;
  }

  /** Следим за папкой, а не за файлом: агент и Excel записывают новый файл на место старого. */
  private follow(doc: Doc, file: string): void {
    doc.used.add(file);
    const dir = dirname(file);
    if (doc.watchers.has(dir)) return;
    try {
      const w = watch(dir, (_event, name) => {
        if (name === null || doc.used.has(join(dir, name))) this.touched(doc);
      });
      w.on("error", () => w.close());
      doc.watchers.set(dir, w);
    } catch {
      // папку уже удалили — вкладка просто не обновится сама
    }
  }

  private touched(doc: Doc): void {
    clearTimeout(this.pending.get(doc.id));
    this.pending.set(
      doc.id,
      setTimeout(() => void this.refresh(doc), SETTLE_MS),
    );
  }

  private async refresh(doc: Doc): Promise<void> {
    const before = await versionOf(...doc.used);
    await new Promise((r) => setTimeout(r, SETTLE_MS / 2));
    if (this.docs.get(doc.id) !== doc) return;
    if (before !== (await versionOf(...doc.used))) return this.touched(doc);
    if (!(await stat(doc.place.file).catch(() => null))) return this.emit({ type: "gone", id: doc.id });
    if (doc.version === before) return;
    doc.version = before;
    // PDF документа Office обновит окно: сначала его надо перевести заново
    if (!doc.pdf) doc.live?.view.webContents.reload();
    this.emit({ type: "changed", id: doc.id, version: before });
  }
}

const NOT_HERE: DocProblem = { problem: "Этот файл здесь так не показать" };

const pdfName = (doc: Doc) => `${basename(doc.place.file, extname(doc.place.file))}.pdf`;

/** Это адрес готового PDF? Сравниваем раскрытым: Chromium записывает его по-своему. */
function asksPdf(doc: Doc, pathname: string): boolean {
  try {
    return decodeURIComponent(pathname) === `/${pdfName(doc)}`;
  } catch {
    return false;
  }
}

const refuse = () => new Response("Нет такого файла", { status: 404 });

async function answer(
  file: string,
  range: string | null,
  headers?: Record<string, string>,
): Promise<Response> {
  try {
    return await serveFile(file, range, headers);
  } catch {
    return refuse();
  }
}

async function versionOf(...files: string[]): Promise<string> {
  const all = await Promise.all(files.map((f) => stat(f).catch(() => null)));
  return all.map((s) => (s ? `${s.mtimeMs}-${s.size}` : "нет")).join("|");
}
