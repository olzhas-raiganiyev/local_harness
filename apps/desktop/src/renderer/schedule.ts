import type { Schedule, ScheduleRun, Thread, ThreadInfo } from "@harness/protocol";
import { when } from "./format.js";

/** Слова и правила страницы «Расписание» (P6-02). */

export const DAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"] as const;
export const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
export const WORK_DAYS = [1, 2, 3, 4, 5];
const ONE_DAY = [
  "по понедельникам",
  "по вторникам",
  "по средам",
  "по четвергам",
  "по пятницам",
  "по субботам",
  "по воскресеньям",
];

export const sameDays = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((d) => b.includes(d));

export function daysText(days: readonly number[]): string {
  if (sameDays(days, EVERY_DAY)) return "каждый день";
  if (sameDays(days, WORK_DAYS)) return "по будням";
  if (sameDays(days, [6, 7])) return "по выходным";
  if (days.length === 1) return ONE_DAY[(days[0] ?? 1) - 1] ?? "";
  return [...days]
    .sort((a, b) => a - b)
    .map((d) => DAYS[d - 1])
    .join(", ");
}

/** «9», «930», «9.30», «21:15» → «09:00», «09:30», «09:30», «21:15»; не время — null. */
export function parseTime(text: string): string | null {
  const m = /^(\d{1,2})(?:\s*[:.,\-\s]\s*(\d{1,2})|(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2] ?? m[3] ?? 0)];
  return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
}

const clock = (d: Date) => d.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });

/** Когда запустится: «сегодня в 09:00», «завтра в 09:00», «пт, 9 января, в 09:00». */
export function nextText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(now)) / 86_400_000);
  if (days <= 0) return `сегодня в ${clock(d)}`;
  if (days === 1) return `завтра в ${clock(d)}`;
  const date = d.toLocaleDateString("ru", { weekday: "short", day: "numeric", month: "long" });
  return `${date}, в ${clock(d)}`;
}

/** Когда был запуск: сегодня — время, раньше — ещё и день. */
export function runTime(iso: string, now = new Date()): string {
  const day = when(iso, now);
  const time = clock(new Date(iso));
  return day === time ? `сегодня, ${time}` : `${day}, ${time}`;
}

export const RUN_TEXT: Record<ScheduleRun["status"], string> = {
  running: "работает",
  waiting: "ждёт тебя",
  done: "готово",
  limit: "закончились шаги",
  failed: "не получилось",
  stopped: "остановлено",
};

/** Сколько запусков просят внимания: ждут ответа или закончились, а чат не открыт. */
export const newsCount = (all: readonly Schedule[]): number =>
  all.reduce((n, s) => n + s.runs.filter((r) => r.status === "waiting" || r.unseen).length, 0);

/**
 * Чаты для списка слева: от каждой задачи — только последний запуск, иначе через месяц список был бы из
 * одних «Проверь цены». Прежние — на странице «Расписание» и в поиске. Работающие, ждущие ответа и
 * открытый сейчас видны всегда.
 */
export function listedThreads(
  threads: Thread[],
  info: Record<string, ThreadInfo>,
  currentId: string | null,
): Thread[] {
  const last = new Map<string, Thread>();
  for (const t of threads) {
    const was = t.schedule && last.get(t.schedule);
    if (t.schedule && (!was || was.createdAt < t.createdAt)) last.set(t.schedule, t);
  }
  return threads.filter(
    (t) =>
      !t.schedule ||
      last.get(t.schedule) === t ||
      t.id === currentId ||
      (info[t.id]?.status ?? "idle") !== "idle",
  );
}
