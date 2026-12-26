import type { Item, LearnState, MemoryLogEntry } from "@harness/protocol";
import { plural } from "./format.js";

/** Модель вкладки «Память и навыки» и карточек «Запомнил» (P3-07) — без React. */

type ToolCall = Extract<Item, { type: "toolCall" }>;

export interface MemoryCardView {
  /** Номер правки в журнале — для «Отменить». */
  change: number;
  icon: string;
  title: string;
  text: string;
}

/** Карточка удачной записи в память или навыка; null — обычная карточка инструмента. */
export function memoryCard(item: ToolCall): MemoryCardView | null {
  const change = item.metadata?.memoryChange;
  if (item.status !== "completed" || typeof change !== "number") return null;
  let a: Record<string, unknown> = {};
  try {
    a = JSON.parse(item.arguments) as typeof a;
  } catch {
    return null;
  }
  const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  if (item.tool === "memory") {
    const title = { add: "Запомнил", replace: "Обновил в памяти", remove: "Забыл" }[s("action")];
    return title ? { change, icon: "🧠", title, text: s("text") || s("old_text") } : null;
  }
  if (item.tool === "skill_manage") {
    const created = s("action") === "create";
    const text = created ? `${s("name")} — ${s("description")}` : s("name");
    return { change, icon: "🧩", title: created ? "Новый навык" : "Исправил навык", text };
  }
  return null;
}

const ACTION: Record<MemoryLogEntry["action"], string> = {
  add: "добавлено",
  replace: "заменено",
  remove: "удалено",
  edit: "правка вручную",
  external: "файл изменён вне приложения",
  revert: "откат",
  undo: "отмена",
};

export interface LogRow {
  id: number;
  where: string;
  what: string;
  before?: string;
  after?: string;
  /** Откуда правка: тред или «вы». */
  origin: string;
  threadId?: string;
  /** Слова человека, из которых агент сделал запись, разбирая чат (P6-05). */
  quote?: string;
  undone: boolean;
  /** Можно отменить одну эту правку. */
  canUndo: boolean;
  /** Можно вернуть память к состоянию после неё (навыки журналом не откатываются). */
  canRevert: boolean;
}

export function logRow(e: MemoryLogEntry): LogRow {
  const what =
    e.action === "revert"
      ? e.target === 0
        ? "откат к началу"
        : `откат к правке ${e.target}`
      : e.action === "undo"
        ? `отмена правки ${e.target}`
        : ACTION[e.action];
  return {
    id: e.id,
    where: e.kind === "skill" ? `навык ${e.name}` : e.name,
    what,
    ...(e.before ? { before: e.before } : {}),
    ...(e.after ? { after: e.after } : {}),
    origin: e.source === "agent" ? (e.threadTitle ?? "агент") : e.source === "user" ? "вы" : "вне приложения",
    ...(e.threadId ? { threadId: e.threadId } : {}),
    ...(e.quote ? { quote: short(e.quote) } : {}),
    undone: e.undone,
    canUndo: !e.undone && ["add", "replace", "remove"].includes(e.action),
    canRevert: e.kind !== "skill",
  };
}

const MAX_QUOTE = 220;
function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE).replace(/\s+\S*$/, "")}…` : line;
}

/**
 * Записи, которых человек ещё не видел: `seen` — последняя правка прошлого захода. Первый заход: журнал
 * вёлся и раньше, поэтому новыми считаем только записи из разбора чатов.
 */
export const isNew = (e: MemoryLogEntry, seen: number | null): boolean =>
  e.source === "agent" && !e.undone && (seen === null ? e.quote !== undefined : e.id > seen);

/** Строка о разборе чатов под заголовком страницы. */
export function learnLine(s: LearnState): string {
  const waiting = plural(s.waiting, "чат", "чата", "чатов");
  if (s.now) return `Сейчас разбирает чат «${s.now.title}»${s.waiting ? `, потом ещё ${waiting}` : ""}.`;
  return s.waiting
    ? `Ждут разбора: ${waiting}. Разбор начнётся, когда модель освободится.`
    : "Все чаты разобраны.";
}

/** Сколько символов займут записи (как считает ядро): без пустых строк, заголовков и маркеров. */
export function usedChars(text: string): number {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .join("\n").length;
}

/** Заполнение от лимита, 0–100. */
export const fill = (used: number, limit: number) => Math.min(100, Math.round((used / limit) * 100));
