import type { EventEmitter } from "node:events";
import { type BaseWindow, BrowserWindow, type Rectangle, type WebContentsView } from "electron";

/** Размер страницы: обычный ноутбук, чтобы сайты не показывали мобильную вёрстку. */
export const SIZE = { width: 1280, height: 900 };
/** Команды, которыми агент меняет страницу руками; пока ею управляет человек, они не исполняются. */
const HANDS = /^(Input\.|Page\.(navigate|navigateToHistoryEntry|handleJavaScriptDialog)$)/;
/** Сколько метка видна до нажатия: человек должен успеть её заметить. */
const MARK_MS = 250;
/** Своя среда для метки: скрипты сайта её переменных не видят. */
const MARK_WORLD = 1207;

type Params = Record<string, unknown>;

/**
 * Страница агента глазами человека (P5-06, D-086): где она стоит, в каком масштабе и кто ею управляет.
 *
 * Пока управляет агент, ширина страницы одна и та же — 1280 точек, в панели она просто уменьшена: иначе
 * сайт перестраивался бы при каждом открытии панели, а с ним и текст, который читает модель. Человек
 * видит страницу в натуральную величину, по ширине панели.
 */
export class PageView {
  readonly view: WebContentsView;
  /** Сессии фреймов с чужих сайтов: настройки нужны и им. */
  readonly frames = new Set<string>();
  private readonly home: () => BaseWindow;
  private readonly nudge: () => void;
  private byHuman = false;
  private at: { win: BaseWindow; bounds: Rectangle } | undefined;
  private covered = false;
  private scale = 1;
  /** Агент нажимает прямо сейчас: это нажатие пропускаем. Сверить место нельзя: у фрейма свои координаты. */
  private pressing = false;

