import { describe, expect, it } from "vitest";
import { envSecrets, MASK, Redactor } from "./redact.js";

const r = new Redactor(["lm-studio-token-1"]);

// выдуманные образцы собраны из частей: целиком их не пропустит защита репозитория (.githooks/pre-commit)
const SK = ["sk", "proj", "abcdefghijklmnop1234"].join("-");
const GH = ["ghp", "abcdefghijklmnopqrstuvwxyz0123"].join("_");
const AWS = `AKIA${"ABCDEFGHIJKLMNOP"}`;
const pem = (edge: string) => `-----${edge} PRIVATE KEY-----`;

describe("секреты в журнале (U-06)", () => {
  // значение, которого в журнале быть не должно, и текст вокруг него
  const cases: [string, string][] = [
    [SK, `вот ключ ${SK}, используй его`],
    [GH, `git clone https://${GH}@github.com/a/b`],
    [AWS, `aws: ${AWS}`],
    ["hunter2", "postgres://admin:hunter2@db.local:5432/shop"],
    ["qwerty", "мой пароль: qwerty"],
    ["qwerty", "пароль от стенда — qwerty"],
    ["Zima2026", "пароль Zima2026 от почты"],
    ["correcthorse", "password=correcthorse"],
    ["ab12cd34ef", "токен: ab12cd34ef"],
    ["s3cr3t-value", '{"password":"s3cr3t-value","user":"ann"}'],
    ["два слова", '{"password": "два слова"}'],
    ["s3cr3t", String.raw`{"command":"curl -d '{\"token\":\"s3cr3t\",\"id\":1}'"}`],
    ["abcdef", 'const apiKey = "abcdef";'],
    ["xyz-long-value", "export STRIPE_SECRET_KEY=xyz-long-value"],
    ["abc123def456", "curl -H 'Authorization: Bearer abc123def456' https://api.test"],
    ["abc123def456", "Authorization: abc123def456"],
    ["zzz999", "https://site.test/cb?code=zzz999&state=1"],
    ["sid=42; theme=dark", "Cookie: sid=42; theme=dark"],
    ["pa55word", "mysql --password=pa55word -u root"],
    ["qweasd", "curl -s -u admin:qweasd https://x.test"],
    ["MIIEvQIBADANBg", `${pem("BEGIN")}\nMIIEvQIBADANBg\n${pem("END")}\nдальше`],
    ["lm-studio-token-1", "заголовок lm-studio-token-1 ушёл"],
  ];
  it.each(cases)("прячет %s", (secret, text) => {
    const out = r.text(text);
    expect(out).not.toContain(secret);
    expect(out).toContain(MASK);
  });

  it("текст вокруг секрета остаётся", () => {
    expect(r.text(`вот ключ ${SK}, используй его`)).toBe(`вот ключ ${MASK}, используй его`);
    expect(r.text('{"password":"s3cr3t-value","user":"ann"}')).toBe(`{"password":"${MASK}","user":"ann"}`);
    expect(r.text(String.raw`{\"token\":\"s3cr3t\",\"id\":1}`)).toBe(
      String.raw`{\"token\":\"${MASK}\",\"id\":1}`,
    );
    expect(r.text(cases.at(-2)?.[1] ?? "")).toBe(`${MASK}\nдальше`);
  });

  it("обычный текст не трогает", () => {
    for (const s of [
      "Прочитай отчёт за 2026 год и посчитай итог",
      "max_tokens: 8192, токенов: 14200, tokens = 512000",
      "ключевые слова: парфюм, цена",
      "function token(value) { return value.length }",
      "https://example.com/catalog?page=2&sort=price",
      "bash: ls -la /Users/me/Projects",
    ])
      expect(r.text(s)).toBe(s);
  });

  it("поля с именем секрета прячет целиком, остальное обходит вглубь", () => {
    expect(r.deep({ apiKey: "x", list: [{ note: "пароль: qwerty", n: 5 }], ok: true })).toEqual({
      apiKey: MASK,
      list: [{ note: `пароль: ${MASK}`, n: 5 }],
      ok: true,
    });
  });

  it("длинный текст без секретов обрабатывает быстро", () => {
    const text = `${"abcdefghij_KEY ".repeat(20_000)}${"А".repeat(100_000)}${"X".repeat(100_000)}`;
    const from = performance.now();
    r.text(text);
    expect(performance.now() - from).toBeLessThan(1000);
  });

  it("из окружения берёт значения переменных с говорящими именами", () => {
    expect(
      envSecrets({
        OPENAI_API_KEY: "abcdefghijklmnop",
        PATH: "/usr/bin:/bin",
        SHORT_KEY: "1",
        SSH_KEY: "/Users/me/k",
      }),
    ).toEqual(["abcdefghijklmnop"]);
  });
});
