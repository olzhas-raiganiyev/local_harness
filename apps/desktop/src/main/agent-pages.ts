import {
  type BrowserCommand,
  type BrowserEvent,
  BrowserEventName,
  browserRefusal,
  type BrowserEventName as EventName,
} from "@harness/protocol";
import { app, BaseWindow, type DownloadItem, type Session, session, WebContentsView } from "electron";
import { isClosed } from "./local-guard.js";

/** Размер страницы: обычный ноутбук, чтобы сайты не показывали мобильную вёрстку. */
const SIZE = { width: 1280, height: 900 };
/** Запас на несколько чатов сразу; больше — значит, вкладки забывают закрывать. */
const MAX_TABS = 12;

interface Page {
  view: WebContentsView;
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

/**
 * Страницы агента (P5-02, D-082). Живут в скрытом окне и в отдельном профиле без входов: он только в
 * памяти и пропадает вместе с приложением. Здесь нет логики — команды приходят от демона, а то, чего
 * нет в списке протокола, не исполняется. Права, файлы и новые окна сайтам не даются. Там, где агент
 * действует, форму методом POST страница отправит только с согласия человека (P5-05).
 */
export class AgentPages {
  private readonly emit: (e: BrowserEvent) => void;
  private readonly proxy: string | undefined;
  private readonly pages = new Map<string, Page>();
  private window: BaseWindow | undefined;
  private profile: Promise<Session> | undefined;

  constructor(emit: (e: BrowserEvent) => void, o: { proxy?: string | undefined } = {}) {
    this.emit = emit;
    this.proxy = o.proxy;
    // иначе Electron сам отдаст сайту первый сертификат из Keychain
    app.on("select-client-certificate", (e, wc, _url, _list, choose) => {
      if (![...this.pages.values()].some((p) => p.view.webContents === wc)) return;
      e.preventDefault();
      choose();
    });
  }

  get count(): number {
    return this.pages.size;
  }

  async open(tab: string, local: string[] = []): Promise<void> {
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
    const page: Page = { view, worlds: new Set(), local: new Set(local), submit: true };
    this.pages.set(tab, page);
    this.window ??= new BaseWindow({ show: false, ...SIZE });
    this.window.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, ...SIZE });

    wc.setAudioMuted(true);
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(({ url, postBody }) => {
      if (postBody) this.emit({ tab, name: "Host.blocked", params: { url, type: "submit" } });
      else if (/^https?:/i.test(url)) this.emit({ tab, name: "Host.popup", params: { url } });
      return { action: "deny" };
    });
    wc.on("did-navigate", (_e, url, status) =>
      this.emit({ tab, name: "Host.navigated", params: { url, status } }),
    );
    wc.on("render-process-gone", (_e, d) => this.lost(tab, `страница упала (${d.reason})`));
    wc.on("destroyed", () => this.lost(tab, "страница закрыта"));
    wc.debugger.on("detach", (_e, reason) => this.lost(tab, reason));
    wc.debugger.on("message", (_e, method, params, from) => {
      const command = (name: string, args: object, to: string) =>
        wc.debugger.sendCommand(name, args, to || undefined).catch(() => {});
      if (method === "Fetch.requestPaused") {
        const { requestId, request } = params as {
          requestId: string;
          request: { url: string; method: string };
        };
        const held = request.method !== "GET" && !page.submit;
        if (held) this.emit({ tab, name: "Host.blocked", params: { url: request.url, type: "submit" } });
        void command(
          held ? "Fetch.failRequest" : "Fetch.continueRequest",
          { requestId, ...(held ? { errorReason: "Aborted" } : {}) },
          from,
        );
        return;
      }
      if (method === "Target.attachedToTarget") {
        const to = String(params.sessionId);
        // не сразу: событие приходит раньше, чем Chromium ставит фрейм на паузу, и он бы так и остался стоять
        setImmediate(() => {
          if (wc.isDestroyed()) return;
          // команды одной сессии выполняются по порядку
          void command("Fetch.enable", DOCUMENTS, to);
          void command("Page.setInterceptFileChooserDialog", { enabled: true }, to);
          void command("Target.setAutoAttach", ATTACH, to);
          void command("Runtime.runIfWaitingForDebugger", {}, to);
        });
      }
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
  }

  close(tab: string): void {
    const p = this.pages.get(tab);
    if (!p) return;
    this.pages.delete(tab);
    this.window?.contentView.removeChildView(p.view);
    if (!p.view.webContents.isDestroyed()) p.view.webContents.close();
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
    if (method === "Host.allowSubmit") {
      p.submit = params.allow === true;
      return {};
    }
    // как подключать фреймы, решаем здесь: иначе фрейм успеет отправить форму до проверки
    const args = method === "Target.setAutoAttach" ? ATTACH : params;
    const r = (await p.view.webContents.debugger.sendCommand(method, args, from)) as {
      executionContextId?: number;
    };
    if (method === "Page.createIsolatedWorld") p.worlds.add(world(r.executionContextId));
    return r;
  }

  /** Скачать адрес в `file` — от имени страницы, с её куками. Больше `maxBytes` — отмена. */
  async download(tab: string, url: string, file: string, maxBytes: number): Promise<Saved> {
    const p = this.pages.get(tab);
    if (!p) throw new Error(`Нет вкладки ${tab}`);
    if (p.download) throw new Error("Эта вкладка уже скачивает файл");
    const wc = p.view.webContents;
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
          item.setSavePath(file);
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
            if (state === "completed" && bytes <= maxBytes)
              resolve({ name: item.getFilename(), type: item.getMimeType(), bytes });
            else if (tooBig || bytes > maxBytes)
              reject(new Error(`Файл больше ${Math.round(maxBytes / 1024 / 1024)} МБ`));
            else reject(new Error("Скачивание оборвалось"));
          });
          measure();
        },
      };
      wc.downloadURL(url);
    });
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
    s.webRequest.onBeforeRequest((d, done) => {
      const [tab, page] = [...this.pages].find(([, p]) => p.view.webContents.id === d.webContentsId) ?? [];
      isClosed(d.url, page?.local, lookup).then(
        (closed) => {
          if (closed && tab)
            this.emit({ tab, name: "Host.blocked", params: { url: d.url, type: d.resourceType } });
          done({ cancel: closed });
        },
        () => done({ cancel: true }),
      );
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
      const [tab, page] = [...this.pages].find(([, p]) => p.view.webContents === wc) ?? [];
      const wanted = page?.download;
      if (wanted && item.getURLChain()[0] === wanted.url) {
        wanted.take(item);
        return;
      }
      e.preventDefault();
      if (tab)
        this.emit({
          tab,
          name: "Host.download",
          params: { url: item.getURL(), name: item.getFilename(), type: item.getMimeType() },
        });
    });
    // сайтам незачем знать, что это Local Harness: для них это обычный Chromium
    s.setUserAgent(s.getUserAgent().replace(/ (?!Chrome|Safari|AppleWebKit)[\w.-]+\/[\w.-]+(?= )/g, ""));
    if (this.proxy) await s.setProxy({ proxyRules: this.proxy, proxyBypassRules: "<-loopback>" });
    return s;
  }
}
