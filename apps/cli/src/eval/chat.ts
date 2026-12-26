import { type MemoryStore, newId, type SessionStore } from "@harness/core";

/**
 * Готовый чат для набора learn (P6-04): записан заранее, поэтому правда о нём известна точно, а разбор
 * чатов каждый раз получает одно и то же. В базу он ложится тем же путём, что и настоящий.
 */
export interface ChatTurn {
  user: string;
  calls?: { tool: string; args: Record<string, unknown>; result: string }[];
  agent: string;
}

/** Запись, которую агент будто бы сделал сам по сообщению `turn` этого чата (набор tidy, P6-06). */
export interface OldRecord {
  turn: number;
  target: "user" | "memory";
  text: string;
}

/** Положить записи в память так же, как это делает разбор: со словами человека и чатом в журнале. */
export function seedRecords(
  store: SessionStore,
  memory: MemoryStore,
  threadId: string,
  records: OldRecord[],
): void {
  const said = store.history(threadId).flatMap(({ item }) => (item.type === "userMessage" ? [item] : []));
  for (const r of records) {
    const from = said[r.turn - 1];
    if (!from) throw new Error(`Запись «${r.text}»: в чате нет сообщения ${r.turn}`);
    const done = memory.apply(
      { action: "add", target: r.target, text: r.text },
      { threadId, turnId: from.turnId, itemId: from.id, quote: from.text },
    );
    if (done.isError) throw new Error(`Запись «${r.text}»: ${done.content}`);
  }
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
