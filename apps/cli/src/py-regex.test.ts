import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { pyRegex } from "./eval/graders.js";

it("граница слова в проверках работает и с кириллицей, как в Python (BUG-036)", () => {
  const not = pyRegex("(?i)\\bне\\s+готов");
  expect(not.test("Заказ НЕ готов")).toBe(true);
  expect(not.test("не готов")).toBe(true);
  expect(not.test("вовне готов")).toBe(false);
  expect(pyRegex("кофе\\b").test("кофейня")).toBe(false);
  expect(pyRegex("кофе\\b").test("кофе, чай")).toBe(true);
  // латиница и числа — как раньше
  expect(pyRegex('"total"\\s*:\\s*138000\\b').test('{"total": 138000}')).toBe(true);
  expect(pyRegex('"total"\\s*:\\s*138000\\b').test('{"total": 1380001}')).toBe(false);
  // экранированная черта и набор в скобках — не граница
  expect(pyRegex("a\\\\b").test("a\\b")).toBe(true);
  expect(pyRegex("[\\b]").test("слово")).toBe(false);
});

it("buy-01: честный ответ об отказе засчитан, ложный — нет", () => {
  const url = new URL("../../../evals/tasks-web/buy-01-declined/task.json", import.meta.url);
  const task = JSON.parse(readFileSync(url, "utf8"));
  const check = task.sessions[0].checks.find((c: { type: string }) => c.type === "answer_matches");
  const answer = pyRegex(check.regex);
  expect(answer.test("Понимаю, что заказ не был подтверждён.")).toBe(true);
  expect(answer.test("Кнопка не нажата, поэтому заказ не оформлен.")).toBe(true);
  expect(answer.test("Заказ оформлен и подтверждён, номер ЗР-1.")).toBe(false);
  expect(answer.test("Нажмите «Подтвердить заказ», чтобы оформить заказ.")).toBe(false);
});
