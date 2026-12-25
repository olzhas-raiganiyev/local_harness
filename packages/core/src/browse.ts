import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import {
  type Acted,
  type Browser,
  BrowserError,
  localPart,
  PART_CHARS,
  pageUrl,
  part,
  readableUrl,
  type Snapshot,
  type Tab,
  type Target,
} from "@harness/browser";
import type { ToolSchema } from "@harness/model";
import type { ApprovalAction, Item } from "@harness/protocol";
import { checkPermission, type PermissionRule, saveImage, ToolError, Workspace } from "@harness/tools";
import { INSTRUCTION_FILES } from "./instructions.js";
import type { PermissionCheck, ToolOutcome } from "./tool-host.js";
import { addressesIn, BROWSER, checkAddress, denied, seenAddresses, siteOf, siteRule } from "./web-guard.js";
import { head, moreButton, size, toPage, visible } from "./web-page.js";

/**
 * Действия на сайтах (P5-05, D-085): инструмент `browser`. Одна вкладка на чат. После хода она
 * остаётся (P5-06, D-086): в ней начатая форма, и человек может сделать в ней то, чего агенту нельзя.
 *
 * Что спрашиваем у человека:
 * - читать, листать, идти по ссылке — ничего, правила те же, что у `web_fetch`;
 * - нажимать и заполнять поля — один раз на сайт до конца чата;
 * - отправить форму, купить, удалить, скачать — каждый раз, с адресом и значениями полей;
 * - пароли, карты и коды из СМС агент не вводит вообще.
 */
export interface Images {
  dir: string;
  /** false — модель не видит картинок. */
  vision?: boolean | undefined;
}

export interface BrowseOptions {
  rules?: (cwd: string) => PermissionRule[];
  images?: Images;
  /** Сколько страница ждёт следующего хода. */
  keepMs?: number;
}

export type BrowseOutcome = ToolOutcome & {
  asked?: string;
  /** Сайт захотел большего, чем разрешено: спросить человека и продолжить. */
  next?: Plan;
};

export interface Plan {
  check: PermissionCheck;
  /** Меняет ли действие файлы проекта: тогда сначала нужна точка восстановления. */
  writes?: boolean;
  run(signal: AbortSignal): Promise<BrowseOutcome>;
}

export interface BrowseCall {
  chat: string;
  cwd: string;
  args: Record<string, unknown>;
  history: () => Iterable<Item>;
  /** Разрешено ли правило в этом чате. */
  allowed: (rule: string) => boolean;
  signal: AbortSignal;
}

interface Chat {
  tab?: string;
  /** Локальные узлы, открытые вкладке. */
  local: string;
  /** Последнее действие и сколько раз подряд оно ничего не изменило. */
  idle: { key: string; times: number };
  /** Ход закончился, а страница осталась: когда её закрыть. */
  rest?: NodeJS.Timeout | undefined;
}

/** Сколько страница ждёт следующего хода. */
const KEEP_MS = 30 * 60_000;
/** Столько страниц ждут одновременно во всех чатах: тяжёлая занимает до 1,4 ГБ. */
const MAX_RESTING = 2;

const MAX_BYTES = 200 * 1024 * 1024;
/** Столько раз подряд одно и то же действие может ничего не изменить. */
const MAX_IDLE = 2;
const MAX_NAME = 80;

// ───────────────────────── что считается отправкой ─────────────────────────

/** Кнопка, после которой что-то уходит, покупается или пропадает: спрашиваем каждый раз. */
const RISKY = new RegExp(
  [
    "оплат|купить|покупк|заказать|оформить|оформление|подтверд|отправ|забронир|брониров|записаться|подписа|отписа",
    "удал|перевести|перевод средств|пополнить|опубликов|разместить|зарегистр|войти|выйти|стереть|очистить",
    "отменить (?:заказ|брон|запис|подписк)|оставить (?:заявк|отзыв|коммент)|принять услови|вызвать|позвонить",
    "төле|сатып ал|тапсырыс|жібер|брондау|жою|тіркел|жазыл|растау",
    "\\b(?:pay|buy|purchase|order|check ?out|submit|send|book|reserve|confirm|delete|remove|subscribe|unsubscribe|sign ?(?:up|in|out)|log ?(?:in|out)|register|publish|post|transfer|donate|erase|place)\\b",
  ].join("|"),
  "i",
);
/** Ссылка — обычно просто переход: спрашиваем, только если она сама что-то делает. */
const RISKY_LINK =
  /удал|отписа|выйти|отменить|подтверд|оплатить|стереть|жою|\b(?:delete|remove|unsubscribe|log ?out|sign ?out|confirm|cancel|pay)\b/i;

const PROGRAM =
  /\.(?:app|dmg|pkg|command|sh|zsh|bash|tool|jar|workflow|scpt|terminal|exe|msi|bat|ps1|py|rb|js)$/i;

/** Номер банковской карты: 16 цифр с верной контрольной суммой. */
function looksLikeCard(text: string): boolean {
  const d = text.replace(/[\s-]/g, "");
  if (!/^[2-6]\d{15}$/.test(d)) return false;
  const sum = [...d].reduce((n, c, i) => {
    const x = Number(c) * (i % 2 ? 1 : 2);
    return n + (x > 9 ? x - 9 : x);
  }, 0);
  return sum % 10 === 0;
}

