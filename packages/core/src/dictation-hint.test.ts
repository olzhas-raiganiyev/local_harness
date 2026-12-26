import { expect, it } from "vitest";
import { dictationHint } from "./dictation-hint.js";

const hint = (...texts: string[]) => dictationHint(texts).slice(0, -1).split(", ");

it("латиница в русском тексте и имена не в начале предложения; новое сообщение первым", () => {
  expect(
    hint("Обнови README.md и запусти `pnpm check`", "Сравни Creed Aventus в Астане. Потом напиши Анне Ким."),
  ).toEqual(["README", "pnpm check", "Creed Aventus", "Астане", "Анне Ким", "Tulpar AI"]);
});

it("обычные слова не попадают: начало предложения, английский текст, код, ссылки, пути", () => {
  expect(
    hint(
      "Сделай таблицу.\nПотом проверь.\n- Готово\n| Цена | Итог |",
      "Please open the settings page and ask Maria about it",
      "```ts\nconst Secret = Foo;\n```\nСмотри https://example.com/Some/Page и /Users/me/Private/file_One.txt",
    ),
  ).toEqual(["Maria", "Tulpar AI"]);
});

it("без повторов и не длиннее предела, пустой чат — только имя приложения", () => {
  expect(dictationHint([])).toBe("Tulpar AI.");
  expect(hint("Открой Qwen", "Снова qwen и tulpar ai")).toEqual(["Qwen", "tulpar ai"]);
  const many = Array.from({ length: 200 }, (_, i) => `модель Name${i}x`).join(" ");
  const got = dictationHint([many]);
  expect(got.length).toBeLessThanOrEqual(300);
  expect(got).toMatch(/^Name0x, Name1x, /);
});
