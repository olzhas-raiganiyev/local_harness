import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MEMORY } from "./memory.js";
import { SKILL_MANAGE } from "./skills.js";
import type { HistoryEntry } from "./store/store.js";

/**
 * Пинки (P3-06, D-067; идея Hermes Agent, MIT): служебные сообщения «есть ли что запомнить?».
 * Пишутся элементами истории, поэтому она только дополняется и кэш префикса цел.
 */
export interface NudgeOptions {
  /** Каждое N-е сообщение пользователя без записи в память; 0 — выключено. */
  memoryTurns: number;
  /** Каждые N вызовов инструментов без записи навыка; 0 — выключено. */
  skillCalls: number;
  /** Перед резюме старой части разговора — шаг «сохрани важное». */
  beforeCompaction: boolean;
}

export const DEFAULT_NUDGES: NudgeOptions = { memoryTurns: 10, skillCalls: 15, beforeCompaction: true };

const count = (v: unknown, def: number) =>
  v === false ? 0 : typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : def;

/** `config.json`: `{"nudges": false}` или `{"nudges": {"memoryTurns": 20, "skillCalls": 0}}`. */
export function loadNudgeOptions(home: string): NudgeOptions | false {
  let v: unknown;
  try {
    v = (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { nudges?: unknown } | null)?.nudges;
  } catch {
    // нет файла или битый — настройки по умолчанию
  }
  if (v === false) return false;
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return {
    memoryTurns: count(o.memoryTurns, DEFAULT_NUDGES.memoryTurns),
    skillCalls: count(o.skillCalls, DEFAULT_NUDGES.skillCalls),
    beforeCompaction: o.beforeCompaction !== false,
  };
}

export const NUDGE_TEXT = {
  memory:
    "[Служебно: проверка памяти. Если в разговоре выше пользователь назвал постоянное предпочтение, правило или факт, которого ещё нет в памяти, — сохрани его через memory. Если нет — ничего не делай. Об этой проверке не пиши; ответь на следующее сообщение пользователя как обычно.]",
  skill:
    "[Служебно: проверка навыков. Продолжай задачу пользователя как обычно. Если по пути нашёлся неочевидный порядок действий, который пригодится в других сессиях, — перед итоговым ответом сохрани его через skill_manage. Обычную работу навыком не сохраняй. Об этой проверке не пиши.]",
  schedule:
    "[Служебно: следующее сообщение отправлено само, по расписанию, которое составил пользователь. Сейчас его может не быть рядом. Доведи задачу до конца без вопросов: что можно решить самому, реши и напиши об этом в итоге. Команды bash и действия на сайтах ждут его разрешения, и работа на них встаёт: где хватает файловых инструментов и web_fetch, обойдись ими, а что без разрешения не сделать, оставь напоследок. Итог напиши так, чтобы он был понятен без остальной переписки. Если дальше пользователь напишет сам, значит, он уже рядом. Об этой записке не упоминай.]",
  compaction:
    "[Служебно: старая часть разговора сейчас будет заменена кратким резюме, и слова пользователя из неё пропадут. Перечитай каждое его сообщение целиком: нет ли там, кроме самой задачи, предпочтения, правила или факта на будущее («всегда», «на будущее», «у нас принято», «запомни»). Есть, а в памяти ещё нет — сохрани сейчас через memory его словами; порядок действий на будущее — через skill_manage. Сама задача и её условия («тесты не меняй»), содержание файлов, твои приёмы работы, язык и стиль ответов — не для памяти. Если кроме задачи пользователь ничего не говорил — ответь «нет».]",
} as const;
export type NudgeKind = keyof typeof NUDGE_TEXT;

/** Инструменты, которые исполняются на шаге перед компакцией. */
export const FLUSH_TOOLS = new Set([MEMORY, SKILL_MANAGE]);

/** Сколько набралось с последнего пинка этого вида или с последней записи. */
function since(entries: HistoryEntry[], kind: "memory" | "skill"): number {
  const tool = kind === "memory" ? MEMORY : SKILL_MANAGE;
  let n = 0;
  for (const { item } of entries) {
    if (item.type === "nudge" && item.kind === kind) n = 0;
    else if (item.type === "toolCall" && item.tool === tool && item.status === "completed") n = 0;
    else if (item.type === (kind === "memory" ? "userMessage" : "toolCall")) n++;
  }
  return n;
}

/** Перед сообщением пользователя: оно станет N-м без записи в память. */
export const memoryNudgeDue = (entries: HistoryEntry[], every: number) =>
  every > 0 && since(entries, "memory") + 1 >= every;

export const skillNudgeDue = (entries: HistoryEntry[], every: number) =>
  every > 0 && since(entries, "skill") >= every;
