import type { Item, MemoryLogEntry } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { fill, isNew, learnLine, logRow, memoryCard, tidyLine, usedChars } from "./memory.js";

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

  it("запись из разбора чата: слова человека одной строкой, длинные — обрезаны по слову", () => {
    expect(logRow(entry({ after: "Чай", quote: "Пью\n  только чай" })).quote).toBe("Пью только чай");
    const long = logRow(entry({ quote: "слово ".repeat(100) })).quote ?? "";
    expect(long).toMatch(/слово…$/);
    expect(long.length).toBeLessThan(225);
    expect(logRow(entry({})).quote).toBeUndefined();
  });

  it("«новое» — то, что агент записал после прошлого захода", () => {
    expect(isNew(entry({ id: 5 }), 4)).toBe(true);
    expect(isNew(entry({ id: 4 }), 4)).toBe(false);
    expect(isNew(entry({ id: 5, source: "user" }), 4)).toBe(false);
    expect(isNew(entry({ id: 5, undone: true }), 4)).toBe(false);
    // страницу открыли впервые: старый журнал новым не считаем
    expect(isNew(entry({ id: 5 }), null)).toBe(false);
    expect(isNew(entry({ id: 5, quote: "Пью чай" }), null)).toBe(true);
  });

  it("строка о разборе чатов", () => {
    expect(learnLine({ waiting: 0 })).toBe("Все чаты разобраны.");
    expect(learnLine({ waiting: 2 })).toContain("Ждут разбора: 2 чата.");
    const now = { threadId: "t", title: "Отчёт" };
    expect(learnLine({ now, waiting: 0 })).toBe("Сейчас разбирает чат «Отчёт».");
    expect(learnLine({ now, waiting: 1 })).toBe("Сейчас разбирает чат «Отчёт», потом ещё 1 чат.");
  });

  it("уборка: причина в журнале, архив можно вернуть, правки уборки — новые", () => {
    const e = entry({ action: "remove", before: "Сборка падает", why: "касалось только одной задачи" });
    expect(logRow(e)).toMatchObject({ what: "удалено", why: "касалось только одной задачи", canUndo: true });
    expect(isNew(e, null)).toBe(true);
    expect(isNew(entry({ action: "remove" }), null)).toBe(false);
    // одни и те же слова человека дважды не показываем
    const quote = "Мы переехали на Гоголя 5. Напиши объявление.";
    expect(logRow(entry({ quote, why: "изменилось: «Мы переехали на Гоголя 5.»" })).quote).toBeUndefined();
    expect(logRow(entry({ quote, why: "изменилось: «Офис на Гоголя 5»" })).quote).toBe(quote);
    expect(logRow(entry({ kind: "skill", name: "rel", action: "archive" }))).toMatchObject({
      what: "в архив",
      canUndo: true,
    });
  });

  it("строка об уборке: до первой её нет, потом — чем кончилась и когда следующая", () => {
    const tidied = {
      at: "2026-12-26T12:00:00.000Z",
      removed: 0,
      changed: 0,
      archived: 0,
      files: 0,
      bytes: 0,
    };
    expect(tidyLine({ waiting: 0 })).toBeNull();
    expect(tidyLine({ waiting: 0, tidied, tidying: true })).toBe("Сейчас прибирает память.");
    expect(tidyLine({ waiting: 0, tidied })).toBe("Уборка 26 декабря: всё на месте. Следующая — 2 января.");
    const much = { ...tidied, removed: 3, changed: 1, archived: 2, files: 12, bytes: 3_440_000 };
    expect(tidyLine({ waiting: 0, tidied: much })).toBe(
      "Уборка 26 декабря: убрано записей — 3, исправлено записей — 1, навыков в архив — 2, старых файлов удалено — 12 (3,4 МБ). Следующая — 2 января.",
    );
  });

  it("счётчик символов как в ядре: без заголовков, пустых строк и маркеров", () => {
    expect(usedChars("# Мои\n\n- абв\n* г\n")).toBe("абв\nг".length);
    expect(fill(50, 200)).toBe(25);
    expect(fill(500, 200)).toBe(100);
  });
});
