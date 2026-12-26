import { z } from "zod";
import { ReasoningEffort, ScheduleId, ThreadId, Timestamp, TurnId } from "./items.js";

/** Расписание (0.24.0, P6-02): задача, которую агент запускает сам в выбранные дни и время. */

/** День недели: 1 — понедельник, 7 — воскресенье. */
export const WeekDay = z.number().int().min(1).max(7);
/** Время по часам этого Mac. */
export const DayTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "время в виде ЧЧ:ММ");

/** Что задаёт человек. */
export const ScheduleTask = z.object({
  title: z.string().min(1).max(200),
  /** Сообщение, с которого начнётся чат каждого запуска. */
  text: z.string().trim().min(1).max(20_000),
  cwd: z.string().startsWith("/"),
  web: z.boolean(),
  /** Нет — как настроено у модели. */
  effort: ReasoningEffort.optional(),
  time: DayTime,
  days: z.array(WeekDay).min(1).max(7),
});
export type ScheduleTask = z.infer<typeof ScheduleTask>;

/** Один запуск — один чат. Состояние — его первого хода: дальше это обычный разговор. */
export const ScheduleRun = z.object({
  threadId: ThreadId,
  turnId: TurnId,
  at: Timestamp,
  /** waiting — ждёт человека; limit — кончились шаги; stopped — остановил человек. */
  status: z.enum(["running", "waiting", "done", "limit", "failed", "stopped"]),
  error: z.string().optional(),
  /** Закончился, а чат ещё не открывали. */
  unseen: z.boolean().optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRun>;

/**
 * Время вышло, а запустить нельзя: приложение закрыто (сайты открывает оно), модель не загружена, папки
 * нет, прошлый запуск не закончен, агент занят. Запустится само, как только причина уйдёт.
 */
export const ScheduleHold = z.object({
  reason: z.enum(["app", "model", "folder", "previous", "busy"]),
  text: z.string(),
});
export type ScheduleHold = z.infer<typeof ScheduleHold>;

export const Schedule = ScheduleTask.extend({
  id: ScheduleId,
  enabled: z.boolean(),
  createdAt: Timestamp,
  /** Ближайший запуск; у выключенной задачи нет. */
  nextAt: Timestamp.optional(),
  held: ScheduleHold.optional(),
  /** Последние запуски, новые первыми. */
  runs: z.array(ScheduleRun),
});
export type Schedule = z.infer<typeof Schedule>;

/** Новость о запуске для человека: приложение решает, показать её системным уведомлением или в окне. */
export const ScheduleNotice = z.object({
  scheduleId: ScheduleId,
  title: z.string(),
  kind: z.enum(["done", "limit", "failed", "waiting", "held"]),
  text: z.string(),
  /** Чат запуска; у задержки его ещё нет. */
  threadId: ThreadId.optional(),
});
export type ScheduleNotice = z.infer<typeof ScheduleNotice>;

/** Новость одной строкой: одна и та же в системном уведомлении и в окне. */
export function noticeText(n: ScheduleNotice): string {
  switch (n.kind) {
    case "done":
      return /^готово/i.test(n.text) ? n.text : `Готово. ${n.text}`;
    case "failed":
      return `Не получилось. ${n.text}`;
    case "held":
      return `Пока не запустилась. ${n.text}`;
    default:
      return n.text;
  }
}
