import { statSync } from "node:fs";
import type { Schedule, ScheduleHold, ScheduleNotice, ScheduleRun, ScheduleTask } from "@harness/protocol";
import type { Journal } from "./journal.js";
import type { Models } from "./models.js";
import type { Runner } from "./runner.js";
import type { ScheduledTurn, ScheduleRecord, SessionStore } from "./store/store.js";

/** Как часто смотреть на часы. Таймер на час запуска не годится: пока Mac спит, таймеры стоят. */
const CHECK_MS = 30_000;
/** Часы скакнули дальше — Mac спал. */
const SLEPT_MS = 3 * CHECK_MS;
/** Сразу после пробуждения нет сети, а просыпается Mac и сам, на несколько секунд. */
const SETTLE_MS = 60_000;

/** Ближайший момент после `after`, когда по часам Mac наступает `time` в один из дней недели. */
export function nextAfter(after: Date, time: string, days: readonly number[]): Date | undefined {
  const [h = 0, m = 0] = time.split(":").map(Number);
  for (let d = 0; d <= 7; d++) {
    const at = new Date(after.getFullYear(), after.getMonth(), after.getDate() + d, h, m);
    if (at > after && days.includes(at.getDay() || 7)) return at;
  }
  return undefined;
}

/** Начало текста одной строкой, без разметки: для уведомления. */
export function plainStart(text: string, max = 160): string {
  const line = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+])\s+/gm, "")
    .replace(/[*_`]{1,3}(?=\S)|(?<=\S)[*_`]{1,3}/g, "")
    .replace(/\s*\|\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max).replace(/\s+\S*$/, "")}…` : line;
}

export interface SchedulerOptions {
  store: SessionStore;
  runner: Runner;
  /** Нет — модель подменили (тесты): считаем, что она на месте. */
  models?: Models | undefined;
  /** Модель нового чата. */
  model: () => string;
  journal?: Journal | undefined;
  /** Открыто ли приложение: сайты агенту открывает оно. */
  appOpen: () => boolean;
  /** Чего чат ждёт от человека, словами; undefined — ничего. */
  waiting: (threadId: string) => string | undefined;
  now?: () => Date;
}

/**
 * Расписание (P6-02, D-096). Каждый запуск — новый чат с чистым контекстом и одним сообщением. Права те
 * же, что у обычного чата: всё, для чего нужна карточка, ждёт человека. Нельзя начать сейчас — задача
 * задерживается и начинается сама, когда причина уйдёт. Сколько бы запусков ни пропустили, догоняем один.
 */
export class Scheduler {
  private readonly o: SchedulerOptions;
  private readonly now: () => Date;
  private readonly held = new Map<string, ScheduleHold>();
  /** Чаты запусков, о чьём ожидании человеку уже сказано. */
  private readonly asked = new Set<string>();
  private readonly changeListeners = new Set<(all: Schedule[]) => void>();
  private readonly noticeListeners = new Set<(n: ScheduleNotice) => void>();
  private readonly offs: Array<() => void> = [];
  private timer: NodeJS.Timeout | undefined;
  private soon: NodeJS.Immediate | undefined;
  private checking: Promise<void> | undefined;
  private lastLook: number | undefined;
  private settledAt = 0;

  constructor(o: SchedulerOptions) {
    this.o = o;
    this.now = o.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), CHECK_MS);
    this.timer.unref();
    this.offs.push(
      this.o.store.subscribe((e) => {
        if (e.type === "turn/completed") this.finished(e.threadId, e);
        else if (e.type.startsWith("turn/") || e.type === "thread/archived") this.runChanged(e.threadId);
      }),
    );
    const models = this.o.models?.onChange(() => this.poke());
    if (models) this.offs.push(models);
    this.poke();
  }

  stop(): void {
    clearInterval(this.timer);
    clearImmediate(this.soon);
    this.timer = undefined;
    for (const off of this.offs.splice(0)) off();
  }

  onChange(l: (all: Schedule[]) => void): () => void {
    this.changeListeners.add(l);
    return () => this.changeListeners.delete(l);
  }

  onNotice(l: (n: ScheduleNotice) => void): () => void {
    this.noticeListeners.add(l);
    return () => this.noticeListeners.delete(l);
  }

  list(): Schedule[] {
    return this.o.store.listSchedules().map((s) => this.view(s));
  }

  /** Папку проверяем сразу: об опечатке лучше узнать сейчас, а не в девять утра. */
  save(task: ScheduleTask, id?: string): Schedule {
    if (!isFolder(task.cwd)) throw new Error(`Папка не найдена: ${task.cwd}`);
    return this.edited(this.o.store.saveSchedule(task, id));
  }

  setEnabled(id: string, on: boolean): Schedule {
    return this.edited(this.o.store.setScheduleEnabled(id, on));
  }

  /** Возвращает удалённую задачу. Её чаты остаются. */
  remove(id: string): Schedule | undefined {
    const s = this.o.store.getSchedule(id);
    const was = s && this.view(s);
    this.o.store.removeSchedule(id);
    this.held.delete(id);
    this.changed();
    return was;
  }

  /** «Запустить сейчас». Другие чаты не мешают: человек видит, что они заняты, и решил сам. */
  async run(id: string): Promise<{ threadId: string; turnId: string }> {
    const s = this.o.store.getSchedule(id);
    if (!s) throw new Error("Такой задачи уже нет");
    const hold = this.ownHold(s) ?? (await this.modelHold());
    if (hold) throw new Error(hold.text);
    return this.begin(s);
  }

  /** Что-то изменилось: посмотреть, не пора ли, не дожидаясь следующей минуты. */
  poke(): void {
    if (!this.timer || this.soon) return;
    this.soon = setImmediate(() => {
      this.soon = undefined;
      // идущая проверка новости могла уже не заметить
      void (this.checking ?? Promise.resolve()).then(() => this.check());
    });
  }

  /** Чат запуска спросил человека или получил ответ. */
  runChanged(threadId: string): void {
    const { store } = this.o;
    const thread = store.getThread(threadId);
    if (!thread?.schedule) return;
    const about = this.o.waiting(threadId);
    if (!about) this.asked.delete(threadId);
    else if (!this.asked.has(threadId) && this.ownTurn(threadId)) {
      this.asked.add(threadId);
      this.notice({
        scheduleId: thread.schedule,
        title: thread.title,
        kind: "waiting",
        text: about,
        threadId,
      });
    }
    this.changed();
    // ждёт человека — модель свободна для следующей задачи
    this.poke();
  }

  /** Чат запуска открыли. */
  seen(threadId: string): void {
    if (!this.o.store.isUnseen(threadId)) return;
    this.o.store.setSeen(threadId);
    this.changed();
  }

  /** Запустить то, чему пора. Одновременно — одна проверка. */
  check(): Promise<void> {
    this.checking ??= this.look()
      .catch((e: unknown) => this.o.journal?.failure(e))
      .finally(() => {
        this.checking = undefined;
      });
    return this.checking;
  }

  private async look(): Promise<void> {
    const now = this.now().getTime();
    const slept = this.lastLook !== undefined && now - this.lastLook > SLEPT_MS;
    this.lastLook = now;
    if (slept) this.settledAt = now + SETTLE_MS;
    if (now < this.settledAt) return;
    for (const { s } of this.due()) {
      // пока спрашивали про модель, агента могли занять, а задачу — поменять
      const hold =
        this.ownHold(s) ?? this.busyHold() ?? this.appHold(s) ?? (await this.modelHold()) ?? this.busyHold();
      const fresh = this.due().find((d) => d.s.id === s.id)?.s;
      if (!fresh || hold) {
        this.setHold(s, fresh && hold);
        continue;
      }
      const { threadId, turnId } = this.begin(fresh);
      this.o.journal?.action(
        "scheduleRun",
        { threadId, turnId, value: "auto", text: fresh.title },
        { text: fresh.text },
      );
    }
  }

  /** Задачи, чьё время вышло; первой — та, что ждёт дольше. */
  private due(): Array<{ s: ScheduleRecord; at: Date }> {
    const now = this.now();
    const out: Array<{ s: ScheduleRecord; at: Date }> = [];
    for (const s of this.o.store.listSchedules()) {
      if (!s.enabled) continue;
      // часы перевели назад: иначе задача молчала бы до прежнего времени
      if (Date.parse(s.since) > now.getTime() + SLEPT_MS) this.o.store.touchSchedule(s.id);
      const at = nextAfter(new Date(s.since), s.time, s.days);
      if (at && at <= now) out.push({ s, at });
    }
    return out.sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  /** Чат, сообщение и отметка «этот запуск был» — одной записью: сбой посередине не запустит дважды. */
  private begin(s: ScheduleRecord): { threadId: string; turnId: string } {
    const { store, runner } = this.o;
    const due = this.due().some((d) => d.s.id === s.id);
    const run = store.atomic(() => {
      if (due) store.touchSchedule(s.id);
      const thread = store.createThread({
        cwd: s.cwd,
        model: this.o.model(),
        title: s.title,
        web: s.web,
        ...(s.effort ? { effort: s.effort } : {}),
        schedule: s.id,
      });
      return { threadId: thread.id, turnId: runner.submit(thread.id, { text: s.text }).turnId };
    });
    this.held.delete(s.id);
    this.changed();
    return run;
  }

  /** Что мешает самой задаче: и по часам, и по кнопке. */
  private ownHold(s: ScheduleRecord): ScheduleHold | undefined {
    const runs = this.runs(s).map((r) => r.status);
    if (runs.includes("waiting"))
      return { reason: "previous", text: "Прошлый запуск ещё не закончен: он ждёт тебя." };
    if (runs.includes("running")) return { reason: "busy", text: "Прошлый запуск ещё идёт." };
    if (!isFolder(s.cwd)) return { reason: "folder", text: `Папка не найдена: ${s.cwd}` };
    return undefined;
  }

  private busyHold(): ScheduleHold | undefined {
    const busy = this.o.store.busyThreads().some((id) => !this.o.waiting(id));
    return busy
      ? { reason: "busy", text: "Агент занят в другом чате. Начну, когда он закончит." }
      : undefined;
  }

  private appHold(s: ScheduleRecord): ScheduleHold | undefined {
    if (!s.web || this.o.appOpen()) return undefined;
    return { reason: "app", text: "Приложение закрыто, а сайты открывает оно. Начну, когда его откроют." };
  }

  private async modelHold(): Promise<ScheduleHold | undefined> {
    const { models } = this.o;
    if (!models) return undefined;
    if (models.switching) return { reason: "model", text: "Модель ещё загружается." };
    try {
      await models.resolve();
      return undefined;
    } catch (e) {
      return { reason: "model", text: (e as Error).message };
    }
  }

  private setHold(s: ScheduleRecord, hold: ScheduleHold | undefined): void {
    const was = this.held.get(s.id);
    if (was?.reason === hold?.reason && was?.text === hold?.text) return;
    if (hold) this.held.set(s.id, hold);
    else this.held.delete(s.id);
    this.changed();
    // занят — это ненадолго, говорить не о чем
    if (!hold || hold.reason === was?.reason || hold.reason === "busy") return;
    this.o.journal?.action("scheduleRun", { value: "auto", text: s.title, refused: hold.text });
    this.notice({ scheduleId: s.id, title: s.title, kind: "held", text: hold.text });
  }

  private finished(threadId: string, e: { turnId: string; status: string; error?: string | undefined }) {
    const { store } = this.o;
    this.asked.delete(threadId);
    const thread = store.getThread(threadId);
    if (thread?.schedule && store.firstTurn(threadId) === e.turnId && e.status !== "interrupted") {
      const limit = "limit" in e && e.limit;
      const answer = store
        .history(threadId)
        .findLast(({ item }) => item.type === "agentMessage" && item.turnId === e.turnId)?.item;
      this.notice({
        scheduleId: thread.schedule,
        title: thread.title,
        kind: e.status === "failed" ? "failed" : limit ? "limit" : "done",
        text:
          e.status === "failed"
            ? // вид ошибки (`network: …`) нужен журналу, а не человеку
              (e.error?.replace(/^[a-z_]+: /, "") ?? "Не получилось")
            : limit
              ? "Закончились шаги, задача может быть не закончена."
              : (answer?.type === "agentMessage" && plainStart(answer.text)) || "Готово",
        threadId,
      });
    }
    if (thread?.schedule) this.changed();
    this.poke();
  }

  /** Идёт первый ход чата, тот самый запуск: дальше в чате уже человек. */
  private ownTurn(threadId: string): boolean {
    const { store } = this.o;
    return store.activeTurn(threadId)?.id === store.firstTurn(threadId);
  }

  private runs(s: ScheduleRecord): ScheduleRun[] {
    return this.o.store.scheduledTurns(s.id).map((t) => this.runView(t));
  }

  private runView(t: ScheduledTurn): ScheduleRun {
    const active = t.status === "running" || t.status === "queued";
    const status = active
      ? this.o.waiting(t.threadId)
        ? "waiting"
        : "running"
      : t.status === "failed"
        ? "failed"
        : t.status === "interrupted"
          ? "stopped"
          : t.limit
            ? "limit"
            : "done";
    return {
      threadId: t.threadId,
      turnId: t.turnId,
      at: t.at,
      status,
      ...(t.error ? { error: t.error } : {}),
      ...(t.unseen && !active ? { unseen: true } : {}),
    };
  }

  private view(s: ScheduleRecord): Schedule {
    const { since, ...task } = s;
    const next = s.enabled ? nextAfter(new Date(since), s.time, s.days) : undefined;
    const held = s.enabled ? this.held.get(s.id) : undefined;
    return {
      ...task,
      ...(next ? { nextAt: next.toISOString() } : {}),
      ...(held ? { held } : {}),
      runs: this.runs(s),
    };
  }

  private edited(s: ScheduleRecord): Schedule {
    this.held.delete(s.id);
    this.changed();
    this.poke();
    return this.view(s);
  }

  private changed(): void {
    if (this.changeListeners.size === 0) return;
    const all = this.list();
    for (const l of this.changeListeners) l(all);
  }

  private notice(n: ScheduleNotice): void {
    for (const l of this.noticeListeners) l(n);
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
