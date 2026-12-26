import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { canOpenOutside, isTextTable, officeKind, readText, TABLE_LIMIT, TEXT_LIMIT } from "./doc-files.js";

const dir = mkdtempSync(join(tmpdir(), "harness-office-files-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("что переводим через LibreOffice, что показываем таблицей; Pages и Numbers — нет", () => {
  expect(["a.DOCX", "b.rtf", "c.pptx", "d.odp"].map(officeKind)).toEqual(Array(4).fill("office"));
  expect(["a.xlsx", "b.xls", "c.ods", "d.csv", "e.TSV"].map(officeKind)).toEqual(Array(5).fill("table"));
  expect(["a.pages", "b.numbers", "c.key", "d.pdf", "docx"].map(officeKind)).toEqual(
    Array(5).fill(undefined),
  );
  expect(["a.csv", "b.tsv", "c.xlsx"].map(isTextTable)).toEqual([true, true, false]);
  expect(["a.docx", "b.xlsx", "c.csv"].map(canOpenOutside)).toEqual([true, true, true]);
});

it("CSV: «Текст Юникод» из Excel читается, большой файл — целиком, двоичный — нет", async () => {
  const put = (name: string, body: string | Buffer) => {
    writeFileSync(join(dir, name), body);
    return join(dir, name);
  };
  const unicode = Buffer.from("\ufeffИмя\tЦена\r\nМёд\t5", "utf16le");
  expect((await readText(put("a.csv", unicode), TABLE_LIMIT))?.text.replace(/^\ufeff/, "")).toBe(
    "Имя\tЦена\r\nМёд\t5",
  );
  const big = put("b.csv", "1,2,3\n".repeat(TEXT_LIMIT / 4));
  expect((await readText(big, TABLE_LIMIT))?.cut).toBe(false);
  expect((await readText(big))?.cut).toBe(true);
  expect(await readText(put("c.csv", Buffer.from([80, 75, 3, 4, 0, 0])), TABLE_LIMIT)).toBeNull();
});
