import { z } from "zod";
import { ReasoningEffort, ThreadId, Timestamp, TurnId } from "./items.js";

/**
 * Журнал (0.22.0, U-06): что ушло модели, что она ответила, что сделали человек и инструменты, что
 * сломалось. Хранится только на этом Mac; ключи и пароли до записи заменены на «•••».
 */

/** День и место записи в его файле: `2026-12-26:10482`. */
export const LogId = z.string().regex(/^\d{4}-\d{2}-\d{2}:\d+$/);
export type LogId = z.infer<typeof LogId>;

const base = {
  id: LogId,
  at: Timestamp,
  /** Чат. У помощника explore — чат, который его позвал. */
  threadId: ThreadId.optional(),
  threadTitle: z.string().optional(),
  /** Это помощник explore, а не сам агент. */
  helper: z.boolean().optional(),
  turnId: TurnId.optional(),
  step: z.number().int().optional(),
  /** Начало текста записи: целиком он в `LogBody`. */
  text: z.string().optional(),
};

/** Что сделал человек. */
export const LogActionName = z.enum([
  "start",
  "send",
  "edit",
  "stop",
  "rewind",
  "fork",
  "archive",
  "approval",
  "answer",
  "model",
  "mode",
  "web",
  "effort",
  "memory",
  "memoryUndo",
  "memoryRevert",
  "revertFiles",
  "worktree",
  "schedule",
  "scheduleRun",
]);
export type LogActionName = z.infer<typeof LogActionName>;

export const LogEntry = z.discriminatedUnion("kind", [
  /** Агент запустился. `recovered` — сколько ходов оборвалось вместе с прежним процессом. */
  z.object({
    ...base,
    kind: z.literal("start"),
    model: z.string().optional(),
    server: z.string(),
    protocol: z.string(),
    recovered: z.number().int(),
  }),
  z.object({
    ...base,
    kind: z.literal("request"),
    model: z.string(),
    /** Адрес, по которому ушёл запрос. */
    server: z.string(),
    /** Шаг хода, резюме длинной переписки, вопрос «что сохранить в память» разбор законченного чата или уборка памяти. */
    purpose: z.enum(["step", "summary", "memory", "learn", "tidy"]),
    effort: ReasoningEffort.optional(),
    maxTokens: z.number().optional(),
    /** Сколько сообщений в запросе и сколько из них не было в предыдущем. */
    messages: z.number().int(),
    fresh: z.number().int(),
    tools: z.number().int(),
    chars: z.number().int(),
  }),
  z.object({
    ...base,
    kind: z.literal("answer"),
    model: z.string(),
    request: LogId.optional(),
    /** Почему модель остановилась: `stop`, `tool_calls`, `length`; `stopped` — остановил человек. */
    finish: z.string().optional(),
    read: z.number().optional(),
    written: z.number().optional(),
    thought: z.number().optional(),
    cached: z.number().optional(),
    /** До первого слова и весь ответ, мс. */
    firstMs: z.number().optional(),
    totalMs: z.number(),
    /** Какие инструменты модель вызвала. */
    calls: z.array(z.string()),
  }),
  z.object({
    ...base,
    kind: z.literal("problem"),
    model: z.string().optional(),
    server: z.string().optional(),
    request: LogId.optional(),
    /** Вид ошибки: `network`, `http`, `timeout`, `not_loaded`, `other_model`, `context_overflow`… */
    code: z.string(),
    status: z.number().int().optional(),
    /** Номер неудачной попытки, если за ней будет следующая. */
    retry: z.number().int().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal("tool"),
    tool: z.string(),
    ok: z.boolean(),
    /** Сколько шёл, без ожидания ответа человека. */
    ms: z.number(),
  }),
  z.object({
    ...base,
    kind: z.literal("action"),
    action: LogActionName,
    /** Что выбрали: ответ на разрешение, модель, режим, «on» или «off». */
    value: z.string().optional(),
    /** Почему не получилось. */
    refused: z.string().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal("error"),
    where: z.enum(["core", "request", "window", "browser", "app"]),
  }),
  /** Записи пропали: диск полон или файл недоступен. */
  z.object({ ...base, kind: z.literal("gap"), missed: z.number().int() }),
]);
export type LogEntry = z.infer<typeof LogEntry>;
export type LogKind = LogEntry["kind"];

export const LogCall = z.object({ name: z.string(), arguments: z.string() });
export type LogCall = z.infer<typeof LogCall>;

export const LogMessage = z.object({
  role: z.string(),
  text: z.string(),
  calls: z.array(LogCall).optional(),
  /** Картинки запроса — пути к файлам. */
  files: z.array(z.string()).optional(),
});
export type LogMessage = z.infer<typeof LogMessage>;

/** Запись целиком. */
export const LogBody = z.object({
  messages: z.array(LogMessage).optional(),
  tools: z.array(z.object({ name: z.string(), description: z.string(), parameters: z.unknown() })).optional(),
  text: z.string().optional(),
  reasoning: z.string().optional(),
  calls: z.array(LogCall).optional(),
  arguments: z.string().optional(),
  output: z.string().optional(),
  files: z.array(z.string()).optional(),
  stack: z.string().optional(),
});
export type LogBody = z.infer<typeof LogBody>;

export const LogGroup = z.enum(["model", "actions", "errors"]);
export type LogGroup = z.infer<typeof LogGroup>;

export const LogFilter = z.object({
  group: LogGroup.optional(),
  threadId: ThreadId.optional(),
  /** Искать во всём тексте записей, без учёта регистра. */
  query: z.string().max(200).optional(),
});
export type LogFilter = z.infer<typeof LogFilter>;

/** Что-то пошло не так. */
export function isTrouble(e: LogEntry): boolean {
  if (e.kind === "tool") return !e.ok;
  if (e.kind === "action") return e.refused !== undefined;
  return e.kind === "problem" || e.kind === "error" || e.kind === "gap";
}

export function inGroup(e: LogEntry, group: LogGroup | undefined): boolean {
  if (group === "model") return e.kind === "request" || e.kind === "answer" || e.kind === "problem";
  if (group === "actions") return e.kind === "action" || e.kind === "tool";
  return group === undefined || isTrouble(e);
}
