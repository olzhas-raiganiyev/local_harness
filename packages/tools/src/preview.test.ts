import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Workbook } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { documentsProject, envPython } from "./documents.js";
import { type Preview, Previews } from "./preview.js";
import { defaultSandbox } from "./sandbox.js";

const env = join(documentsProject(), ".venv");
const ready = existsSync(envPython(env));
const office = ready && existsSync("/Applications/LibreOffice.app");

let dir: string;
let out: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-preview-"));
  out = join(dir, "previews");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const previews = (soffice?: string | null, documentsEnv = env) =>
  new Previews({
    dir: out,
    sandbox: defaultSandbox(),
    documentsEnv,
    ...(soffice !== undefined ? { soffice } : {}),
  });
const make = (file: string, ...script: string[]) => {
  const path = join(dir, file);
  execFileSync(envPython(env), ["-I", "-c", ["import sys", ...script].join("\n"), path]);
  return path;
};
const fileOf = (p: Preview): string => {
  if (!("file" in p)) throw new Error(p.problem);
  return p.file;
};
const bookOf = (p: Preview): Workbook => JSON.parse(readFileSync(fileOf(p), "utf8"));

describe("чего не хватает для просмотра (U-05)", () => {
  it("нет LibreOffice, нет библиотек, нет файла — сказано словами", async () => {
    const docx = join(dir, "a.docx");
    const xls = join(dir, "a.xls");
    const xlsx = join(dir, "a.xlsx");
    for (const f of [docx, xls, xlsx]) writeFileSync(f, "x");
    expect(await previews(null).get(docx, "pdf")).toMatchObject({ need: "libreoffice" });
    expect(await previews(null).get(xls, "table")).toMatchObject({ need: "libreoffice" });
    expect(await previews(null, join(dir, "нет")).get(xlsx, "table")).toMatchObject({ need: "docs" });
    expect(await previews(null).get(join(dir, "нет.docx"), "pdf")).toEqual({
      problem: "Файла больше нет на месте.",
    });
  });
});

