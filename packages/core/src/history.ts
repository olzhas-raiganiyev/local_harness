import type { ChatMessage, ToolCall } from "@harness/model";
import type { Item } from "@harness/protocol";
import type { HistoryEntry } from "./store/store.js";

export const COMPACTION_PREFIX = "[Резюме предыдущей части разговора]";
const NO_RESULT = "(нет результата)";

/**
 * Пересборка промпта из сохранённой истории перед каждым шагом (durable runner).
 * Шаг модели = ответ ассистента + его вызовы инструментов → assistant{toolCalls} + tool-сообщения.
 * Рассуждения назад не отправляются. Всё до последней компакции заменяется её резюме.
 */
export function buildMessages(system: string, entries: HistoryEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: system }];

  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.item.type === "compaction") {
      messages.push({ role: "user", content: `${COMPACTION_PREFIX}\n${e.item.summary}` });
      start = i + 1;
      break;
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
    const toolCalls: ToolCall[] = calls.map((c) => ({ id: c.callId, name: c.tool, arguments: c.arguments }));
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
