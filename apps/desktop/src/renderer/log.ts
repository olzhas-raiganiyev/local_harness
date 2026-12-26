import type { LogEntry, LogFilter, LogGroup } from "@harness/protocol";
import { createContext } from "react";

/** Журнал в настройках (U-06) — без разметки: что показать, как склеить страницы, чьи ошибки сообщать. */

export interface LogBridge {
  /** Спросить, куда сохранить, и сохранить. null — передумали. */
  save(filter: LogFilter): Promise<string | null>;
}
export const logBridge = (): LogBridge | undefined => globalThis.window?.harness?.log;

/** Открыть журнал этого чата. Вне приложения с настройками — ничего не делает. */
export const OpenLog = createContext<(group?: LogGroup) => void>(() => {});

export const GROUPS: { key: LogGroup | undefined; label: string }[] = [
  { key: undefined, label: "Все" },
  { key: "model", label: "Модель" },
  { key: "actions", label: "Действия" },
  { key: "errors", label: "Ошибки" },
];

/** Пустые поля в запрос не идут. */
export function cleanFilter(f: {
  group?: LogGroup | undefined;
  threadId?: string | undefined;
  query?: string | undefined;
}): LogFilter {
  const query = f.query?.trim();
  return {
    ...(f.group ? { group: f.group } : {}),
    ...(f.threadId ? { threadId: f.threadId } : {}),
    ...(query ? { query } : {}),
  };
}

/** Записи новыми вверх, без повторов: страница и опрос могут прийти внахлёст. */
export function joinEntries(newer: LogEntry[], older: LogEntry[]): LogEntry[] {
  const seen = new Set(newer.map((e) => e.id));
  return [...newer, ...older.filter((e) => !seen.has(e.id))];
}

export const clock = (iso: string): string => new Date(iso).toLocaleTimeString("ru");

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Заголовок дня в списке. */
export function dayTitle(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  if (days <= 0) return "Сегодня";
  if (days === 1) return "Вчера";
  return d.toLocaleDateString("ru", { day: "numeric", month: "long" });
}

export interface LogDay {
  day: string;
  title: string;
  entries: LogEntry[];
}

export function groupDays(entries: LogEntry[], now = new Date()): LogDay[] {
  const days: LogDay[] = [];
  for (const e of entries) {
    const day = e.id.slice(0, 10);
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(e);
    else days.push({ day, title: dayTitle(e.at, now), entries: [e] });
  }
  return days;
}

/** Первая непустая строка — подпись свёрнутого сообщения. */
export function firstLine(text: string, max = 120): string {
  const line = text.trimStart().split("\n", 1)[0]?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

export interface WindowError {
  where: "window";
  text: string;
  stack?: string;
}

/**
 * Ошибка окна для журнала. undefined — писать не о чем: отказ демона он записал сам, а
 * «ResizeObserver loop» — предупреждение браузера, после которого всё работает.
 */
export function windowError(e: unknown): WindowError | undefined {
  const text = (e instanceof Error ? e.message : String(e ?? "")).slice(0, 5_000);
  if (!text || text.startsWith("ResizeObserver loop")) return undefined;
  if (e instanceof Error && e.name === "RpcClientError") return undefined;
  return {
    where: "window",
    text,
    ...(e instanceof Error && e.stack ? { stack: e.stack.slice(0, 20_000) } : {}),
  };
}