describe.skipIf(!ready || process.platform !== "darwin")("книга Excel (U-05)", () => {
  it("значения, вид, закрепление, объединение и размеры", async () => {
    const path = make(
      "Цены.xlsx",
      "import openpyxl, datetime",
      "from openpyxl.styles import Font, PatternFill, Alignment",
      "from openpyxl.styles.colors import Color",
      "wb = openpyxl.Workbook(); ws = wb.active; ws.title = 'Цены'",
      "ws.append(['Аромат', 'Цена', 'Дата', 'Есть'])",
      "ws.append(['Aventus', 1234.5, datetime.date(2026, 1, 5), True])",
      "ws['A1'].font = Font(bold=True, color='FFFFFF'); ws['A1'].fill = PatternFill('solid', fgColor='4472C4')",
      "ws['B1'].fill = PatternFill('solid', fgColor=Color(theme=4, tint=0.4)); ws['B2'].number_format = '#,##0.00'",
      "ws['A4'] = 'Примечание'; ws.merge_cells('A4:C4'); ws['A4'].alignment = Alignment(wrap_text=True)",
      "ws.freeze_panes = 'B2'; ws.column_dimensions['A'].width = 20; ws.column_dimensions['C'].hidden = True",
      "ws.row_dimensions[1].height = 30",
      "wb.create_sheet('Черновик').sheet_state = 'hidden'",
      "wb.save(sys.argv[1])",
    );
    const book = bookOf(await previews(null).get(path, "table"));
    const [sheet, draft] = book.sheets;
    expect(sheet).toMatchObject({
      name: "Цены",
      hidden: false,
      rows: 4,
      columns: 4,
      freeze: [1, 1],
      widths: { 0: 145, 2: 0 },
      heights: { 0: 40 },
      merges: [[3, 0, 3, 2]],
      cut: false,
    });
    expect(draft).toMatchObject({ name: "Черновик", hidden: true, rows: 0, lines: [] });
    const row = sheet?.lines[1]?.[1];
    expect(row?.map((c) => c[1])).toEqual(["Aventus", 1234.5, 46027, true]);
    const look = (r: number, c: number) => book.styles[sheet?.lines[r]?.[1][c]?.[2] ?? -1];
    expect(look(0, 0)).toEqual({ bold: true, ink: "FFFFFF", fill: "4472C4" });
    expect(look(0, 1)?.fill).toMatch(/^[0-9A-F]{6}$/); // цвет темы с осветлением
    expect(look(1, 1)).toEqual({ format: "#,##0.00" });
    expect(look(2, 0)).toEqual({ wrap: true });
  });

  it("дальняя ячейка не раздувает книгу; испорченный файл и пароль — понятный отказ", async () => {
    const far = make(
      "far.xlsx",
      "import openpyxl; wb = openpyxl.Workbook(); wb.active['A1'] = 1; wb.active['XFD1048576'] = 2; wb.save(sys.argv[1])",
    );
    const [sheet] = bookOf(await previews(null).get(far, "table")).sheets;
    expect(sheet).toMatchObject({ rows: 1, columns: 1, cut: true });
    const bad = join(dir, "bad.xlsx");
    writeFileSync(bad, "не архив");
    expect(await previews(null).get(bad, "table")).toEqual({
      problem: "Файл повреждён: это не документ Office.",
    });
    writeFileSync(bad, Buffer.from("d0cf11e0a1b11ae1", "hex"));
    expect(await previews(null).get(bad, "table")).toEqual({ problem: "Файл защищён паролем." });
  });

  it("второй раз берём готовое, а после правки файла — делаем заново", async () => {
    const path = make(
      "a.xlsx",
      "import openpyxl; wb = openpyxl.Workbook(); wb.active['A1'] = 1; wb.save(sys.argv[1])",
    );
    const p = previews(null);
    const [a, b] = await Promise.all([p.get(path, "table"), p.get(path, "table")]);
    expect(a).toEqual(b);
    const old = new Date(1_700_000_000_000);
    utimesSync(path, old, old);
    expect(fileOf(await p.get(path, "table"))).not.toBe(fileOf(a));
  });
});

describe.skipIf(!office || process.platform !== "darwin")("LibreOffice для вкладок (U-05)", () => {
  it("формулы без значений посчитаны, Word и старый Excel открываются", async () => {
    const xlsx = make(
      "Смета.xlsx",
      "import openpyxl; wb = openpyxl.Workbook(); ws = wb.active",
      "ws['A1'] = 2; ws['A2'] = 3; ws['A3'] = '=SUM(A1:A2)'; ws['A3'].number_format = '0.0'; wb.save(sys.argv[1])",
    );
    const docx = make(
      "Письмо.docx",
      "from docx import Document; d = Document(); d.add_paragraph('Привет'); d.save(sys.argv[1])",
    );
    const p = previews();
    const [book, letter] = await Promise.all([p.get(xlsx, "table"), p.get(docx, "pdf")]);
    const got = bookOf(book);
    expect(got.stale).toBe(false);
    expect(got.sheets[0]?.lines[2]?.[1][0]).toEqual([0, 5, expect.any(Number), "=SUM(A1:A2)"]);
    expect(got.styles[got.sheets[0]?.lines[2]?.[1][0]?.[2] ?? -1]).toEqual({ format: "0.0" });
    expect(readFileSync(fileOf(letter)).subarray(0, 5).toString()).toBe("%PDF-");
    const xls = join(dir, "старый.xls");
    const cell = (type: string, v: string) => `<Cell><Data ss:Type="${type}">${v}</Data></Cell>`;
    writeFileSync(
      xls,
      `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Лист"><Table><Row>${cell("String", "мёд")}${cell("Number", "7")}</Row></Table></Worksheet></Workbook>`,
    );
    const [old] = bookOf(await p.get(xls, "table")).sheets;
    expect(old?.name).toBe("Лист");
    expect(old?.lines[0]?.[1].map((c) => c[1])).toEqual(["мёд", 7]);
  }, 60_000);
});