  /** `home` — скрытое окно; `nudge` — человек нажал на страницу, которой управляет агент. */
  constructor(view: WebContentsView, o: { home: () => BaseWindow; nudge: () => void }) {
    this.view = view;
    this.home = o.home;
    this.nudge = o.nudge;
    o.home().contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, ...SIZE });
    this.guard();
  }

  get human(): boolean {
    return this.byHuman;
  }

  /** Поставить страницу на место панели. */
  async show(win: BaseWindow, bounds: Rectangle): Promise<void> {
    if (this.at?.win !== win) {
      this.at?.win.off("focus", this.giveFocus);
      win.on("focus", this.giveFocus);
      win.contentView.addChildView(this.view);
    }
    this.at = { win, bounds };
    this.view.setBounds(bounds);
    this.uncover();
    await this.fit();
  }

  /** Убрать с экрана; страница живёт дальше в скрытом окне. */
  async hide(): Promise<void> {
    if (!this.at) return;
    this.at.win.off("focus", this.giveFocus);
    this.at = undefined;
    this.home().contentView.addChildView(this.view);
    this.view.setBounds({ x: 0, y: 0, ...SIZE });
    this.uncover();
    await this.fit();
  }

  remove(): void {
    const win = this.at?.win ?? this.home();
    this.at?.win.off("focus", this.giveFocus);
    this.at = undefined;
    // при выходе из приложения окна исчезают раньше страниц
    if (!win.isDestroyed()) win.contentView.removeChildView(this.view);
  }

  /** Поверх страницы открылось меню или вопрос окна: на время убрать её, а на место поставить снимок. */
  async cover(): Promise<string | null> {
    if (!this.at || this.covered) return null;
    const image = await this.view.webContents.capturePage().catch(() => undefined);
    this.covered = true;
    this.view.setVisible(false);
    return image && !image.isEmpty() ? image.toDataURL() : null;
  }

  private uncover(): void {
    this.covered = false;
    this.view.setVisible(true);
  }

  async control(human: boolean): Promise<void> {
    if (this.byHuman === human) return;
    this.byHuman = human;
    this.view.webContents.setAudioMuted(!human);
    await this.fit();
    // файл на сайт отправляет только человек, поэтому и окно выбора — только ему
    for (const s of ["", ...this.frames])
      await this.cdp("Page.setInterceptFileChooserDialog", { enabled: !human }, s);
    if (human && this.at) this.view.webContents.focus();
  }

  /** Почему команда агента сейчас не исполнится. */
  refusal(method: string, params: Params): string | null {
    return this.byHuman && HANDS.test(method) && params.type !== "mouseReleased"
      ? "Страницей сейчас управляет пользователь"
      : null;
  }

  /** Нажатие агента: точка страницы → точка окна. В открытой панели сначала показываем, куда нажмём. */
  async mouse(params: Params, send: (p: Params) => Promise<unknown>): Promise<unknown> {
    const [x, y] = [Number(params.x), Number(params.y)];
    if (params.type === "mousePressed" && this.at && !this.covered) await this.mark(x, y);
    this.pressing = true;
    try {
      return await send({ ...params, x: x * this.scale, y: y * this.scale });
    } finally {
      this.pressing = false;
    }
  }

  // ───────────────────────── внутреннее ─────────────────────────

  /**
   * Страница при переходе сама забирает фокус, и то, что человек набирает в чате, пропадало бы. Возвращаем
   * только в активном окне: `focus()` вывел бы приложение поверх других программ.
   */
  private readonly giveFocus = (): void => {
    const win = this.at?.win;
    if (!this.byHuman && win instanceof BrowserWindow && win.isFocused()) win.webContents.focus();
  };

  private guard(): void {
    const wc = this.view.webContents;
    wc.on("focus", this.giveFocus);
    wc.on("before-mouse-event", (e, m) => {
      // листать страницу глазами можно всегда
      if (this.byHuman || this.pressing || m.type === "mouseWheel") return;
      e.preventDefault();
      if (m.type === "mouseDown") this.nudge();
    });
    wc.on("before-input-event", (e) => {
      if (!this.byHuman) e.preventDefault();
    });
    // На вопросы страницы (alert, confirm) за агента отвечает демон. Electron при этом показывал бы ещё и
    // системное окно поверх всего (BUG-038); события для этого нет в описании, поэтому тип приводим сами
    const raw = wc as unknown as EventEmitter;
    const native = raw.listeners("-run-dialog");
    raw.removeAllListeners("-run-dialog");
    raw.on("-run-dialog", (...args: unknown[]) => {
      if (this.byHuman) for (const l of native) l.apply(wc, args);
    });
  }

  private async fit(): Promise<void> {
    const b = this.byHuman ? undefined : this.at?.bounds;
    this.scale = b ? Math.min(1, b.width / SIZE.width) : 1;
    if (!b) await this.cdp("Emulation.clearDeviceMetricsOverride");
    else
      await this.cdp("Emulation.setDeviceMetricsOverride", {
        width: Math.round(b.width / this.scale),
        height: Math.round(b.height / this.scale),
        deviceScaleFactor: 0,
        mobile: false,
        scale: this.scale,
        dontSetVisibleSize: true,
      });
  }

  private async mark(x: number, y: number): Promise<void> {
    const code = markCode(x, y, 1 / this.scale);
    await this.view.webContents
      .executeJavaScriptInIsolatedWorld(MARK_WORLD, [{ code }])
      .catch(() => undefined);
    await new Promise((r) => setTimeout(r, MARK_MS));
  }

  private async cdp(method: string, params: Params = {}, session = ""): Promise<void> {
    const wc = this.view.webContents;
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
    await wc.debugger.sendCommand(method, params, session || undefined).catch(() => {});
  }
}

/**
 * Кружок на месте нажатия, код для страницы. Нажатиям не мешает, в текст для модели не попадает
 * (`aria-hidden`), через секунду убирает себя сам. `zoom` — чтобы на уменьшенной странице он не мельчал.
 */
function markCode(x: number, y: number, zoom: number): string {
  const size = 34 * zoom;
  const style = {
    position: "fixed",
    inset: "auto",
    left: `${x - size / 2}px`,
    top: `${y - size / 2}px`,
    width: `${size}px`,
    height: `${size}px`,
    margin: "0",
    padding: "0",
    boxSizing: "border-box",
    border: `${3 * zoom}px solid rgb(194 52 26)`,
    borderRadius: "50%",
    background: "rgb(194 52 26 / .25)",
    pointerEvents: "none",
  };
  return `{
    const d = document.createElement("div");
    d.setAttribute("aria-hidden", "true");
    d.popover = "manual";
    Object.assign(d.style, ${JSON.stringify(style)});
    document.documentElement.append(d);
    d.showPopover();
    d.animate([{ transform: "scale(1.7)", opacity: 0 }, { opacity: 1 }], 180);
    setTimeout(() => d.remove(), 900);
  }`;
}
