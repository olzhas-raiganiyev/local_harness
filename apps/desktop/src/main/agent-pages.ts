import { renameSync, rmSync } from "node:fs";
import {
  type BrowserCommand,
  type BrowserEvent,
  BrowserEventName,
  browserRefusal,
  type BrowserEventName as EventName,
} from "@harness/protocol";
import {
  app,
  BaseWindow,
  type DownloadItem,
  type Rectangle,
  type Session,
  session,
  type WebContents,
  WebContentsView,
} from "electron";
import { isClosed, redirectTarget } from "./local-guard.js";
import { PageView, SIZE } from "./page-view.js";

/** Запас на несколько чатов сразу; больше — значит, вкладки забывают закрывать. */
const MAX_TABS = 12;

interface Page {
  wc: WebContents;
  face: PageView;
  /** Чат, в котором человек видит эту страницу. */
  chat: string | undefined;
  /** Изолированные среды, созданные нами: `сессия:номер`. Только в них можно запускать скрипты. */
  worlds: Set<string>;
  /** Локальные узлы, которые человек открыл этой вкладке. */
  local: ReadonlySet<string>;
  /**
   * Может ли страница отправить форму (P5-05). Пока агент только читает — да: его данных на ней нет. Когда
   * начал действовать — только на время действия, которое разрешил человек.
   */
  submit: boolean;
  /** Скачивание, которое разрешил человек; любое другое отменяется. */
  download?: { url: string; take(item: DownloadItem): void } | undefined;
}

/** Страница для панели «Браузер» (P5-06). */
export interface PageInfo {
  chat: string;
  url: string;
  title: string;
  loading: boolean;
  /** Управляет человек, а не агент. */
  human: boolean;
  back: boolean;
}

export interface PanelState {
  pages: PageInfo[];
  /** Адрес последней закрытой страницы каждого чата. */
  last: Record<string, string>;
}

/** Что панели узнать от страниц. */
export interface PanelEvents {
  state(s: PanelState): void;
  /** Человек нажал на страницу, которой управляет агент. */
  nudge(chat: string): void;
  note(chat: string, text: string): void;
}

type Request = Pick<Electron.OnBeforeRequestListenerDetails, "webContentsId" | "resourceType">;

export interface Saved {
  name: string;
  type: string;
  bytes: number;
}

/**
 * Переходы страницы и фреймов проверяем до отправки: форма, которую человек не разрешал, никуда не
 * уходит, а страница остаётся как была. Отмена через webRequest для этого не годится: вместо страницы
 * с заполненной формой появляется страница ошибки (проверено).
 */
const DOCUMENTS = { patterns: [{ resourceType: "Document", requestStage: "Request" }] };
/** Фрейм с чужого сайта стоит, пока для него не включена эта проверка. */
const ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

/** Один ли это сайт: последние две части имени. Ошибка в сторону «один» — лишний вопрос, а не молчание. */
function sameSite(a: string, b: string): boolean {
  const site = (url: string) => URL.parse(url)?.hostname.split(".").slice(-2).join(".") ?? "";
  return site(a) === site(b);
}

/**
 * Фоновая отправка счётчика (BUG-044): форма уходит на чужой сайт через фрейм, которого на странице не
 * видно. Не удалось проверить — значит, не счётчик: спросим.
 */
async function isTracker(wc: WebContents, frameId: string, url: string): Promise<boolean> {
  if (sameSite(url, wc.getURL())) return false;
  const check = async () => {
    const { backendNodeId } = await wc.debugger.sendCommand("DOM.getFrameOwner", { frameId });
    const box = await wc.debugger.sendCommand("DOM.getBoxModel", { backendNodeId }).catch(() => null);
    return !box || box.model.width < 3 || box.model.height < 3;
  };
  const late = new Promise<boolean>((resolve) => setTimeout(resolve, 500, false));
  return await Promise.race([check().catch(() => false), late]);
}

