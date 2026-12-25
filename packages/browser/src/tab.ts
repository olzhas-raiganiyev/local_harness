import type { BrowserCommand, BrowserEvent } from "@harness/protocol";
import { BrowserError, netError, pageUrl } from "./errors.js";
import type { BrowserHost, SendOptions } from "./host.js";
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
  /** Ответ на одну команду: страница может зависнуть. */
  commandMs: number;
}

export const TAB_TIMES: TabTimes = {
  loadMs: 25_000,
  restMs: 4_000,
  quietMs: 2_000,
  busyMs: 6_000,
  commandMs: 10_000,
};

export interface Visit {
  /** Адрес после перенаправлений. */
  url: string;
  status?: number;
  /** Страница не догрузилась за отведённое время. */
  partial: boolean;
}

const localRefusal = (host: string) =>
  `Адрес ведёт на ${host}: это твой Mac или домашняя сеть, для сайтов она закрыта. Обхода нет`;

interface Session {
  /** Главный фрейм сессии: у вкладки — её страница, у фрейма с чужого сайта — он сам. */
  frame?: string;
  /** Ждёт, пока сессии включат нужные события. */
  ready: Promise<unknown>;
}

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
  private download: string | undefined;
  private gone: string | undefined;
  /** Локальные узлы, куда страницу не пустили: сама она или её части. */
  private closedPage: string | undefined;
  private readonly closedParts = new Set<string>();
  /** Сессии фреймов с чужих сайтов; ключ — id сессии. */
  private readonly sessions = new Map<string, Session>();
  private readonly waiters = new Set<() => void>();

  constructor(host: BrowserHost, id: string, times: Partial<TabTimes> = {}) {
    this.host = host;
    this.id = id;
    this.times = { ...TAB_TIMES, ...times };
  }

  /** Создать вкладку в окне. События к этому моменту уже должны доходить до `handle`. */
  async start(signal?: AbortSignal, local: string[] = []): Promise<void> {
    await this.host.open(this.id, signal, local);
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

  async close(): Promise<void> {
    this.end("вкладка закрыта");
    await this.host.close(this.id).catch(() => {});
  }

  /** Открыть адрес. Ошибка — если страницы нет совсем; медленная возвращается с `partial`. */
  async goto(address: string, signal?: AbortSignal): Promise<Visit> {
    const url = pageUrl(address);
    const until = Date.now() + this.times.loadMs;
    this.status = undefined;
    this.download = undefined;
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
        await this.until(() => this.download !== undefined, Date.now() + 500, signal);
        throw new BrowserError(`По этому адресу не страница, а файл${this.download ?? ""}. Он не сохранён`);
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
        // alert закрываем, на вопросы страницы отвечаем «нет»; уйти со страницы можно
        void this.send(
          "Page.handleJavaScriptDialog",
          { accept: p.type === "alert" || p.type === "beforeunload" },
          e.session ? { session: e.session } : {},
        ).catch(() => {});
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
        this.download = ` ${String(p.name ?? "").slice(0, 100)}${p.type ? ` (${p.type})` : ""}`;
        break;
      case "Host.blocked": {
        const host = URL.parse(String(p.url))?.host ?? "локальный адрес";
        if (p.type === "mainFrame") this.closedPage = host;
        else if (this.closedParts.size < 20) this.closedParts.add(host);
        break;
      }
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
      const count = { frames: 0, next: 1 };
      return assemble(await this.frameTree(frame, undefined, 0, count, reading, signal));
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
    const at: FrameAt = { ...(session ? { session } : {}), context, first: count.next, next: read.next };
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
      if (tree) inside.set(index, tree);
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
