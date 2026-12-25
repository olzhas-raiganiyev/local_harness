import type { ChatMessage, ContentPart, ToolCall } from "@harness/model";
import type { Item } from "@harness/protocol";
import { isStoredAttachment } from "./attachments.js";
import type { HistoryEntry } from "./store/store.js";

export const COMPACTION_PREFIX = "[Резюме предыдущей части разговора]";
const NO_RESULT = "(нет результата)";
/** Фаза 1 компакции: результаты длиннее этого (символов) до границы хвоста заменяются заглушкой. */
export const PRUNE_MIN_CHARS = 200;
export const prunedNote = (n: number) =>
  `[сжато: результат ${n} символов убран из контекста; если он снова нужен — повтори вызов]`;
/** Сколько символов длинного аргумента остаётся при сокращении (BUG-017). */
export const ARG_HEAD_CHARS = 120;
export const shortenedNote = (n: number) => `… [сокращено из ${n} симв.]`;
/**
 * Заглушки фазы 1 в аргументах вызова. Модель иногда копирует их из истории в новые вызовы
 * (BUG-017): такой вызов не исполняется.
 */
export const PLACEHOLDER_IN_ARGS = /\[сокращено из \d+ симв\.\]|\[сжато: \d+ символ/;

export const IMAGE_PRUNED_NOTE =
  "[сжато: картинка убрана из контекста; если она снова нужна — повтори вызов]";

/** Копию вложения агент менять не может: без подсказки малая модель тратит шаги на отказы. */
export const ATTACHMENT_NOTE =
  "[Файлы из attachments — только для чтения. Открой их через read_file; чтобы изменить — сначала скопируй в рабочую папку: cp в bash]";

type CompactionEntry = Extract<Item, { type: "compaction" }>;

/**
 * Пересборка промпта из сохранённой истории перед каждым шагом (durable runner).
 * Шаг модели = ответ ассистента + его вызовы инструментов → assistant{toolCalls} + tool-сообщения.
 * Рассуждения назад не отправляются. Всё до последней компакции заменяется её резюме.
 *
 * Порядок префикса (D-044): системный промпт (шаблон Qwen дописывает в него инструменты) →
 * снимок инструкций и окружения отдельным user-сообщением (первый `instructions`/snapshot,
 * не меняется всю сессию) → история. Системное сообщение остаётся неизменным и единственным:
 * шаблоны Qwen не принимают system не на первом месте.
 * Изменения инструкций (`instructions`/update) — user-сообщения на своём месте в истории;
 * те, что оказались до компакции, идут сразу после её резюме.
 *
 * Компакция (P2-03, D-046): журнал не меняется, элементы `compaction` задают сборку.
 * prune — результаты инструментов и длинные строковые аргументы вызовов из `pruned`
 * (старый формат — до `keepFrom`) → заглушки;
 * summary — всё до `keepFrom` → резюме; сообщения пользователя того же хода сохраняются
 * дословно (голова: постановка задачи), хвост от `keepFrom` — дословно, пары вызов–результат
 * не разрываются (граница всегда на начале шага).
 */
export function buildMessages(system: string, entries: HistoryEntry[]): ChatMessage[] {
  const snapshot = entries.find((e) => e.item.type === "instructions" && e.item.kind === "snapshot")?.item as
    | Extract<Item, { type: "instructions" }>
    | undefined;
  const messages: ChatMessage[] = [{ role: "system", content: system }];
  if (snapshot) messages.push({ role: "user", content: snapshot.text });

  const { start, summary, isPruned, isArgsPruned } = compactionView(entries);
  const index = new Map(entries.map((e, i) => [e.item.id, i]));
  if (summary) messages.push({ role: "user", content: `${COMPACTION_PREFIX}\n${summary.summary}` });
  // последняя смена режима, ушедшая в резюме, повторяется после него: режим действует до сих пор
  let modeBefore: Extract<Item, { type: "modeSwitch" }> | undefined;
  for (const { item } of entries.slice(0, start)) {
    if (item.type === "modeSwitch") modeBefore = item;
    if (item.type === "instructions" && item.kind === "update") {
      messages.push({ role: "user", content: item.text });
    }
    // голова: постановка задачи текущего хода не уходит в резюме
    if (summary?.keepFrom !== undefined && item.type === "userMessage" && item.turnId === summary.turnId) {
      messages.push({ role: "user", content: userText(item) });
    }
  }
  if (modeBefore) messages.push({ role: "user", content: modeBefore.text });

  type Group = { key: string; text: string; calls: Extract<Item, { type: "toolCall" }>[] };
  let group = null as Group | null;
  const flush = () => {
    if (!group) return;
    const { text, calls } = group;
    group = null;
    if (calls.length === 0) {
      if (text) messages.push({ role: "assistant", content: text });
      return;
    }
    const repaired = calls.some((c) => c.repaired);
    const toolCalls: ToolCall[] = calls.map((c) => ({
      id: c.callId,
      name: c.tool,
      arguments: isArgsPruned(c.id, index.get(c.id) ?? -1)
        ? pruneArguments(replayArguments(c.arguments))
        : replayArguments(c.arguments),
    }));
    // Текст с разметкой «вызова текстом» модели не возвращаем: она увидит уже настоящий вызов.
    messages.push({ role: "assistant", content: repaired || !text ? null : text, toolCalls });
    for (const c of calls) {
      messages.push({ role: "tool", toolCallId: c.callId, content: resultContent(c, pruned.has(c)) });
    }
  };

  const pruned = new Set<Extract<Item, { type: "toolCall" }>>();
  for (let i = start; i < entries.length; i++) {
    const { item, step } = entries[i] as HistoryEntry;
    if (item.type === "toolCall" && isPruned(item.id, i)) pruned.add(item);
    switch (item.type) {
      case "userMessage": {
        flush();
        messages.push({ role: "user", content: userText(item) });
        break;
      }
      case "instructions": {
        if (item.kind === "update") {
          flush();
          messages.push({ role: "user", content: item.text });
        }
        break;
      }
      case "nudge":
      case "webSwitch":
      case "modeSwitch": {
        flush();
        messages.push({ role: "user", content: item.text });
        break;
      }
      case "revert": {
        flush();
        messages.push({ role: "user", content: revertNote(item) });
        break;
      }
      case "agentMessage":
      case "toolCall": {
        const key = `${item.turnId}:${step}`;
        if (group?.key !== key) {
          flush();
          group = { key, text: "", calls: [] };
        }
        if (item.type === "agentMessage") group.text += item.text;
        else group.calls.push(item);
        break;
      }
      case "compaction":
        // вызовы шага «сохрани важное» и обычного шага с тем же номером — разные сообщения
        flush();
        break;
      default:
        // reasoning, fileChange, approvalRequest: в промпт не идут
        break;
    }
  }
  flush();
  return messages;
}

/** Результат вызова для модели; свёрнутый — без картинок и длинного текста. */
function resultContent(c: Extract<Item, { type: "toolCall" }>, isPruned: boolean): string | ContentPart[] {
  const content = c.content ?? NO_RESULT;
  if (isPruned) {
    const text = content.length > PRUNE_MIN_CHARS ? prunedNote(content.length) : content;
    return c.images?.length ? `${text}\n${IMAGE_PRUNED_NOTE}` : text;
  }
  if (!c.images?.length) return content;
  return [
    { type: "text", text: content },
    ...c.images.map((im) => ({ type: "image_file" as const, file: im.file, tokens: im.tokens })),
  ];
}

export interface CompactionView {
  /** Индекс первого элемента после последнего резюме (до него — только резюме и голова). */
  start: number;
  summary: CompactionEntry | undefined;
  /** Свёрнут ли результат вызова фазой 1. */
  isPruned: (id: string, index: number) => boolean;
  /** Сокращены ли длинные аргументы вызова. */
  isArgsPruned: (id: string, index: number) => boolean;
}

/**
 * Что уже сжато. Резюме — последнее `compaction` kind summary (или без kind): всё до его keepFrom
 * (старый формат — до самого элемента). Фаза 1 — объединение списков `pruned` (D-047);
 * элемент без `pruned` (старый формат) сворачивает всё до своей keepFrom.
 */
export function compactionView(entries: HistoryEntry[]): CompactionView {
  const index = new Map(entries.map((e, i) => [e.item.id, i]));
  const at = (c: CompactionEntry, fallback: number) =>
    c.keepFrom !== undefined ? (index.get(c.keepFrom) ?? fallback) : fallback;
  let start = 0;
  let summary: CompactionEntry | undefined;
  let pruneBefore = -1;
  const ids = new Set<string>();
  const argIds = new Set<string>();
  for (const [i, { item }] of entries.entries()) {
    if (item.type !== "compaction") continue;
    if ((item.kind ?? "summary") === "summary") {
      summary = item;
      start = at(item, i + 1);
    }
    if (item.pruned) {
      for (const id of item.pruned) ids.add(id);
      for (const id of item.prunedArgs ?? []) argIds.add(id);
    } else if (item.keepFrom !== undefined) pruneBefore = Math.max(pruneBefore, at(item, i));
  }
  return {
    start,
    summary,
    isPruned: (id, i) => i < pruneBefore || ids.has(id),
    isArgsPruned: (id, i) => i < pruneBefore || argIds.has(id),
  };
}

/**
 * Аргументы вызова для повторной отправки модели. Битый JSON (пустая строка, обрыв по
 * max_tokens) шаблон чата на сервере не разбирает — LM Studio отвечает HTTP 500 (BUG-015).
 * Модель уже получила ошибку в результате инструмента, поэтому отправляем `{}`.
 * В журнале остаются сырые аргументы.
 */
export function replayArguments(raw: string): string {
  try {
    const v: unknown = JSON.parse(raw);
    if (v !== null && typeof v === "object" && !Array.isArray(v)) return raw;
  } catch {
    // битый JSON
  }
  return "{}";
}

/** Что модель видит об откате в review (P2-06): иначе она считает свои правки на месте. */
export function revertNote(item: Extract<Item, { type: "revert" }>): string {
  const what = item.scope === "turn" ? "все изменения одного из прошлых ходов" : "изменения в файлах";
  return `[Служебно: пользователь откатил ${what}: ${item.paths.join(", ")}. Эти файлы теперь в состоянии до того хода — перечитай их, прежде чем менять.]`;
}

function userText(item: Extract<Item, { type: "userMessage" }>): string {
  if (!item.attachments?.length) return item.text;
  const copies = item.attachments.some(isStoredAttachment) ? `\n${ATTACHMENT_NOTE}` : "";
  return `${item.text}\n\nВложения:\n${item.attachments.join("\n")}${copies}`;
}

/**
 * Фаза 1 для аргументов: длинные строки (содержимое write_file, скрипты bash) → начало строки
 * и пометка. Не голая заглушка: модель видит, что делала, и не берёт заглушку за образец (BUG-017).
 */
export function pruneArguments(json: string): string {
  if (json.length <= PRUNE_MIN_CHARS) return json;
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] =
        typeof val === "string" && val.length > PRUNE_MIN_CHARS
          ? `${val.slice(0, ARG_HEAD_CHARS)}${shortenedNote(val.length)}`
          : val;
    }
    return JSON.stringify(out);
  } catch {
    return json;
  }
}