/**
 * Страницы агента (P5-02, D-082). Живут в скрытом окне и в отдельном профиле без входов: он только в
 * памяти и пропадает вместе с приложением. Здесь нет логики — команды приходят от демона, а то, чего
 * нет в списке протокола, не исполняется. Права, файлы и новые окна сайтам не даются. Там, где агент
 * действует, форму методом POST страница отправит только с согласия человека (P5-05).
 *
 * Открыта панель «Браузер» — страница её чата переезжает в окно приложения, и человек может взять
 * управление (P5-06): тогда отправка форм, выбор файла и вопросы страницы — его, а агент ждёт.
 */
export class AgentPages {
  private readonly emit: (e: BrowserEvent) => void;
  private readonly proxy: string | undefined;
  private readonly pages = new Map<string, Page>();
  private window: BaseWindow | undefined;
  private profile: Promise<Session> | undefined;
  private panel: PanelEvents | undefined;
  /** Где сейчас панель и чей чат в ней. */
  private seat: { chat: string; win: BaseWindow; bounds: Rectangle } | undefined;
  private readonly last = new Map<string, string>();
  private telling = false;

  constructor(emit: (e: BrowserEvent) => void, o: { proxy?: string | undefined } = {}) {
    this.emit = emit;
    this.proxy = o.proxy;
    // иначе Electron сам отдаст сайту первый сертификат из Keychain
    app.on("select-client-certificate", (e, wc, _url, _list, choose) => {
      if (![...this.pages.values()].some((p) => p.wc === wc)) return;
      e.preventDefault();
      choose();
    });
  }

  get count(): number {
    return this.pages.size;
  }