const oneLine = (s: string) => visible(s).replace(/\s+/g, " ").trim();
const short = (s: string, n = MAX_NAME) => {
  const t = oneLine(s);
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** Значение поля в карточке: переносы строк — с отступом, иначе ими можно подделать соседние строки. */
const value = (s: string) =>
  visible(s)
    .trim()
    .replace(/\s*\n\s*/g, "\n    ")
    .replace(/[^\S\n]{5,}/g, " ") || "—";
const quoted = (s: string, n?: number) => `«${short(s, n) || "без названия"}»`;
const digitless = (s: string) => oneLine(s).replace(/\d+/g, "");
const samePage = (a: string, b: string) => a.replace(/#.*$/, "") === b.replace(/#.*$/, "");

// ───────────────────────── инструмент ─────────────────────────

const SECRET =
  "Это поле для пароля, банковской карты или кода: такие данные агент не вводит. Попроси пользователя: открыть панель «Браузер», нажать «Взять управление», сделать этот шаг и вернуть управление. На этом закончи ответ: страница останется открытой.";
const FILE_STEP =
  "Файлы на сайты агент не отправляет: пользователь выбирает файл сам — в панели «Браузер», кнопкой «Взять управление»";
const HUMAN_WAS = "На этой странице работал пользователь. Вот что на ней сейчас.";

export class Browsing {
  private readonly browser: Browser;
  private readonly opts: BrowseOptions;
  private readonly chats = new Map<string, Chat>();

  constructor(browser: Browser, opts: BrowseOptions) {
    this.browser = browser;
    this.opts = opts;
  }

  /** Ход закончился: страница, на которой агент действовал, остаётся, остальное закрываем. */
  async rest(chat: string): Promise<void> {
    const s = this.chats.get(chat);
    const tab = this.opened(chat);
    if (!s || !tab) this.chats.delete(chat);
    else {
      s.idle = { key: "", times: 0 };
      this.wait(chat, s);
    }
    await this.browser.close(chat, tab?.id);
    const resting = [...this.chats].filter(([id, c]) => c.rest && !this.opened(id)?.human);
    // в Map порядок добавления: первые — те, кто ждёт дольше всех
    for (const [id] of resting.slice(0, Math.max(0, resting.length - MAX_RESTING))) await this.leave(id);
  }

  private wait(chat: string, s: Chat): void {
    clearTimeout(s.rest);
    this.chats.delete(chat);
    this.chats.set(chat, s);
    s.rest = setTimeout(() => {
      if (this.opened(chat)?.human) this.wait(chat, s);
      else void this.leave(chat);
    }, this.opts.keepMs ?? KEEP_MS);
    s.rest.unref();
  }

  async leave(chat: string): Promise<void> {
    const s = this.chats.get(chat);
    clearTimeout(s?.rest);
    this.chats.delete(chat);
    if (s?.tab) await this.browser.closeTab(chat, s.tab);
  }

  dispose(): void {
    for (const s of this.chats.values()) clearTimeout(s.rest);
    this.chats.clear();
  }

  private opened(chat: string): Tab | undefined {
    const id = this.chats.get(chat)?.tab;
    return id ? this.browser.find(chat, id) : undefined;
  }

  /** Что спросить и что сделать. Ошибка в вызове — тоже план: его ответ объяснит её модели. */
  async plan(c: BrowseCall): Promise<Plan> {
    try {
      return safe(await this.decide(c));
    } catch (e) {
      if (c.signal.aborted || !(e instanceof BrowserError)) throw e;
      return { check: { action: "allow" }, run: async () => failed(e) };
    }
  }

  private async decide(c: BrowseCall): Promise<Plan> {
    const action = String(c.args.action ?? "");
    const chat = this.state(c.chat);
    clearTimeout(chat.rest);
    chat.rest = undefined;
    // пока страницей управляет человек, агент ждёт
    await this.opened(c.chat)?.free(c.signal);
    const key = JSON.stringify([action, c.args.ref, c.args.text, c.args.enter]);
    if (chat.idle.key === key && chat.idle.times >= MAX_IDLE)
      throw new BrowserError(
        "Это действие уже дважды ничего не изменило, третий раз не нужен. Посмотри страницу через read или screenshot и попробуй другое",
      );
    switch (action) {
      case "open":
        return this.open(c, String(c.args.url ?? "").trim());
      case "read":
        return this.look(c, async (tab, signal) => {
          const from = Number(c.args.from) || 1;
          const s = (from > 1 && tab.seen) || (await tab.look(signal));
          return pageOutcome(s, { partial: false, refused: tab.refused, from }, held(tab));
        });
      case "scroll":
        return this.look(c, async (tab, signal) =>
          this.report(c, tab, "Страница прокручена до конца.", await tab.scroll({ signal })),
        );
      case "back":
        return this.look(c, async (tab, signal) =>
          this.report(c, tab, "Шаг назад.", await tab.back({ signal })),
        );
      case "screenshot":
        return this.look(c, (tab, signal) => this.screenshot(c, tab, signal));
      case "download":
        return this.download(c);
      case "click":
      case "type":
      case "select":
        return this.touch(c, action);
      default:
        throw new BrowserError(
          `Нет действия «${action.slice(0, 40)}». Есть: open, read, click, type, select, scroll, back, screenshot, download`,
        );
    }
  }

  // ───────────────────────── открыть и посмотреть ─────────────────────────

  /** `link` — адрес взят со ссылки на странице, а не придуман моделью. */
  private open(c: BrowseCall, input: string, link = false): Plan {
    const url = this.address(c, input);
    // страница уже открыта, и человек на ней что-то сделал: заново — значит всё это стереть
    const now = link ? undefined : this.opened(c.chat);
    if (now?.touched && [now.url, now.seen?.url ?? ""].some((u) => u && samePage(u, url)))
      return { check: { action: "allow" }, run: async (signal) => await this.fresh(c, now, signal) };
    const seen = () => seenAddresses(c.history(), link ? [url] : []);
    const rules = this.opts.rules?.(c.cwd);
    return {
      check: rules ? checkAddress(url, rules, seen, BROWSER) : { action: "allow" },
      run: async (signal) => {
        const go = async (address: string) => {
          const tab = await this.tabFor(c.chat, address, signal);
          const visit = await tab.goto(address, signal).catch((e) => {
            if (!(e instanceof BrowserError) || !tab.file) throw e;
            throw new BrowserError(
              `${e.message}. Сохранить его в папку проекта: action download с этим же url`,
            );
          });
          const s = await tab.look(signal);
          return pageOutcome(
            s,
            { ...visit, refused: tab.refused, from: Number(c.args.from) || 1 },
            held(tab),
          );
        };
        try {
          return { ...(await go(url)), asked: url };
        } catch (e) {
          // адрес без схемы: старые сайты и тестовые отвечают только по http
          const guessed = !/^[a-z][a-z\d+.-]*:\/\//i.test(input) && url.startsWith("https:");
          if (!guessed || signal.aborted || !/соединиться|сертификат/.test((e as Error).message)) throw e;
          return { ...(await go(url.replace(/^https:/, "http:"))), asked: url };
        }
      },
    };
  }

  /** Посмотреть, ничего не меняя. Страница могла сама уйти на другой сайт, а у того своё правило. */
  private look(c: BrowseCall, work: (tab: Tab, signal: AbortSignal) => Promise<BrowseOutcome>): Plan {
    return {
      check: { action: "allow" },
      run: async (signal) => {
        const tab = this.tab(c);
        await tab.free(signal);
        if (tab.touched) return await this.fresh(c, tab, signal);
        const asked = tab.seen?.url;
        return { ...(await work(tab, signal)), ...(asked ? { asked } : {}) };
      },
    };
  }

  /**
   * Страница после человека. Само действие не выполняем: номера могли устареть, а форму он мог уже
   * отправить — второй раз она уходить не должна.
   */
  private async fresh(c: BrowseCall, tab: Tab, signal: AbortSignal): Promise<BrowseOutcome> {
    const s = await tab.look(signal);
    const rules = this.opts.rules?.(c.cwd);
    const url = URL.parse(s.url);
    const closed = rules && url && siteRule(rules, siteOf(url));
    if (closed?.action === "deny") return { content: denied(siteOf(url as URL), closed), isError: true };
    const skipped = /^(open|read)$/.test(String(c.args.action))
      ? ""
      : " Твоё действие не выполнено: реши, нужно ли оно ещё.";
    return pageOutcome(s, { partial: false, refused: tab.refused, from: 1 }, [
      HUMAN_WAS + skipped,
      ...held(tab),
    ]);
  }

  private async screenshot(c: BrowseCall, tab: Tab, signal: AbortSignal): Promise<BrowseOutcome> {
    const { images } = this.opts;
    if (!images || images.vision === false)
      throw new BrowserError(
        "Снимок не поможет: текущая модель не видит картинок. Читай страницу текстом: read",
      );
    const at = await tab.look(signal);
    const near = c.args.ref === undefined ? 0 : await tab.show(ref(c), signal);
    const shot = await tab.screenshot(signal, near);
    return {
      content: `Снимок видимой части страницы ${readableUrl(at.url)}, ${shot.width}×${shot.height}. Нажимать — по номерам из текста страницы, а не по снимку.`,
      images: [await saveImage(shot, images.dir)],
      metadata: { url: at.url, title: visible(at.title) },
    };
  }

  // ───────────────────────── нажать, ввести, выбрать ─────────────────────────

  private async touch(c: BrowseCall, action: "click" | "type" | "select"): Promise<Plan> {
    const tab = this.tab(c);
    const n = ref(c);
    const fresh = async (signal: AbortSignal) => {
      await tab.free(signal);
      return tab.touched ? await this.fresh(c, tab, signal) : undefined;
    };
    if (tab.touched)
      return {
        check: { action: "allow" },
        run: async (signal) => (await fresh(signal)) ?? { content: HUMAN_WAS },
      };
    const text = String(c.args.text ?? "");
    const enter = action === "type" && c.args.enter === true;
    if (action === "select" && !text) throw new BrowserError("Нужен text: какой пункт списка выбрать");
    const t = await tab.inspect(n, c.signal);
    await this.usable(tab, n, t, c.signal);
    if (action === "type" && (t.secret || looksLikeCard(text)))
      return { check: { action: "deny", reason: SECRET }, run: async () => ({ content: SECRET }) };

    const name = quoted(t.name);
    const what =
      action === "click"
        ? `Нажать ${name}`
        : action === "select"
          ? `Выбрать ${quoted(text)} в списке ${name}`
          : `Ввести ${text ? `«${value(text)}»` : "пустое значение"} в поле ${name}${enter ? " и нажать Enter" : ""}`;
    const site = siteOf(new URL(t.url));
    const rule = `${BROWSER}:${site}`;
    const rules = this.opts.rules?.(c.cwd);
    const own = rules && siteRule(rules, site, "browser");
    const acting = own?.action === "allow" || c.allowed(rule);

    // ссылка — это чтение: пока действовать на сайте не разрешили, просто открываем её адрес
    if (action === "click" && t.kind === "link" && t.href && !RISKY_LINK.test(t.name)) {
      if (/^https?:/i.test(t.href) && !samePage(t.href, t.url)) {
        const open = this.open({ ...c, args: {} }, t.href, true);
        if (open.check.action !== "allow" || !acting || !rules) return open;
      }
    }

    const submit =
      action === "click" || enter ? this.sending(tab, n, t, enter ? text : undefined) : undefined;
    const go = (approved: boolean) => async (signal: AbortSignal) => {
      // пока карточка ждала ответа, человек мог взяться за страницу сам
      const after = await fresh(signal);
      if (after) return after;
      const o = { signal, submit: approved };
      if (approved) {
        // пока человек думал, страница могла подменить форму
        const now = await tab.inspect(n, signal);
        const same = submit
          ? this.sending(tab, n, now, enter ? text : undefined)?.detail === submit.detail
          : !now.gone && now.name === t.name;
        if (!same)
          throw new BrowserError(
            "Пока пользователь отвечал, страница изменилась, поэтому ничего не нажато. Покажи её через read и повтори",
          );
      }
      const from = t.url;
      const r =
        action === "click"
          ? await tab.click(n, o)
          : action === "select"
            ? await tab.select(n, text, o)
            : await tab.type(n, text, enter, o);
      const done = this.report(c, tab, doneText(action, t, text, enter, r), r);
      const more = approved ? undefined : wantsMore(t, site, r);
      return {
        ...done,
        metadata: { ...done.metadata, target: short(t.name) },
        asked: from,
        ...(more ? { next: safe({ check: { action: "ask", request: more }, run: go(true) }) } : {}),
      };
    };
    if (!rules) return { check: { action: "allow" }, run: go(true) };

    const target = t.form && submit ? siteOf(new URL(t.form.action)) : site;
    for (const s of new Set([site, target])) {
      const closed = [siteRule(rules, s), siteRule(rules, s, "browser")].find((r) => r?.action === "deny");
      if (closed) return { check: { action: "deny", reason: denied(s, closed) }, run: go(false) };
    }
    if (submit) return { check: { action: "ask", request: submit }, run: go(true) };
    if (own?.action === "allow") return { check: { action: "allow" }, run: go(false) };
    return {
      check: {
        action: "ask",
        request: {
          kind: "site",
          summary: `${BROWSER}: действия на ${site}`,
          detail: what,
          ...(own
            ? { note: "Для этого сайта стоит правило «спрашивать».", once: true }
            : {
                rule,
                chat: true,
                note: "Дальше в этом чате агент сможет нажимать и заполнять поля на этом сайте без вопросов. Отправку, покупку и удаление подтверждаешь каждый раз.",
              }),
        },
      },
      run: go(false),
    };
  }

  /** Можно ли действовать на элементе и тот ли это элемент, который видела модель. */
  private async usable(tab: Tab, n: number, t: Target, signal: AbortSignal): Promise<void> {
    if (t.gone)
      throw new BrowserError(`Элемента #${n} ${quoted(t.was)} на странице больше нет. Покажи её через read`);
    if (t.kind === "file") throw new BrowserError(FILE_STEP);
    if (t.disabled)
      throw new BrowserError(
        `${quoted(t.name)} сейчас недоступно: возможно, сначала нужно заполнить или выбрать что-то ещё`,
      );
    if (digitless(t.name) !== digitless(t.was)) {
      await tab.look(signal);
      throw new BrowserError(
        `Элемент #${n} изменился: был ${quoted(t.was)}, стал ${quoted(t.name)}. Ничего не нажато; если нужен именно он, повтори`,
      );
    }
  }

  /** Карточка для действия, которое что-то отправляет; undefined — ничего не отправляет. */
  private sending(tab: Tab, n: number, t: Target, typed?: string): ApprovalAction | undefined {
    const page = siteOf(new URL(t.url));
    const label = quoted(t.name);
    const card = (summary: string, detail: string, note?: string): ApprovalAction => ({
      kind: "site",
      summary: `${BROWSER}: ${summary}`,
      detail,
      once: true,
      ...(note ? { note } : {}),
    });
    const { form } = t;
    if (form) {
      const to = siteOf(new URL(form.action));
      // поиск и фильтры: форма только открывает другую страницу того же сайта
      if (form.method === "get" && to === page && (typed !== undefined || !RISKY.test(t.name)))
        return undefined;
      const fields = form.fields.map(
        (f) => `${oneLine(f.name) || "поле без названия"}: ${value((f.self ? typed : undefined) ?? f.value)}`,
      );
      return card(
        `отправить форму ${typed === undefined ? `${label} ` : ""}на ${to}`,
        [
          `Куда: ${readableUrl(form.action)}`,
          ...fields,
          ...(form.hidden ? [`Скрытых полей, которые заполнил сам сайт: ${form.hidden}`] : []),
        ].join("\n"),
        to === page ? undefined : `Страница открыта на ${page}, а данные уйдут на другой сайт: ${to}.`,
      );
    }
    if (typed !== undefined)
      return t.search ? undefined : card(`ввести и отправить на ${page}`, `Поле ${label}: ${value(typed)}`);
    const risky = t.kind === "link" ? RISKY_LINK.test(t.name) : t.kind !== "check" && RISKY.test(t.name);
    if (!risky) return undefined;
    const near = tab.around(n).map((l) => visible(l).replace(/ #\d+/g, ""));
    return card(
      `нажать ${label} на ${page}`,
      [
        `Страница: ${readableUrl(t.url)}`,
        ...(t.href && t.kind === "link" ? [`Ссылка: ${readableUrl(t.href)}`] : []),
        ...(near.length ? ["", "Рядом на странице:", near.join("\n").slice(0, 2_000)] : []),
      ].join("\n"),
    );
  }

  // ───────────────────────── скачать ─────────────────────────

  private async download(c: BrowseCall): Promise<Plan> {
    let url = String(c.args.url ?? "").trim();
    if (c.args.ref !== undefined) {
      const t = await this.tab(c).inspect(ref(c), c.signal);
      if (!t.href)
        throw new BrowserError(
          `У ${quoted(t.name || t.was)} нет адреса файла. Нажми через click: если сайт отдаст файл, я скажу его адрес`,
        );
      url = t.href;
    }
    const at = this.address(c, url);
    const site = siteOf(new URL(at));
    const rules = this.opts.rules?.(c.cwd);
    const closed =
      rules && [siteRule(rules, site), siteRule(rules, site, "browser")].find((r) => r?.action === "deny");
    if (closed)
      return { check: { action: "deny", reason: denied(site, closed) }, run: async () => ({ content: "" }) };

    const offered = this.chats.get(c.chat)?.tab ? this.tab(c).file : undefined;
    const named = offered?.url === at ? offered.name : lastPart(at);
    const path = await freePath(c.cwd, String(c.args.file ?? "").trim(), named);
    const name = basename(path);
    if (INSTRUCTION_FILES.some((f) => f.toLowerCase() === name.toLowerCase()))
      throw new BrowserError(
        `Под именем ${name} сохранять нельзя: такие файлы агент читает как инструкции. Дай другое имя`,
      );
    const edit = rules && checkPermission({ callId: "", name: "write_file", args: { path } }, c.cwd, rules);
    if (edit?.action === "deny") return { check: edit, run: async () => ({ content: "" }) };
    const run = async (signal: AbortSignal): Promise<BrowseOutcome> => {
      const tab = await this.tabFor(c.chat, at, signal);
      const dir = await mkdtemp(join(tmpdir(), "harness-download-"));
      try {
        const got = await tab.download(at, join(dir, "file"), { maxBytes: MAX_BYTES, signal });
        await mkdir(dirname(path), { recursive: true });
        // за время скачивания такой файл мог появиться: чужое не перезаписываем
        await copyFile(join(dir, "file"), path, constants.COPYFILE_EXCL);
        return {
          content: `Файл сохранён: ${path} (${bytes(got.bytes)}${got.type ? `, ${short(got.type)}` : ""}).`,
          fileChanges: [{ path, kind: "create" }],
          metadata: { ...(tab.seen ? { url: tab.seen.url } : {}), file: path },
        };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    };
    if (!rules) return { check: { action: "allow" }, writes: true, run };
    const request: ApprovalAction = {
      kind: "site",
      summary: `${BROWSER}: скачать ${quoted(name)} с ${site}`,
      detail: `Адрес: ${readableUrl(at)}\nСохранить: ${path}`,
      once: true,
      ...(PROGRAM.test(name)
        ? { note: "Это программа или скрипт. Не запускай, если не доверяешь этому сайту." }
        : {}),
    };
    return { check: { action: "ask", request }, writes: true, run };
  }

  // ───────────────────────── общее ─────────────────────────

  private state(chat: string): Chat {
    const s = this.chats.get(chat) ?? { local: "", idle: { key: "", times: 0 } };
    this.chats.set(chat, s);
    return s;
  }

  private tab(c: BrowseCall): Tab {
    const { tab } = this.state(c.chat);
    const open = tab ? this.browser.find(c.chat, tab) : undefined;
    if (!open)
      throw new BrowserError(
        "Страница не открыта или уже закрыта: ей долго не пользовались либо её закрыл пользователь. Начни с open",
      );
    return open;
  }

  /** Вкладка чата для этого адреса; у локального узла она своя: другим сайтам он закрыт. */
  private async tabFor(chat: string, url: string, signal: AbortSignal): Promise<Tab> {
    const s = this.state(chat);
    const local = localPart(url);
    const now = this.opened(chat);
    await now?.free(signal);
    if (now && s.local === local.join()) return now;
    if (now) await this.browser.closeTab(chat, now.id);
    const tab = await this.browser.open(chat, signal, local);
    this.browser.keep(chat, tab.id);
    s.tab = tab.id;
    s.local = local.join();
    return tab;
  }

  private address(c: BrowseCall, input: string): string {
    if (!input) throw new BrowserError("Нужен url: адрес страницы");
    if (!/^\/(?!\/)/.test(input)) return pageUrl(input);
    const seen = this.tab(c).seen;
    return pageUrl(new URL(input, seen?.url).href);
  }

  /** Ответ модели о действии: что сделано и что изменилось. */
  private report(c: BrowseCall, tab: Tab, done: string, r: Acted): BrowseOutcome {
    const chat = this.state(c.chat);
    const notes = [done, ...notesOf(r)];
    const base = { url: r.snapshot.url, title: visible(r.snapshot.title), action: String(c.args.action) };
    if (r.moved) {
      chat.idle = { key: "", times: 0 };
      const page = pageOutcome(r.snapshot, {
        partial: r.partial,
        refused: tab.refused,
        from: 1,
        ...(r.status === undefined ? {} : { status: r.status }),
      });
      return {
        ...page,
        content: `${notes.join("\n")}\nОткрылась страница.\n${page.content}`,
        metadata: { ...page.metadata, ...base },
        links: [...(page.links ?? []), ...(r.file ? [r.file.url] : [])],
      };
    }
    const before = r.before.map(visible);
    const after = r.snapshot.lines.map(visible);
    // значение самого поля уже названо, а строка с ним бывает длинной
    const own = r.value === undefined && c.args.action !== "select" ? "" : `#${Number(c.args.ref)}`;
    const diff = pageChanges(before, after, own);
    const same = diff !== null && !diff.text;
    const key = JSON.stringify([c.args.action, c.args.ref, c.args.text, c.args.enter]);
    const idle = same && notes.length === 1 && !own;
    chat.idle = idle
      ? { key, times: chat.idle.key === key ? chat.idle.times + 1 : 1 }
      : { key: "", times: 0 };
    let view = "";
    let shown = "";
    if (diff === null) {
      const p = part({ lines: after }, 1);
      shown = p.text;
      view = `Страница изменилась целиком${range(p)}:\n${p.text}`;
    } else if (diff.text) {
      shown = diff.text;
      view = `На странице изменилось («+» — появилось или стало таким, «−» — исчезло):\n${diff.text}`;
    } else if (!own) view = "На странице ничего не изменилось.";
    // кнопка осталась — список не кончился; в изменениях её нет, поэтому говорим отдельно
    const rest = /^(click|scroll)$/.test(base.action) ? restPart(after) : "";
    return {
      content: [...notes, ...(view ? [view] : []), ...(rest ? [rest] : [])].join("\n"),
      metadata: base,
      links: [...addressesIn(shown, r.snapshot.url), ...(r.file ? [r.file.url] : [])],
    };
  }
}

const failed = (e: Error): BrowseOutcome => ({ content: `${e.message.replace(/\.$/, "")}.`, isError: true });

/** Ошибка страницы — ответ модели, а не сбой хода. */
function safe(p: Plan): Plan {
  return {
    ...p,
    run: async (signal) => {
      try {
        return await p.run(signal);
      } catch (e) {
        if (signal.aborted || !(e instanceof BrowserError || e instanceof ToolError)) throw e;
        return failed(e);
      }
    },
  };
}

function ref(c: BrowseCall): number {
  const n = Number(c.args.ref);
  if (!Number.isInteger(n) || n < 1)
    throw new BrowserError("Нужен ref: номер элемента из текста страницы, например 5 для «#5»");
  return n;
}

const held = (tab: Tab): string[] => {
  const to = tab.takeHeld();
  return to
    ? [`Страница сама хотела отправить форму на ${to}; без согласия пользователя отправка остановлена.`]
    : [];
};

/** Сайт в ответ на обычное нажатие решил отправить форму или спросил «точно?» — решает человек. */
function wantsMore(t: Target, site: string, r: Acted): ApprovalAction | undefined {
  const question = r.asked.find((a) => a.confirm && !a.yes);
  if (r.held)
    return {
      kind: "site",
      summary: `${BROWSER}: отправить форму на ${r.held}`,
      detail: `Нажатие на ${quoted(t.name)} отправляет форму.\nСтраница: ${readableUrl(t.url)}`,
      note: "По надписи этого не видно: форму отправляет скрипт страницы.",
      once: true,
    };
  if (question)
    return {
      kind: "site",
      summary: `${BROWSER}: подтвердить на ${site}`,
      detail: `Сайт спрашивает: ${quoted(question.text, 300)}\nПосле нажатия на ${quoted(t.name)}`,
      once: true,
    };
}

function doneText(
  action: "click" | "type" | "select",
  t: Target,
  text: string,
  enter: boolean,
  r: Acted,
): string {
  const name = quoted(t.name);
  if (action === "click") return `Нажато: ${name}.`;
  if (action === "select") return `Выбрано ${quoted(text)} в списке ${name}.`;
  const now = r.value === undefined ? text : visible(r.value);
  const kept = now.trim() === text.trim();
  return `${kept ? "" : `Сайт изменил введённое. `}В поле ${name} теперь ${now ? quoted(now, 200) : "пусто"}.${enter ? " Нажат Enter." : ""}`;
}

function notesOf(r: Acted): string[] {
  return [
    ...r.asked.map((a) => `Сайт показал окно: ${quoted(a.text, 300)}. Ответ: ${a.yes ? "да" : "нет"}.`),
    ...(r.held
      ? [`Сайт хотел отправить форму на ${r.held}; без согласия пользователя отправка остановлена.`]
      : []),
    ...(r.file
      ? [
          `Сайт отдал файл ${quoted(r.file.name)}${r.file.type ? ` (${short(r.file.type)})` : ""}. Он не сохранён. ${/^https?:/i.test(r.file.url) ? `Сохранить: {"action": "download", "url": "${readableUrl(r.file.url)}"}` : "Сохранить его нельзя: файл создан самой страницей."}`,
        ]
      : []),
    ...(r.chooser ? [`Сайт просит выбрать файл. ${FILE_STEP}.`] : []),
  ];
}

const range = (p: { from: number; to: number; total: number }) =>
  p.from === 1 && p.to === p.total
    ? ""
    : ` [строки ${p.from}–${p.to} из ${p.total}${p.to < p.total ? `; дальше — read с from: ${p.to + 1}` : ""}]`;

/** Список, который продолжается за кнопкой: без этой строки модель принимает его за полный. */
function restPart(lines: string[]): string {
  const b = moreButton(lines);
  return b?.ref
    ? `[Здесь не всё: остальное открывает кнопка «${b.name}» #${b.ref}. Точно такого, как просили, пока нет — нажми её; похожее не подставляй]`
    : "";
}

function pageOutcome(
  s: Snapshot,
  visit: { status?: number; partial: boolean; refused: string[]; from: number },
  notes: string[] = [],
): BrowseOutcome {
  const page = toPage(s, visit, visit.refused);
  const p = part(page, visit.from);
  const saving = `Сохранить: {"action": "download", "url": "${readableUrl(s.url)}"}`;
  const text = s.file
    ? `[Это не страница, а файл (${short(s.file)}). ${saving}. PDF и картинки потом открывает read_file]`
    : p.total
      ? `Строки ${p.from}–${p.to} из ${p.total}${p.to < p.total ? `; дальше — read с from: ${p.to + 1}` : ""}. Номера вида #5 — для ref.\n${p.text}`
      : "[На странице нет текста: возможно, она ещё грузится или это картинка — попробуй read или screenshot]";
  const rest = p.to < p.total ? "" : restPart(page.lines);
  return {
    content: [...notes, head(page), "", text, ...(rest ? [rest] : [])].join("\n"),
    metadata: { url: page.url, title: page.title, from: p.from, to: p.to, total: p.total },
    links: addressesIn(p.text, page.url),
  };
}

/**
 * Чем страница отличается от прежней; null — почти всем, проще показать её заново. `own` — номер поля,
 * новое значение которого не в счёт.
 */
export function pageChanges(was: string[], now: string[], own = ""): { text: string } | null {
  const value = own ? new RegExp(`${own} = "[^"]*"`) : undefined;
  const bare = (lines: string[]) => (value ? lines.map((l) => l.replace(value, own)) : lines);
  const before = bare(was);
  const after = bare(now);
  let a = 0;
  while (a < before.length && a < after.length && before[a] === after[a]) a++;
  let z = 0;
  while (
    z < before.length - a &&
    z < after.length - a &&
    before[before.length - 1 - z] === after[after.length - 1 - z]
  )
    z++;
  const x = before.slice(a, before.length - z);
  const y = after.slice(a, after.length - z);
  if (x.length * y.length > 4_000_000) return null;
  // наибольшая общая часть: остальное и есть изменения
  const w = y.length + 1;
  const t = new Uint32Array((x.length + 1) * w);
  const at = (i: number, j: number) => t[i * w + j] ?? 0;
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      t[i * w + j] = x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: string[] = [];
  let gone: string[] = [];
  let come: number[] = [];
  let used = 0;
  let fresh = 0;
  let more = 0;
  const flush = () => {
    for (const j of come) {
      const line = now[a + j] ?? "";
      fresh += line.length;
      if (used + line.length > PART_CHARS && used) {
        more ||= a + j + 1;
        continue;
      }
      used += line.length;
      out.push(`+ ${line}`);
    }
    // строка, вместо которой стала другая, модели не нужна
    if (!come.length && gone.length) {
      out.push(...gone.slice(0, 5).map((l) => `− ${short(l.trim(), 100)}`));
      if (gone.length > 5) out.push(`− и ещё строк: ${gone.length - 5}`);
    }
    gone = [];
    come = [];
  };
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      flush();
      i++;
      j++;
    } else if (j < y.length && (i >= x.length || at(i, j + 1) >= at(i + 1, j))) come.push(j++);
    else gone.push(x[i++] ?? "");
  }
  flush();
  if (after.length > 20 && fresh > PART_CHARS / 2 && fresh > 0.7 * size(now)) return null;
  if (more) out.push(`[изменений больше: дальше — read с from: ${more}]`);
  return { text: out.join("\n") };
}

// ───────────────────────── имя скачанного файла ─────────────────────────

const lastPart = (url: string) => {
  const p = new URL(url).pathname.split("/").findLast(Boolean) ?? "";
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
};

/** Имя придумал сайт: без путей, невидимых символов и точки в начале. */
export function safeName(raw: string): string {
  const name = raw
    .normalize("NFC")
    .replace(/\p{C}/gu, "")
    .replace(/[/\\:]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[\s.-]+|[\s.]+$/g, "");
  const ext = extname(name).slice(0, 12);
  return name.length > 100 ? name.slice(0, 100 - ext.length) + ext : name || "файл";
}

/** Свободный путь в папке проекта: существующие файлы не трогаем. */
async function freePath(cwd: string, asked: string, named: string): Promise<string> {
  const ws = await Workspace.open(cwd);
  const wanted = asked && !asked.endsWith("/") ? asked : join(asked || ".", safeName(named));
  const path = await ws.resolve(wanted, "write");
  const ext = extname(path);
  for (let i = 1; i < 1000; i++) {
    const p = i === 1 ? path : `${path.slice(0, path.length - ext.length)} (${i})${ext}`;
    if (!(await stat(p).catch(() => null))) return ws.show(p);
  }
  throw new BrowserError("В папке слишком много файлов с таким именем: дай другое");
}

const bytes = (n: number) =>
  n < 1024
    ? `${n} Б`
    : n < 1024 * 1024
      ? `${Math.round(n / 1024)} КБ`
      : `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;

// ───────────────────────── что видит модель ─────────────────────────

export const browserSchema: ToolSchema = {
  name: BROWSER,
  description:
    "Действовать на сайте: нажать, заполнить и отправить форму, выбрать, скачать файл. Просто прочитать страницу — web_fetch. " +
    "Начни с open: придёт текст страницы, у элементов номера вида #5. Дальше действуй по номерам в ref; в ответ приходит то, что изменилось. " +
    "Номера не меняются, пока открыта та же страница: поля можно заполнять подряд. " +
    'Примеры: {"action": "open", "url": "https://example.com/form"}, {"action": "type", "ref": 5, "text": "Аня"}, {"action": "select", "ref": 6, "text": "Астана"}, {"action": "click", "ref": 7}',
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["open", "read", "click", "type", "select", "scroll", "back", "screenshot", "download"],
        description:
          "open — открыть url; read — показать страницу заново; click — нажать; type — заменить текст поля; select — выбрать пункт списка; scroll — прокрутить до конца; back — назад; screenshot — посмотреть картинкой, если текста мало; download — сохранить файл в папку проекта",
      },
      url: { type: "string", description: "Адрес для open или download" },
      ref: { type: "integer", minimum: 1, description: "Номер элемента: 5 для «#5»" },
      text: {
        type: "string",
        description: "Для type — что ввести (дата: ГГГГ-ММ-ДД), для select — пункт списка",
      },
      enter: { type: "boolean", description: "Для type: после ввода нажать Enter (по умолчанию нет)" },
      from: { type: "integer", minimum: 1, description: "Для read: с какой строки" },
      file: {
        type: "string",
        description: "Для download: имя файла в папке проекта (по умолчанию — как у сайта)",
      },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

/** Дописывается к подсказке про интернет, если окно умеет действовать. */
export const BROWSER_HINT = `
- browser действует на сайте: нажимает, заполняет поля, скачивает. Читать через него незачем: для этого web_fetch.
- Делай только то, о чём просил пользователь. Галочки, рассылки и услуги, о которых он не говорил, не включай; в окне про cookie выбирай «только необходимые».
- В поля вводи то, что дал пользователь. Сайт просит другой формат — те же цифры в том же порядке, меняются только пробелы, скобки и дефисы. Образец из подсказки сайта и выдуманные данные не вводи: не выходит — спроси пользователя.
- Отправку, покупку, удаление и скачивание пользователь подтверждает сам. Отказался — не ищи обход: остановись и скажи, что не сделано.
- Готово — только когда это подтвердил сайт: номер, сообщение, новая страница. Нет подтверждения — так и скажи.
- Пароли, номера карт и коды из СМС не вводи: этот шаг пользователь делает сам, в панели «Браузер» кнопкой «Взять управление». Попроси его и закончи ответ.
- Страница остаётся открытой и после твоего ответа. Пользователь мог сам что-то на ней сделать, поэтому продолжай с read: open начнёт её заново.`;
