import type { Item } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { buildMessages, COMPACTION_PREFIX } from "./history.js";
import type { HistoryEntry } from "./store/store.js";

let n = 0;
const base = (turnId = "t1") => ({
  id: `i${n++}`,
  threadId: "th",
  turnId,
  createdAt: "2026-12-20T00:00:00.000Z",
});
const e = (item: Item, step = 1): HistoryEntry => ({ item, step, done: true });
const user = (text: string, turnId?: string): Item => ({ ...base(turnId), type: "userMessage", text });
const agent = (text: string, turnId?: string): Item => ({ ...base(turnId), type: "agentMessage", text });
const tool = (
  callId: string,
  content: string,
  extra: Partial<Extract<Item, { type: "toolCall" }>> = {},
): Item => ({
  ...base(),
  type: "toolCall",
  callId,
  tool: "read_file",
  arguments: '{"path":"/a"}',
  status: "completed",
  content,
  ...extra,
});

describe("buildMessages", () => {
  it("шаг = assistant с toolCalls + tool-сообщения; рассуждения не отправляются", () => {
    const msgs = buildMessages("SYS", [
      e(user("прочитай")),
      e({ ...base(), type: "reasoning", text: "думаю" }),
      e(agent("Сейчас прочитаю")),
      e(tool("c1", "содержимое")),
      e(tool("c2", "ещё")),
      e(agent("Готово"), 2),
    ]);
    expect(msgs).toEqual([
      { role: "system", content: "SYS" },
      { role: "user", content: "прочитай" },
      {
        role: "assistant",
        content: "Сейчас прочитаю",
        toolCalls: [
          { id: "c1", name: "read_file", arguments: '{"path":"/a"}' },
          { id: "c2", name: "read_file", arguments: '{"path":"/a"}' },
        ],
      },
      { role: "tool", toolCallId: "c1", content: "содержимое" },
      { role: "tool", toolCallId: "c2", content: "ещё" },
      { role: "assistant", content: "Готово" },
    ]);
  });

  it("восстановленный вызов: текст с разметкой модели не возвращается", () => {
    const msgs = buildMessages("S", [
      e(agent("<tool_call>…</tool_call>")),
      e(tool("c1", "ok", { repaired: true })),
    ]);
    expect(msgs[1]).toMatchObject({ role: "assistant", content: null });
  });

  it("всё до последней компакции заменяется резюме; вложения перечисляются", () => {
    const msgs = buildMessages("S", [
      e(user("старое")),
      e({ ...base(), type: "compaction", summary: "Цель: X", tokensBefore: 100, tokensAfter: 10 }),
      e({ ...base("t2"), type: "userMessage", text: "новое", attachments: ["/w/a.png"] }),
    ]);
    expect(msgs).toEqual([
      { role: "system", content: "S" },
      { role: "user", content: `${COMPACTION_PREFIX}\nЦель: X` },
      { role: "user", content: "новое\n\nВложения:\n/w/a.png" },
    ]);
  });

  it("пустой ответ без вызовов пропускается; вызов без результата получает заглушку", () => {
    const msgs = buildMessages("S", [
      e(agent("")),
      e(user("ещё")),
      e(tool("c9", "", { status: "failed", content: undefined } as never), 3),
    ]);
    expect(msgs.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(msgs[3]).toMatchObject({ content: "(нет результата)" });
  });
});

describe("BUG-015: битые аргументы при повторной отправке", () => {
  it("пустые и оборванные аргументы → {}, валидные — как есть", () => {
    const msgs = buildMessages("SYS", [
      e(user("пиши")),
      e(tool("c1", "Не хватает аргументов", { tool: "write_file", arguments: "", status: "failed" })),
      e(tool("c2", "ок", { arguments: '{"path":"/a","content":"об' })),
      e(tool("c3", "ок", { arguments: '{"path":"/b"}' })),
    ]);
    const assistant = msgs.find((m) => m.role === "assistant");
    expect(assistant?.toolCalls?.map((c) => c.arguments)).toEqual(["{}", "{}", '{"path":"/b"}']);
  });
});