  async open(tab: string, local: string[] = [], chat?: string): Promise<void> {
    if (this.pages.has(tab)) throw new Error(`Вкладка ${tab} уже есть`);
    if (this.pages.size >= MAX_TABS) throw new Error(`Открыто слишком много вкладок (${MAX_TABS})`);
    this.profile ??= this.createProfile();
    const view = new WebContentsView({
      webPreferences: {
        session: await this.profile,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        // ролики сами не запускаются: их никто не видит, а память они занимают
        autoplayPolicy: "document-user-activation-required",
      },
    });
    const wc = view.webContents;
    const face = new PageView(view, {
      home: () => this.home(),
      nudge: () => chat && this.panel?.nudge(chat),
    });
    const page: Page = { wc, face, chat, worlds: new Set(), local: new Set(local), submit: true };
    this.pages.set(tab, page);

    wc.setAudioMuted(true);
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(({ url, postBody, referrer }) => {
      // человеку новое окно открываем на этом же месте
      if (page.face.human && /^https?:/i.test(url)) {
        const form = postBody && {
          postData: postBody.data as Electron.UploadRawData[],
          extraHeaders: `Content-Type: ${postBody.contentType}`,
        };
        void wc.loadURL(url, { httpReferrer: referrer, ...form }).catch(() => {});
      } else if (postBody) this.emit({ tab, name: "Host.blocked", params: { url, type: "submit" } });
      else if (/^https?:/i.test(url)) this.emit({ tab, name: "Host.popup", params: { url } });
      return { action: "deny" };
    });
    wc.on("did-navigate", (_e, url, status) => {
      this.emit({ tab, name: "Host.navigated", params: { url, status } });
      this.tell();
    });
    const tell = () => this.tell();
    wc.on("did-navigate-in-page", tell);
    wc.on("page-title-updated", tell);
    wc.on("did-start-loading", tell);
    wc.on("did-stop-loading", tell);
    wc.on("render-process-gone", (_e, d) => this.lost(tab, `страница упала (${d.reason})`));
    wc.on("destroyed", () => this.lost(tab, "страница закрыта"));
    wc.debugger.on("detach", (_e, reason) => this.lost(tab, reason));
    wc.debugger.on("message", (_e, method, params, from) => {
      const command = (name: string, args: object, to: string) =>
        wc.debugger.sendCommand(name, args, to || undefined).catch(() => {});
      if (method === "Fetch.requestPaused") {
        const { requestId, request, frameId } = params as {
          requestId: string;
          request: { url: string; method: string };
          frameId: string;
        };
        const held = request.method !== "GET" && !page.submit && !page.face.human;
        if (!held) {
          void command("Fetch.continueRequest", { requestId }, from);
          return;
        }
        // счётчик рекламы не уходит никуда, но и человека о нём не спрашиваем: это не дело агента
        // фрейм чужого сайта живёт отдельно, и ответа о нём не будет, пока отправка стоит: там спрашиваем всегда
        const quiet = from ? Promise.resolve(false) : isTracker(wc, frameId, request.url);
        void quiet.then((tracker) => {
          if (!tracker)
            this.emit({ tab, name: "Host.blocked", params: { url: request.url, type: "submit" } });
          return command("Fetch.failRequest", { requestId, errorReason: "Aborted" }, from);
        });
        return;
      }
      if (method === "Target.attachedToTarget") {
        const to = String(params.sessionId);
        page.face.frames.add(to);
        // не сразу: событие приходит раньше, чем Chromium ставит фрейм на паузу, и он бы так и остался стоять
        setImmediate(() => {
          if (wc.isDestroyed()) return;
          // команды одной сессии выполняются по порядку
          void command("Fetch.enable", DOCUMENTS, to);
          void command("Page.setInterceptFileChooserDialog", { enabled: !page.face.human }, to);
          void command("Target.setAutoAttach", ATTACH, to);
          void command("Runtime.runIfWaitingForDebugger", {}, to);
        });
      }
      if (method === "Target.detachedFromTarget") page.face.frames.delete(String(params.sessionId));
      if (!BrowserEventName.safeParse(method).success) return;
      this.emit({ tab, name: method as EventName, params, ...(from ? { session: from } : {}) });
    });
    // пока страницы нет вообще, отладчик подключается к временному процессу и сразу теряет его
    try {
      await wc.loadURL("about:blank");
      wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("Fetch.enable", DOCUMENTS);
      await wc.debugger.sendCommand("Target.setAutoAttach", ATTACH);
      // иначе сайт откроет на экране человека окно выбора файла
      await wc.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true });
    } catch (e) {
      this.close(tab);
      throw e;
    }
    await this.arrange();
  }

  close(tab: string): void {
    const p = this.pages.get(tab);
    if (!p) return;
    this.pages.delete(tab);
    const url = p.wc.isDestroyed() ? "" : p.wc.getURL();
    if (p.chat && /^https?:/.test(url)) this.last.set(p.chat, url);
    p.face.remove();
    if (!p.wc.isDestroyed()) p.wc.close();
    void this.arrange();
    if (this.pages.size === 0) {
      this.window?.destroy();
      this.window = undefined;
    }
  }

  closeAll(): void {
    for (const tab of [...this.pages.keys()]) this.close(tab);
  }

  async send(
    tab: string,
    method: BrowserCommand,
    params: Record<string, unknown> = {},
    from?: string,
  ): Promise<unknown> {
    const p = this.pages.get(tab);
    if (!p) throw new Error(`Нет вкладки ${tab}`);
    const world = (id: unknown) => `${from ?? ""}:${String(id)}`;
    const refusal =
      browserRefusal(method, params) ??
      (method === "Runtime.evaluate" && !p.worlds.has(world(params.contextId))
        ? "Эта среда создана не нами или уже закрыта (context)"
        : null);
    if (refusal) throw new Error(refusal);
    const busy = p.face.refusal(method, params);
    if (busy) throw new Error(busy);
    if (method === "Host.allowSubmit") {
      p.submit = params.allow === true;
      return {};
    }
    // как подключать фреймы, решаем здесь: иначе фрейм успеет отправить форму до проверки
    const args = method === "Target.setAutoAttach" ? ATTACH : params;
    const command = (a: object) => p.wc.debugger.sendCommand(method, a, from);
    if (method === "Input.dispatchMouseEvent") return await p.face.mouse(params, command);
    const r = (await command(args)) as { executionContextId?: number };
    if (method === "Page.createIsolatedWorld") p.worlds.add(world(r.executionContextId));
    return r;
  }

  /** Скачать адрес в `file` — от имени страницы, с её куками. Больше `maxBytes` — отмена. */
  async download(tab: string, url: string, file: string, maxBytes: number): Promise<Saved> {
    const p = this.pages.get(tab);
    if (!p) throw new Error(`Нет вкладки ${tab}`);
    if (p.download) throw new Error("Эта вкладка уже скачивает файл");
    const { wc } = p;
    return await new Promise<Saved>((resolve, reject) => {
      const stop = (e: Error) => {
        p.download = undefined;
        reject(e);
      };
      const timer = setTimeout(() => stop(new Error("Сайт не отдал файл")), 30_000);
      const gone = () => stop(new Error("Страница закрыта"));
      wc.once("destroyed", gone);
      p.download = {
        url,
        take: (item) => {
          clearTimeout(timer);
          // под своим именем файл появится только целым: после отмены Chromium может дописать своё
          const part = `${file}.part`;
          item.setSavePath(part);
          let tooBig = false;
          const measure = () => {
            tooBig ||= Math.max(item.getReceivedBytes(), item.getTotalBytes()) > maxBytes;
            if (tooBig) item.cancel();
          };
          item.on("updated", measure);
          item.once("done", (_e, state) => {
            p.download = undefined;
            if (!wc.isDestroyed()) wc.off("destroyed", gone);
            const bytes = item.getReceivedBytes();
            if (state === "completed" && bytes <= maxBytes) {
              try {
                renameSync(part, file);
              } catch (e) {
                reject(e as Error);
                return;
              }
              resolve({ name: item.getFilename(), type: item.getMimeType(), bytes });
              return;
            }
            // небольшой файл успевает докачаться раньше, чем мы его отменим
            rmSync(part, { force: true });
            const why =
              tooBig || bytes > maxBytes
                ? `Файл больше ${Math.round(maxBytes / 1024 / 1024)} МБ`
                : "Скачивание оборвалось";
            reject(new Error(why));
          });
          measure();
        },
      };
      wc.downloadURL(url);
    });
  }

  // ───────────────────────── панель «Браузер» (P5-06) ─────────────────────────

  listen(panel: PanelEvents): void {
    this.panel = panel;
  }

  state(): PanelState {
    const chats = new Set([...this.pages.values()].flatMap((p) => (p.chat ? [p.chat] : [])));
    const pages = [...chats].flatMap((chat) => {
      const p = this.current(chat);
      if (!p || p.wc.isDestroyed()) return [];
      const url = p.wc.getURL();
      // первая страница вкладки — пустая: показывать ещё нечего
      if (!/^https?:/.test(url)) return [];
      const title = p.wc.getTitle();
      const { navigationHistory: h } = p.wc;
      // «Назад» на пустую страницу вкладки не ведёт
      const back = h.canGoBack() && /^https?:/.test(h.getEntryAtIndex(h.getActiveIndex() - 1)?.url ?? "");
      return [{ chat, url, title, loading: p.wc.isLoading(), human: p.face.human, back }];
    });
    return { pages, last: Object.fromEntries(this.last) };
  }

  /** Панель чата открыта и стоит здесь; без `at` — закрыта. */
  async place(at?: { chat: string; win: BaseWindow; bounds: Rectangle }): Promise<void> {
    this.seat = at;
    await this.arrange();
  }

  /** Окна больше нет: страницы — в скрытое, управление — агенту. */
  async leave(): Promise<void> {
    await this.place();
    for (const p of this.pages.values()) if (p.chat && p.face.human) await this.control(p.chat, false);
  }

  /** Снимок страницы, а сама она на время убрана: под ней меню или вопрос окна. */
  async cover(chat: string): Promise<string | null> {
    return (await this.current(chat)?.face.cover()) ?? null;
  }

  /** Кто управляет страницей чата. */
  async control(chat: string, human: boolean): Promise<void> {
    const found = [...this.pages].find(([, p]) => p === this.current(chat));
    if (!found) return;
    const [tab, p] = found;
    await p.face.control(human);
    this.emit({ tab, name: "Host.control", params: { human } });
    this.tell();
  }

  /** Кнопки панели; пока управляет агент, они не действуют. */
  go(chat: string, where: "back" | "reload"): void {
    const p = this.current(chat);
    if (!p?.face.human) return;
    if (where === "back") p.wc.navigationHistory.goBack();
    else p.wc.reload();
  }

  /** Забыть всё: страницы, куки, входы, кэш. */
  async clear(): Promise<void> {
    for (const tab of [...this.pages.keys()]) this.lost(tab, "пользователь очистил данные браузера");
    this.last.clear();
    const s = await this.profile;
    await s?.clearData();
    await s?.clearAuthCache();
    this.tell();
  }

  /** Страница чата, которую видит человек: первая открытая — та, на которой агент действует. */
  private current(chat: string): Page | undefined {
    return [...this.pages.values()].find((p) => p.chat === chat);
  }

  private async arrange(): Promise<void> {
    const { seat } = this;
    const shown = seat && this.current(seat.chat);
    // переезд каждой страницы начинается сразу, поэтому два вызова подряд друг другу не мешают
    const moves = [...this.pages.values()].filter((p) => p !== shown).map((p) => p.face.hide());
    if (shown && seat) moves.push(shown.face.show(seat.win, seat.bounds));
    await Promise.all(moves);
    this.tell();
  }

  /** Событий при загрузке много, панели хватит одного на все. */
  private tell(): void {
    if (this.telling) return;
    this.telling = true;
    setTimeout(() => {
      this.telling = false;
      this.panel?.state(this.state());
    }, 30);
  }

  private home(): BaseWindow {
    this.window ??= new BaseWindow({ show: false, ...SIZE });
    return this.window;
  }

  private lost(tab: string, reason: string): void {
    if (!this.pages.has(tab)) return;
    this.close(tab);
    this.emit({ tab, name: "Host.closed", params: { reason } });
  }

  /**
   * Локальные адреса закрыты всему, что делает страница: переходам, перенаправлениям, фреймам,
   * картинкам, скриптам и WebSocket (P5-04). Через `proxy` имена узнаёт он, а не этот Mac.
   */
  private closeLocal(s: Session): void {
    const lookup = this.proxy
      ? undefined
      : async (host: string) => (await s.resolveHost(host)).endpoints.map((e) => e.address);
    const decide = (url: string, d: Request, done: (r: { cancel: boolean }) => void) => {
      const [tab, page] = [...this.pages].find(([, p]) => p.wc.id === d.webContentsId) ?? [];
      isClosed(url, page?.local, lookup).then(
        (closed) => {
          if (closed && tab) this.emit({ tab, name: "Host.blocked", params: { url, type: d.resourceType } });
          done({ cancel: closed });
        },
        () => done({ cancel: true }),
      );
    };
    s.webRequest.onBeforeRequest((d, done) => decide(d.url, d, done));
    // При перенаправлении Electron отправляет новый запрос, не дожидаясь ответа onBeforeRequest, и часть
    // запросов уходила вопреки отказу (BUG-040). Поэтому решаем раньше — по адресу в самом ответе
    s.webRequest.onHeadersReceived((d, done) => {
      const to = redirectTarget(d);
      if (to === undefined) done({});
      else decide(to, d, done);
    });
  }

  private async createProfile(): Promise<Session> {
    // без приставки persist: профиль живёт в памяти
    const s = session.fromPartition("agent-pages");
    s.setPermissionRequestHandler((_wc, _permission, allow) => allow(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    this.closeLocal(s);
    // Chromium заводит временный файл ещё до отмены, и только эта настройка уводит его из
    // «Загрузок» человека: session.setDownloadPath и запрет через CDP не помогают (проверено)
    app.setPath("downloads", app.getPath("temp"));
    s.on("will-download", (e, item, wc) => {
      const [tab, page] = [...this.pages].find(([, p]) => p.wc === wc) ?? [];
      const wanted = page?.download;
      if (wanted && item.getURLChain()[0] === wanted.url) {
        wanted.take(item);
        return;
      }
      e.preventDefault();
      if (page?.chat && page.face.human)
        this.panel?.note(
          page.chat,
          `Файл «${item.getFilename()}» не сохранён. Верни управление и попроси агента его скачать.`,
        );
      if (tab)
        this.emit({
          tab,
          name: "Host.download",
          params: { url: item.getURL(), name: item.getFilename(), type: item.getMimeType() },
        });
    });
    // сайтам незачем знать, что это наше приложение: для них это обычный Chromium
    s.setUserAgent(s.getUserAgent().replace(/ (?!Chrome|Safari|AppleWebKit)[\w.-]+\/[\w.-]+(?= )/g, ""));
    if (this.proxy) await s.setProxy({ proxyRules: this.proxy, proxyBypassRules: "<-loopback>" });
    return s;
  }
}
