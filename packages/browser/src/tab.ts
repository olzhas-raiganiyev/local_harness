import type { BrowserCommand, BrowserEvent } from "@harness/protocol";
import {
  chooseOption,
  fieldValue,
  findSpot,
  inspectElement,
  prepareField,
  type Spot,
  scrollDown,
  showFrame,
  stayHere,
  type Target,
  throughFrame,
} from "./act-page.js";
import { BrowserError, netError, pageUrl } from "./errors.js";
import type { BrowserHost, Downloaded, SendOptions } from "./host.js";
import { type FrameRead, readPage } from "./read-page.js";
import { assemble, type FrameAt, type FrameTree, framesIn, type Snapshot } from "./snapshot.js";

export interface TabTimes {
  /** Сколько ждать саму страницу; дальше — то, что успело прийти. */
  loadMs: number;
  /** Сколько ещё ждать картинки и рекламу: на тяжёлых сайтах они не заканчиваются никогда. */
  restMs: number;
  /** Сколько после загрузки ждать, пока сеть успокоится. */
  quietMs: number;
  /** Сколько ждать, пока со страницы уйдёт «Загрузка…». */
  busyMs: number;
  /** Сколько после нажатия ждать, что на странице хоть что-то изменится (P5-05). */
  changeMs: number;
  /** Ответ на одну команду: страница может зависнуть. */
  commandMs: number;
}

export const TAB_TIMES: TabTimes = {
  loadMs: 25_000,
  restMs: 4_000,
  quietMs: 2_000,
  busyMs: 6_000,
  changeMs: 2_000,
  commandMs: 10_000,
};

export interface Visit {
  /** Адрес после перенаправлений. */
  url: string;
  status?: number;
  /** Страница не догрузилась за отведённое время. */
  partial: boolean;
}

/** Чем кончилось действие (P5-05). */
export interface Acted {
  snapshot: Snapshot;
  /** Строки страницы до действия. */
  before: string[];
  /** Открылась другая страница. */
  moved: boolean;
  partial: boolean;
  status?: number;
  /** Сайт отдал файл; он не сохранён. */
  file?: OfferedFile;
  /** Вопросы страницы (`alert`, `confirm`) и что им ответили. */
  asked: { text: string; yes: boolean; confirm: boolean }[];
  /** Отправку формы остановило приложение: человек её не разрешал. */
  held?: string;
  /** Сайт просил выбрать файл на Mac. */
  chooser: boolean;
  /** Что теперь в поле, куда вводили. */
  value?: string;
}

export interface OfferedFile {
  url: string;
  name: string;
  type: string;
}

export interface ActOptions {
  signal?: AbortSignal | undefined;
  /** Человек разрешил отправку: форма может уйти, на `confirm` ответ «да». */
  submit?: boolean;
}

const sameLines = (a: string[], b: string[]) => a.length === b.length && a.every((l, i) => l === b[i]);

const localRefusal = (host: string) =>
  `Адрес ведёт на ${host}: это твой Mac или домашняя сеть, для сайтов она закрыта. Обхода нет`;

interface Session {
  /** Главный фрейм сессии: у вкладки — её страница, у фрейма с чужого сайта — он сам. */
  frame?: string;
  /** Ждёт, пока сессии включат нужные события. */
  ready: Promise<unknown>;
}

/** Снимок выше этого только занимает контекст. */
const SHOT_HEIGHT = 900;
const MAX_FRAMES = 12;
const MAX_DEPTH = 3;
const WORLD = "harness";

const abortError = () => new DOMException("Прервано", "AbortError");

/** Одна вкладка агента: открыть адрес, дождаться загрузки, прочитать страницу вместе с фреймами. */
export class Tab {
  readonly id: string;
  private readonly host: BrowserHost;
  private readonly times: TabTimes;
  /** Документ, который сейчас в главном фрейме, и что с ним уже случилось. */
  private loader = "";
  private address = "";
  private readonly life = new Map<string, Set<string>>();
  private frame = "";
  private status: number | undefined;
  private offered: OfferedFile | undefined;
  private gone: string | undefined;
  /** Локальные узлы, куда страницу не пустили: сама она или её части. */
  private closedPage: string | undefined;
  private readonly closedParts = new Set<string>();
  /** Сессии фреймов с чужих сайтов; ключ — id сессии. */
  private readonly sessions = new Map<string, Session>();
  private readonly waiters = new Set<() => void>();
  /** Последний снимок с номерами и следующий свободный номер. */
  private last: Snapshot | undefined;
  private nextRef = 1;
  private guarded = false;
  /** Что случилось за время действия. */
  private started = false;
  private submit = false;
  private asked: Acted["asked"] = [];
  private stopped: string | undefined;
  private popup: string | undefined;
  private chooser = false;
  /** Страницей управляет человек (P5-06). */
  private taken = false;
  private changed = false;

