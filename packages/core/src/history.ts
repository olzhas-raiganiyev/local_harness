import type { ChatMessage, ToolCall } from "@harness/model";
import type { Item } from "@harness/protocol";
import type { HistoryEntry } from "./store/store.js";

export const COMPACTION_PREFIX = "[Резюме предыдущей части разговора]";
const NO_RESULT = "(нет результата)";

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
 */
export function buildMessages(system: string, entries: HistoryEntry[]): ChatMessage[] {
  const snapshot = entries.find((e) => e.item.type === "instructions" && e.item.kind === "snapshot")?.item as
    | Extract<Item, { type: "instructions" }>
    | undefined;
  const messages: ChatMessage[] = [{ role: "system", content: system }];
  if (snapshot) messages.push({ role: "user", content: snapshot.text });

  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.item.type === "compaction") {
      messages.push({ role: "user", content: `${COMPACTION_PREFIX}\n${e.item.summary}` });
      start = i + 1;
      break;
    }
  }
  for (const { item } of entries.slice(0, start)) {
    if (item.type === "instructions" && item.kind === "update") {
      messages.push({ role: "user", content: item.text });
    }
  }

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
      arguments: replayArguments(c.arguments),
    }));
    // Текст с разметкой «вызова текстом» модели не возвращаем: она увидит уже настоящий вызов.
    messages.push({ role: "assistant", content: repaired || !text ? null : text, toolCalls });
    for (const c of calls) {
      messages.push({ role: "tool", toolCallId: c.callId, content: c.content ?? NO_RESULT });
    }
  };

  for (const { item, step } of entries.slice(start)) {
    switch (item.type) {
      case "userMessage": {
        flush();
        const files = item.attachments?.length ? `\n\nВложения:\n${item.attachments.join("\n")}` : "";
        messages.push({ role: "user", content: item.text + files });
        break;
      }
      case "instructions": {
        if (item.kind === "update") {
          flush();
          messages.push({ role: "user", content: item.text });
        }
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
      default:
        // reasoning, fileChange, approvalRequest, compaction: в промпт не идут
        break;
    }
  }
  flush();
  return messages;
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
