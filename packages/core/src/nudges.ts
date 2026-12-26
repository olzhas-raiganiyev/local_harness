import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sameWork } from "./learn-words.js";
import { MEMORY } from "./memory.js";
import { SKILL_MANAGE, SKILL_VIEW, type SkillStore } from "./skills.js";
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
  skillHint:
    "[Служебно: похожую работу ты уже делал, вот её порядок из навыка {name}. Иди сразу по нему, а не разбирайся заново; даты, числа и имена файлов возьми из нового сообщения. Работа всё-таки другая — не обращай внимания. Об этой записке не пиши.]\n\n{body}\n\n[Конец навыка. Сейчас задача такая, даты и имена бери отсюда: «{task}»]",
} as const;
export type NudgeKind = keyof typeof NUDGE_TEXT;

/** Длиннее в записку не кладём: такой навык модель откроет сама. */
const MAX_HINT = 4_000;

/** Самый похожий на эту работу навык; undefined — похожего нет. */
function nearest<T extends { name: string; description: string; text: string }>(
  message: string,
  skills: T[],
): T | undefined {
  let best: { skill: T; score: number } | undefined;
  for (const skill of skills) {
    // порядок — слова человека о той же работе; у навыков самого агента тело слишком общее
    const about = `${skill.name} ${skill.description}\n${skill.text.match(/^> .*$/gm)?.join("\n") ?? ""}`;
    const score = sameWork(message, about, skill.text);
    if (score > (best?.score ?? 0)) best = { skill, score };
  }
  return best?.skill;
}

/**
 * Записка со своим навыком для такой же работы (P6-05): по строке в общем списке Qwen4 открывал его через
 * раз и подбирал всё заново. Уже открыт или подсказан в этом чате — null.
 */
export function skillHint(message: string, skills: SkillStore, entries: HistoryEntry[]): string | null {
  const live = nearest(
    message,
    skills
      .list(skills.dir)
      .flatMap((s) => (s.source === "user" ? [{ ...s, text: skills.text(s.name) }] : [])),
  );
  // раз в месяц закрывают и месяц: навык к этому времени уже в архиве, но работа всё та же
  const archived = live ? undefined : nearest(message, skills.archived());
  const best = live ?? archived;
  if (!best) return null;
  const { name } = best;
  const known = ({ item }: HistoryEntry) =>
    (item.type === "nudge" && item.kind === "skillHint" && item.text.includes(` ${name}.`)) ||
    (item.type === "toolCall" && item.tool === SKILL_VIEW && item.arguments.includes(`"${name}"`));
  if (entries.some(known)) return null;
  if (archived && !skills.restore(name, "снова понадобился")) return null;
  const body = skills.view({ name }, skills.dir).content;
  const shown = body.length > MAX_HINT ? `Он длинный: открой его через skill_view, name: ${name}.` : body;
  return NUDGE_TEXT.skillHint
    .replace("{name}", name)
    .replace("{body}", () => shown)
    .replace("{task}", () => message.slice(0, 600));
}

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
