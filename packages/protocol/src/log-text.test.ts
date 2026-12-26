import { describe, expect, it } from "vitest";
import { inGroup, isTrouble, LogEntry } from "./log.js";
import { answerSpeed, logFacts, logNote, logText, logTitle, prettyArguments } from "./log-text.js";

const base = { id: "2026-12-26:0", at: "2026-12-26T10:00:00.000Z" };
/** Как из файла: запись проходит через схему. */
const entry = (e: object) => LogEntry.parse({ ...base, ...e });
const answer = (e: object = {}) =>
  entry({ kind: "answer", model: "qwen/qwen4-35b-a3b", totalMs: 2500, firstMs: 500, calls: [], ...e });
const facts = (e: LogEntry) => Object.fromEntries(logFacts(e));

describe("журнал словами (U-06)", () => {
  it("в запросе сразу видно, к какой модели он ушёл", () => {
    const e = entry({
      kind: "request",
      model: "qwen/qwen4-35b-a3b",
      server: "http://localhost:1235/v1",
      purpose: "step",
      effort: "none",
      messages: 12,
      fresh: 2,
      tools: 14,
      chars: 17396,
      step: 3,
      text: "привет",
    });
    expect(logTitle(e)).toBe("Запрос к Qwen4 35B A3B");
    expect(logNote(e)).toBe("шаг 3 · сообщений 12 · привет");
    expect(facts(e)).toMatchObject({
      Модель: "qwen/qwen4-35b-a3b",
      Адрес: "http://localhost:1235/v1",
      Рассуждения: "выключены",
      Сообщений: "12, новых 2",
    });
    expect(logTitle({ ...e, purpose: "summary" } as LogEntry)).toBe(
      "Запрос к Qwen4 35B A3B: сжать переписку",
    );
  });

  it("ответ: скорость считается без ожидания первого слова, повторы вызовов сложены", () => {
    const e = answer({ written: 400, calls: ["write_file", "bash", "write_file"], finish: "tool_calls" });
    expect(e.kind === "answer" && answerSpeed(e)).toBe(200);
    expect(logTitle(e)).toBe("Ответ: вызов write_file ×2, bash");
    expect(logNote(e)).toBe("токенов 400 · 200 ток/с · 2,5 с");
    expect(facts(e)).toMatchObject({ "Почему закончила": "вызвала инструмент", "До первого слова": "0,5 с" });
    // по трём словам скорость не считаем
    expect(facts(answer({ written: 3 })).Скорость).toBeUndefined();
    expect(logTitle(answer({ finish: "length" }))).toBe("Ответ оборван: упёрся в лимит");
  });

  it("длинный путь в списке показан с конца, обычный текст не тронут", () => {
    const tool = (text: string) =>
      logNote(entry({ kind: "tool", tool: "write_file", ok: true, ms: 4, text }));
    expect(tool("/Users/a/Документы/Отчёты/2026/итоги.md")).toBe("…/2026/итоги.md");
    expect(tool("/tmp/итоги.md")).toBe("/tmp/итоги.md");
    expect(tool("ls /a/b/c/d/e && pwd")).toBe("ls /a/b/c/d/e && pwd");
  });

  it("что считать ошибкой и в какой отбор запись попадает", () => {
    const retry = entry({ kind: "problem", code: "network", retry: 1 });
    const refused = entry({ kind: "action", action: "memory", value: "user", refused: "Память выключена" });
    const other = entry({ kind: "problem", code: "other_model" });
    const failed = entry({ kind: "problem", code: "network" });
    expect(logNote(retry)).toBe("попытка 1, будет ещё одна");
    expect(logTitle(refused)).toBe("Память изменена вручную: о тебе. Не вышло");
    const fine = [answer(), entry({ kind: "action", action: "stop" })];
    expect([retry, refused, other, failed].every(isTrouble)).toBe(true);
    expect(fine.some(isTrouble)).toBe(false);
    expect(inGroup(failed, "model") && inGroup(failed, "errors")).toBe(true);
    expect(inGroup(refused, "model")).toBe(false);
    expect(inGroup(answer(), "actions")).toBe(false);
  });

  it("незнакомая ошибка и неполный JSON не ломают показ", () => {
    expect(logTitle(entry({ kind: "problem", code: "что-то новое" }))).toBe("Ошибка модели");
    expect(prettyArguments('{"path":"a')).toBe('{"path":"a');
    expect(prettyArguments('{"path":"a","limit":5}')).toBe("path: a\nlimit: 5");
  });

  it("запись целиком: чего нет, того и не пишем", () => {
    const text = logText(answer({ threadTitle: "Отчёт" }), { text: "Готово", reasoning: "думаю" });
    expect(text).toContain("Чат: Отчёт\n");
    expect(text).toContain("Рассуждения модели:\nдумаю\nТекст:\nГотово");
    expect(text).not.toMatch(/undefined|Аргументы|Результат/);
  });
});
