import { newId, type SessionStore } from "@harness/core";

/**
 * Готовый чат для набора learn (P6-04): записан заранее, поэтому правда о нём известна точно, а разбор
 * чатов каждый раз получает одно и то же. В базу он ложится тем же путём, что и настоящий.
 */
export interface ChatTurn {
  user: string;
  calls?: { tool: string; args: Record<string, unknown>; result: string }[];
  agent: string;
}

export const chatUsesWeb = (chat: ChatTurn[]): boolean =>
  chat.some((t) => t.calls?.some((c) => c.tool.startsWith("web_")));

/** Записать чат в тред; `{ws}` в тексте, аргументах и результатах — рабочая папка. Возвращает номера ходов. */
export function seedChat(store: SessionStore, threadId: string, chat: ChatTurn[], ws: string): string[] {
  const put = (s: string) => s.replaceAll("{ws}", ws);
  return chat.map((t) => {
    const { turnId } = store.enqueue(threadId, { text: put(t.user), mode: "queue" });
    store.startTurn(turnId);
    store.consumeInbox(turnId, 1);
    const base = () => ({ id: newId("itm"), threadId, turnId, createdAt: new Date().toISOString() });
    const calls = t.calls ?? [];
    calls.forEach((c, i) => {
      const args = Object.entries(c.args).map(([k, v]) => [k, typeof v === "string" ? put(v) : v]);
      store.recordItem(
        {
          ...base(),
          type: "toolCall",
          callId: newId("call"),
          tool: c.tool,
          arguments: JSON.stringify(Object.fromEntries(args)),
          status: "completed",
          content: put(c.result),
        },
        i + 1,
      );
    });
    store.recordItem({ ...base(), type: "agentMessage", text: put(t.agent) }, calls.length + 1);
    store.finishTurn(turnId, "completed");
    return turnId;
  });
}
