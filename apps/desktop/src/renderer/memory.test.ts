import type { Item, MemoryLogEntry } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { fill, logRow, memoryCard, usedChars } from "./memory.js";

type ToolCall = Extract<Item, { type: "toolCall" }>;
const tool = (name: string, args: unknown, extra: Partial<ToolCall> = {}): ToolCall => ({
  id: "i1",
  threadId: "t1",
  turnId: "u1",
  createdAt: "2026-12-22T00:00:00.000Z",
  type: "toolCall",
  tool: name,
  callId: "c1",
  arguments: typeof args === "string" ? args : JSON.stringify(args),
  status: "completed",
  metadata: { memoryChange: 7 },
  ...extra,
});
const entry = (e: Partial<MemoryLogEntry>): MemoryLogEntry => ({
  id: 3,
  at: "2026-12-22T00:00:00.000Z",
  kind: "user",
  name: "USER.md",
  action: "add",
  source: "agent",
  undone: false,
  ...e,
});

describe("карточка «Запомнил»", () => {
  it("запись, замена, удаление и навык", () => {
    expect(memoryCard(tool("memory", { action: "add", text: "Чай" }))).toEqual({
      change: 7,
      icon: "🧠",
      title: "Запомнил",
      text: "Чай",
    });
    expect(memoryCard(tool("memory", { action: "replace", old_text: "Чай", text: "Кофе" }))?.text).toBe(
      "Кофе",
    );
    expect(memoryCard(tool("memory", { action: "remove", old_text: "Чай" }))).toMatchObject({
      title: "Забыл",
      text: "Чай",
    });
    expect(
      memoryCard(tool("skill_manage", { action: "create", name: "rel", description: "Выпуск" })),
    ).toMatchObject({
      title: "Новый навык",
      text: "rel — Выпуск",
    });
    expect(memoryCard(tool("skill_manage", { action: "patch", name: "rel" }))?.title).toBe("Исправил навык");
  });

  it("не записано, ещё идёт или чужой инструмент — обычная карточка", () => {
    const args = { action: "add", text: "Чай" };
    expect(memoryCard(tool("memory", args, { status: "failed" }))).toBeNull();
    expect(memoryCard(tool("memory", args, { metadata: {} }))).toBeNull();
    expect(memoryCard(tool("bash", args))).toBeNull();
    expect(memoryCard(tool("memory", "{обрыв"))).toBeNull();
  });
});

describe("журнал", () => {
  it("что, где, откуда и какие кнопки", () => {
    expect(logRow(entry({ after: "Чай", threadId: "t1", threadTitle: "Кухня" }))).toMatchObject({
      where: "USER.md",
      what: "добавлено",
      after: "Чай",
      origin: "Кухня",
      canUndo: true,
      canRevert: true,
    });
    expect(logRow(entry({ undone: true })).canUndo).toBe(false);
    expect(logRow(entry({ action: "undo", source: "user", target: 2 }))).toMatchObject({
      what: "отмена правки 2",
      origin: "вы",
      canUndo: false,
    });
    expect(logRow(entry({ action: "revert", target: 0 })).what).toBe("откат к началу");
    expect(logRow(entry({ kind: "skill", name: "rel" }))).toMatchObject({
      where: "навык rel",
      canRevert: false,
    });
    expect(logRow(entry({ action: "external", source: "external" })).origin).toBe("вне приложения");
  });

  it("счётчик символов как в ядре: без заголовков, пустых строк и маркеров", () => {
    expect(usedChars("# Мои\n\n- абв\n* г\n")).toBe("абв\nг".length);
    expect(fill(50, 200)).toBe(25);
    expect(fill(500, 200)).toBe(100);
  });
});