  constructor(host: BrowserHost, id: string, times: Partial<TabTimes> = {}) {
    this.host = host;
    this.id = id;
    this.times = { ...TAB_TIMES, ...times };
  }

  /** Создать вкладку в окне. События к этому моменту уже должны доходить до `handle`. */
  async start(signal?: AbortSignal, local: string[] = [], chat?: string): Promise<void> {
    await this.host.open(this.id, signal, local, chat);
    await this.watch(undefined, signal);
    // без этого страница в скрытом окне считает себя неактивной, и клики ждут секундами
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true }, { signal });
  }

  /** К каким локальным узлам обращалась страница; запросы отменены. */
  get refused(): string[] {
    return [...this.closedParts];
  }

  get closed(): boolean {
    return this.gone !== undefined;
  }

  /** Страницей сейчас управляет человек. */
  get human(): boolean {
    return this.taken;
  }

  /** Человек управлял страницей, и агент с тех пор её не видел: номера и форма могли стать другими. */
  get touched(): boolean {
    return this.changed;
  }

  /** Адрес страницы, даже если агент её ещё не видел. */
  get url(): string {
    return this.address;
  }

  /** Дождаться, пока человек вернёт управление. Срока нет: сколько ему нужно, знает только он. */
  async free(signal?: AbortSignal): Promise<void> {
    while (this.taken && !this.gone) await this.sleep(60_000, signal, true);
  }

  async close(): Promise<void> {
    this.end("вкладка закрыта");
    await this.host.close(this.id).catch(() => {});
  }

  /** Открыть адрес. Ошибка — если страницы нет совсем; медленная возвращается с `partial`. */
  async goto(address: string, signal?: AbortSignal): Promise<Visit> {
    const url = pageUrl(address);
    const until = Date.now() + this.times.loadMs;
    this.status = undefined;
    this.offered = this.stopped = undefined;
    this.closedPage = undefined;
    this.closedParts.clear();
    try {
      const r = (await this.send("Page.navigate", { url }, { signal, timeoutMs: this.times.loadMs })) as {
        frameId: string;
        loaderId?: string;
        errorText?: string;
        isDownload?: boolean;
      };
      this.frame = r.frameId;
      if (r.isDownload) {
        await this.until(() => this.offered !== undefined, Date.now() + 500, signal);
        const f = this.offered as OfferedFile | undefined;
        const what = f ? ` ${f.name}${f.type ? ` (${f.type})` : ""}` : "";
        throw new BrowserError(`По этому адресу не страница, а файл${what}. Он не сохранён`);
      }
      if (this.closedPage) throw new BrowserError(localRefusal(this.closedPage));
      if (r.errorText) throw new BrowserError(`${netError(r.errorText)}: ${url}`);
      if (r.loaderId) this.loader = r.loaderId;
      const partial = !(await this.settle(until, signal));
      // увести на локальный адрес могла и сама страница, уже после загрузки
      if (this.closedPage) throw new BrowserError(localRefusal(this.closedPage));
      if (partial) await this.stop();
      return {
        url: this.address || url,
        partial,
        ...(this.status === undefined ? {} : { status: this.status }),
      };
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  /**
   * Прочитать страницу. Если на ней «Загрузка…», немного подождать, пока данные придут.
   * `reading` — без номеров элементов: у ссылок адреса, меню и подвал отдельно (P5-03).
   */
  async read(signal?: AbortSignal, reading = false): Promise<Snapshot> {
    const until = Date.now() + this.times.busyMs;
    for (;;) {
      const s = await this.capture(reading, signal);
      if (!s.busy || Date.now() >= until) return s;
      await this.sleep(300, signal);
    }
  }

  // ───────────────────────── действия (P5-05) ─────────────────────────

  /** Последний снимок страницы с номерами. */
  get seen(): Snapshot | undefined {
    return this.last;
  }

  /** Файл, который сайт отдал вместо страницы. */
  get file(): OfferedFile | undefined {
    return this.offered;
  }

  /**
   * Узел, которому страница сама, не в ответ на действие, хотела отправить форму; отправка остановлена.
   * Сообщается один раз.
   */
  takeHeld(): string | undefined {
    const to = this.stopped;
    this.stopped = undefined;
    return to;
  }

  /** Что за элемент под номером из последнего снимка и что сделает нажатие. */
  async inspect(ref: number, signal?: AbortSignal): Promise<Target> {
    return await this.call(this.frameOf(ref), inspectElement, [ref], signal);
  }

  /** Строки фрейма, в котором стоит элемент: что человек увидит рядом с кнопкой. */
  around(ref: number): string[] {
    const frame = this.frameOf(ref);
    const mine = new Set(frame.refs);
    return (this.last?.lines ?? [])
      .filter((l) => [...l.matchAll(/#(\d+)/g)].some((m) => mine.has(Number(m[1]))))
      .map((l) => l.trim());
  }

  async click(ref: number, o: ActOptions = {}): Promise<Acted> {
    const frame = this.frameOf(ref);
    return await this.act(o, this.times.changeMs, async () => {
      await this.call(frame, stayHere, [ref], o.signal);
      const { x, y } = await this.spot(frame, ref, o.signal);
      const mouse = (type: string, more: object = {}) =>
        this.input("Input.dispatchMouseEvent", { type, x, y, ...more }, o.signal);
      await mouse("mouseMoved");
      await mouse("mousePressed", { button: "left", buttons: 1, clickCount: 1 });
      await mouse("mouseReleased", { button: "left", buttons: 0, clickCount: 1 });
    });
  }

  /** Заменить текст поля; `enter` — после этого нажать Enter. */
  async type(ref: number, text: string, enter: boolean, o: ActOptions = {}): Promise<Acted> {
    const frame = this.frameOf(ref);
    const r = await this.act(o, enter ? this.times.changeMs : 300, async () => {
      const ready = await this.call(frame, prepareField, [ref, text], o.signal);
      if (typeof ready === "object") throw new BrowserError(ready.error);
      if (ready === "insert") await this.input("Input.insertText", { text }, o.signal);
      if (!enter) return;
      const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await this.input("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, o.signal);
      await this.input("Input.dispatchKeyEvent", { type: "keyUp", ...key }, o.signal);
    });
    if (r.moved) return r;
    const value = await this.call(frame, fieldValue, [ref], o.signal).catch(() => undefined);
    return value === undefined ? r : { ...r, value };
  }

  async select(ref: number, option: string, o: ActOptions = {}): Promise<Acted> {
    const frame = this.frameOf(ref);
    return await this.act(o, 300, async () => {
      const r = await this.call(frame, chooseOption, [ref, option], o.signal);
      if ("error" in r) throw new BrowserError(r.error);
    });
  }

  /** Прокрутить до конца: на длинных лентах там появляется продолжение. */
  async scroll(o: ActOptions = {}): Promise<Acted> {
    return await this.act(o, this.times.changeMs, async () => {
      await this.call(this.main(), scrollDown, [], o.signal);
    });
  }

  async back(o: ActOptions = {}): Promise<Acted> {
    const h = (await this.send("Page.getNavigationHistory", {}, { signal: o.signal })) as {
      currentIndex: number;
      entries: { id: number; url: string }[];
    };
    const prev = h.entries[h.currentIndex - 1];
    if (!prev || prev.url === "about:blank") throw new BrowserError("Назад идти некуда: это первая страница");
    return await this.act(o, this.times.changeMs, async () => {
      await this.send("Page.navigateToHistoryEntry", { entryId: prev.id }, { signal: o.signal });
    });
  }

  /** Прочитать страницу с номерами элементов и запомнить их для действий. */
  async look(signal?: AbortSignal): Promise<Snapshot> {
    // дальше на странице могут быть данные от агента: формы — только с согласия человека
    if (!this.guarded) await this.send("Host.allowSubmit", { allow: false }, { signal });
    this.guarded = true;
    this.changed = this.taken;
    this.last = await this.read(signal);
    return this.last;
  }

  /** Прокрутить к элементу; ответ — на какой он теперь высоте. */
  async show(ref: number, signal?: AbortSignal): Promise<number> {
    return (await this.spot(this.frameOf(ref), ref, signal, true)).y;
  }

  /**
   * Видимая часть страницы картинкой. Точек столько же, сколько на странице: на Retina их вчетверо больше.
   * В панели «Браузер» страница бывает выше обычного: тогда берём часть вокруг высоты `near`.
   */
  async screenshot(signal?: AbortSignal, near = 0): Promise<{ data: string; width: number; height: number }> {
    const size = await this.evaluate(
      () => ({
        width: innerWidth,
        height: innerHeight,
        x: scrollX,
        y: scrollY,
        scale: 1 / devicePixelRatio,
      }),
      signal,
    );
    const height = Math.min(size.height, SHOT_HEIGHT);
    const y = size.y + Math.max(0, Math.min(near - height / 2, size.height - height));
    const r = (await this.send(
      "Page.captureScreenshot",
      { format: "jpeg", quality: 80, clip: { ...size, height, y } },
      { signal },
    )) as { data: string };
    return { data: r.data, width: size.width, height };
  }

  /** Скачать адрес в файл `file` — от имени открытой страницы, с её куками. */
  async download(
    url: string,
    file: string,
    o: { maxBytes: number; signal?: AbortSignal | undefined },
  ): Promise<Downloaded> {
    if (!this.host.download) throw new BrowserError("Скачивания здесь нет");
    try {
      return await this.host.download(this.id, url, file, o);
    } catch (e) {
      if (o.signal?.aborted || e instanceof BrowserError) throw e;
      throw new BrowserError((e as Error).message);
    }
  }

  /**
   * Выполнить свою функцию в изолированной среде страницы. Уходит туда текстом, поэтому не должна
   * ссылаться ни на что снаружи.
   */
  async evaluate<T>(fn: () => T, signal?: AbortSignal): Promise<T> {
    return (await this.retry((frame) => this.inWorld(`(${String(fn)})()`, frame, signal), signal)) as T;
  }

  /** Событие вкладки; раздаёт их `Browser`. */
  handle(e: BrowserEvent): void {
    const p = e.params;
    switch (e.name) {
      case "Page.frameNavigated": {
        const f = p.frame as { id: string; loaderId: string; parentId?: string; url: string };
        if (!e.session && !f.parentId) {
          this.frame = f.id;
          this.loader = f.loaderId;
          this.address = f.url;
        }
        break;
      }
      case "Page.lifecycleEvent":
        if (!e.session && (!this.frame || p.frameId === this.frame)) {
          const seen = this.life.get(String(p.loaderId)) ?? new Set();
          this.life.set(String(p.loaderId), seen.add(String(p.name)));
          for (const old of this.life.keys()) if (this.life.size > 20) this.life.delete(old);
        }
        break;
      case "Page.javascriptDialogOpening":
        // человеку страница показывает свой вопрос сама
        if (this.taken) break;
        // alert закрываем, на вопросы страницы отвечаем «нет»; уйти со страницы можно
        {
          const yes =
            p.type === "alert" || p.type === "beforeunload" || (this.submit && p.type === "confirm");
          void this.send(
            "Page.handleJavaScriptDialog",
            { accept: yes },
            e.session ? { session: e.session } : {},
          ).catch(() => {});
          if (p.type !== "beforeunload" && this.asked.length < 5)
            this.asked.push({
              text: String(p.message ?? "").slice(0, 300),
              yes,
              confirm: p.type === "confirm",
            });
        }
        break;
      case "Page.frameStartedLoading":
      case "Page.frameStoppedLoading":
        if (!e.session && p.frameId === this.frame) this.started = e.name === "Page.frameStartedLoading";
        break;
      case "Page.fileChooserOpened":
        this.chooser = true;
        break;
      case "Host.popup":
        this.popup = String(p.url);
        break;
      case "Target.attachedToTarget": {
        const info = p.targetInfo as { targetId: string; type: string };
        const session = String(p.sessionId);
        if (info.type !== "iframe") break;
        const ready = this.watch(session).catch(() => {});
        this.sessions.set(session, { frame: info.targetId, ready });
        break;
      }
      case "Target.detachedFromTarget":
        this.sessions.delete(String(p.sessionId));
        break;
      case "Host.navigated":
        this.status = Number(p.status) || undefined;
        break;
      case "Host.download":
        // имя файла придумал сайт: длинный текст в нём модели не нужен
        this.offered = {
          url: String(p.url ?? ""),
          name: String(p.name ?? "").slice(0, 100),
          type: String(p.type ?? "").slice(0, 100),
        };
        break;
      case "Host.blocked": {
        const host = URL.parse(String(p.url))?.host ?? "локальный адрес";
        if (p.type === "submit") this.stopped = host;
        else if (p.type === "mainFrame") this.closedPage = host;
        else if (this.closedParts.size < 20) this.closedParts.add(host);
        break;
      }
      case "Host.control":
        this.taken = p.human === true;
        this.changed ||= this.taken;
        break;
      case "Host.closed":
        this.end(String(p.reason ?? "страница упала"));
    }
    for (const w of [...this.waiters]) w();
  }

  // ───────────────────────── внутреннее ─────────────────────────

  private end(reason: string): void {
    this.gone ??= reason;
    for (const w of [...this.waiters]) w();
  }

  private async send(
    method: BrowserCommand,
    params: Record<string, unknown> = {},
    o: SendOptions = {},
  ): Promise<unknown> {
    if (this.gone) throw new BrowserError(`Вкладки больше нет: ${this.gone}`);
    if (this.taken && /^Input\./.test(method) && params.type !== "mouseReleased")
      throw new BrowserError("Страницей начал управлять пользователь, действие не закончено");
    return await this.host.send(this.id, method, params, { timeoutMs: this.times.commandMs, ...o });
  }

  private async watch(session?: string, signal?: AbortSignal): Promise<void> {
    const o = { ...(session ? { session } : {}), signal };
    await this.send("Page.enable", {}, o);
    await this.send("DOM.enable", {}, o);
    await this.send("Page.setLifecycleEventsEnabled", { enabled: true }, o);
    // фреймы с чужих сайтов живут в других процессах: просим подключать их к нам
    await this.send(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      o,
    );
  }

  private main(): FrameAt {
    const f = this.last?.frames[0];
    if (!f) throw new BrowserError("Страница ещё не открыта: начни с open");
    return f;
  }

  private frameOf(ref: number): FrameAt {
    this.main();
    const f = this.last?.frames.find((x) => x.refs?.includes(ref));
    if (!f)
      throw new BrowserError(
        `Элемента #${ref} на странице нет. Возьми номер из последнего ответа или покажи страницу заново: read`,
      );
    return f;
  }

  /** Выполнить функцию в среде, где прочитаны номера: другая среда — уже другая страница. */
  private async call<A extends unknown[], R>(
    frame: FrameAt,
    fn: (...args: A) => R,
    args: A,
    signal?: AbortSignal,
  ): Promise<R> {
    try {
      const o = { ...(frame.session ? { session: frame.session } : {}), signal };
      const list = args.map((a) => JSON.stringify(a)).join(",");
      return (await this.run(`(${String(fn)})(${list})`, frame.context, o)) as R;
    } catch (e) {
      if (signal?.aborted || this.gone || !/context|session|navigated or closed/i.test((e as Error).message))
        throw e;
      throw new BrowserError("Страница успела смениться: номера старые, покажи её заново через read");
    }
  }

  /** Нажатия и ввод принимает вся вкладка: Chromium сам передаёт их фрейму под курсором или с фокусом. */
  private async input(
    method: BrowserCommand,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    const loader = this.loader;
    await this.send(method, params, { signal }).catch((e) => {
      // страница ушла раньше, чем ответила на нажатие
      if (signal?.aborted || this.gone || (!this.started && this.loader === loader)) throw e;
    });
  }

  /** Точка элемента на странице; ждёт, пока он перестанет двигаться. */
  private async spot(frame: FrameAt, ref: number, signal?: AbortSignal, look = false): Promise<Spot> {
    const chain: FrameAt[] = [];
    for (let f = frame; f.parent; f = f.parent) chain.push(f);
    for (const f of [...chain].reverse())
      await this.call(f.parent as FrameAt, showFrame, [f.index ?? 0], signal);
    await this.call(frame, findSpot, [ref, true], signal);
    let prev: Spot | undefined;
    for (let i = 0; ; i++) {
      await this.sleep(50, signal);
      let p = await this.call(frame, findSpot, [ref, false], signal);
      for (const f of chain) {
        if (p.hidden || p.covered) break;
        p = await this.call(f.parent as FrameAt, throughFrame, [f.index ?? 0, p.x, p.y], signal);
      }
      const still = prev && Math.abs(prev.x - p.x) + Math.abs(prev.y - p.y) < 2;
      if ((still && !p.hidden && !p.covered) || i >= 6) {
        if (look) return p;
        if (p.hidden) throw new BrowserError(`Элемент #${ref} не виден на странице, нажать его нельзя`);
        if (p.covered)
          throw new BrowserError(
            `Элемент #${ref} не нажать: поверх него «${p.covered}». Сначала закрой это или ответь на него`,
          );
        return p;
      }
      prev = p;
    }
  }

  private async act(o: ActOptions, changeMs: number, work: () => Promise<void>): Promise<Acted> {
    const before = this.last?.lines ?? [];
    const loader = this.loader;
    this.asked = [];
    this.stopped = this.popup = this.offered = this.closedPage = undefined;
    this.chooser = this.started = false;
    this.submit = o.submit === true;
    if (this.submit) await this.send("Host.allowSubmit", { allow: true }, { signal: o.signal });
    try {
      await work();
      return await this.outcome(before, loader, changeMs, o.signal);
    } finally {
      if (this.submit) await this.send("Host.allowSubmit", { allow: false }).catch(() => {});
      this.submit = false;
    }
  }

  /** Дождаться, чем кончилось действие: новой страницей, изменениями на этой или ничем. */
  private async outcome(
    before: string[],
    loader: string,
    changeMs: number,
    signal?: AbortSignal,
  ): Promise<Acted> {
    const start = Date.now();
    const until = start + this.times.loadMs;
    const done = (snapshot: Snapshot, moved: boolean, partial = false): Acted => {
      const held = this.takeHeld();
      return {
        snapshot,
        before,
        moved,
        partial,
        ...(moved && this.status !== undefined ? { status: this.status } : {}),
        ...(this.offered ? { file: this.offered } : {}),
        asked: this.asked,
        ...(held ? { held } : {}),
        chooser: this.chooser,
      };
    };
    let seen = before;
    let changed = false;
    await this.sleep(60, signal);
    for (;;) {
      if (this.started && this.loader === loader)
        await this.until(() => !this.started || this.loader !== loader, until, signal);
      if (this.loader !== loader) {
        const partial = !(await this.settle(until, signal));
        if (this.closedPage) throw new BrowserError(localRefusal(this.closedPage));
        if (partial) await this.stop();
        return done(await this.look(signal), true, partial);
      }
      if (this.closedPage) throw new BrowserError(localRefusal(this.closedPage));
      const popup = this.popup as string | undefined;
      if (popup) {
        const visit = await this.goto(popup, signal);
        return done(await this.look(signal), true, visit.partial);
      }
      const s = await this.capture(false, signal);
      this.last = s;
      changed ||= !sameLines(s.lines, before);
      const spent = Date.now() - start;
      const quiet = changed
        ? sameLines(s.lines, seen) && spent >= Math.min(changeMs, 300)
        : spent >= changeMs;
      const over = this.offered || this.stopped || this.chooser;
      if ((quiet && !s.busy) || (over && spent >= 300) || spent >= this.times.busyMs) return done(s, false);
      seen = s.lines;
      await this.sleep(150, signal, true);
    }
  }

  private async stop(): Promise<void> {
    if (!this.gone) await this.send("Page.stopLoading", {}, { timeoutMs: 1_000 }).catch(() => {});
  }

  /** Дождаться загрузки, в том числе после перенаправления скриптом. false — не успела. */
  private async settle(until: number, signal?: AbortSignal): Promise<boolean> {
    for (;;) {
      const loader = this.loader;
      const has = (name: string) => () => this.loader !== loader || this.life.get(loader)?.has(name) === true;
      const soon = (ms: number) => Math.min(until, Date.now() + ms);
      if (!(await this.until(has("DOMContentLoaded"), until, signal))) return false;
      if (await this.until(has("load"), soon(this.times.restMs), signal))
        await this.until(has("networkAlmostIdle"), soon(this.times.quietMs), signal);
      if (this.loader === loader) return true;
    }
  }

  private async until(ready: () => boolean, deadline: number, signal?: AbortSignal): Promise<boolean> {
    while (!ready()) {
      if (this.gone) throw new BrowserError(`Вкладки больше нет: ${this.gone}`);
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await this.sleep(left, signal, true);
    }
    return true;
  }

  /** Пауза; `wake` — проснуться раньше, если во вкладке что-то случилось. */
  private sleep(ms: number, signal?: AbortSignal, wake = false): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = (e?: Error) => {
        clearTimeout(timer);
        this.waiters.delete(ok);
        signal?.removeEventListener("abort", stop);
        if (e) reject(e);
        else resolve();
      };
      const ok = () => done();
      const stop = () => done(abortError());
      const timer = setTimeout(ok, ms);
      if (signal?.aborted) return stop();
      signal?.addEventListener("abort", stop, { once: true });
      if (wake) this.waiters.add(ok);
    });
  }

  private capture(reading: boolean, signal?: AbortSignal): Promise<Snapshot> {
    return this.retry(async (frame) => {
      const count = { frames: 0, next: reading ? 1 : this.nextRef };
      const tree = await this.frameTree(frame, undefined, 0, count, reading, signal);
      if (!reading) this.nextRef = count.next;
      return assemble(tree);
    }, signal);
  }

  /** Страница сменилась посреди чтения — дождаться новой и прочитать её. */
  private async retry<T>(work: (frame: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      if (!this.frame) throw new BrowserError("Во вкладке ещё нет страницы");
      try {
        return await work(this.frame);
      } catch (e) {
        if (signal?.aborted || this.gone || attempt >= 3 || !/context|frame/i.test((e as Error).message))
          throw e;
        await this.settle(Date.now() + this.times.quietMs, signal);
      }
    }
  }

  private async inWorld(expression: string, frameId: string, signal?: AbortSignal): Promise<unknown> {
    return this.run(expression, await this.world(frameId, { signal }), { signal });
  }

  private async world(frameId: string, o: SendOptions): Promise<number> {
    const w = (await this.send("Page.createIsolatedWorld", { frameId, worldName: WORLD }, o)) as {
      executionContextId: number;
    };
    return w.executionContextId;
  }

  private async frameTree(
    frameId: string,
    session: string | undefined,
    depth: number,
    count: { frames: number; next: number },
    reading: boolean,
    signal?: AbortSignal,
  ): Promise<FrameTree> {
    count.frames++;
    const o = { ...(session ? { session } : {}), signal };
    const context = await this.world(frameId, o);
    const read = (await this.run(
      `(${String(readPage)})(${count.next}, ${reading})`,
      context,
      o,
    )) as FrameRead;
    const at: FrameAt = {
      ...(session ? { session } : {}),
      context,
      first: count.next,
      next: read.next,
      ...(read.refs ? { refs: read.refs } : {}),
    };
    count.next = read.next;
    const inside = new Map<number, FrameTree>();
    for (const index of framesIn(read.lines)) {
      if (depth >= MAX_DEPTH || count.frames >= MAX_FRAMES) break;
      const child = await this.childFrame(index, context, o).catch(() => null);
      if (!child) continue;
      const other = [...this.sessions].find(([, s]) => s.frame === child);
      if (other) await other[1].ready;
      // фрейм мог исчезнуть или зависнуть: остальная страница от этого не пропадает
      const tree = await this.frameTree(
        child,
        other?.[0] ?? session,
        depth + 1,
        count,
        reading,
        signal,
      ).catch((e) => {
        if (signal?.aborted || this.gone) throw e;
        return null;
      });
      if (tree) {
        tree.at.parent = at;
        tree.at.index = index;
        inside.set(index, tree);
      }
    }
    return { read, at, inside };
  }

  /** Id фрейма, который стоит на странице под номером `index`. */
  private async childFrame(index: number, context: number, o: SendOptions): Promise<string | null> {
    const el = (await this.send(
      "Runtime.evaluate",
      { expression: `globalThis.harness.frames[${index}]`, contextId: context },
      o,
    )) as { result?: { objectId?: string } };
    if (!el.result?.objectId) return null;
    const { node } = (await this.send("DOM.describeNode", { objectId: el.result.objectId }, o)) as {
      node: { frameId?: string };
    };
    return node.frameId ?? null;
  }

  private async run(expression: string, context: number, o: SendOptions): Promise<unknown> {
    const r = (await this.send(
      "Runtime.evaluate",
      { expression, contextId: context, returnByValue: true },
      o,
    )) as {
      result?: { value?: unknown };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (r.exceptionDetails)
      throw new Error(
        `Чтение страницы: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
      );
    return r.result?.value;
  }
}
