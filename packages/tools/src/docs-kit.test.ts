import { chmodSync, copyFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { docpyEnv, documentsProject, envPython } from "./documents.js";
import { defaultSandbox, noSandbox } from "./sandbox.js";

const evals = fileURLToPath(new URL("../../../evals/tasks-docs/", import.meta.url));
const env = join(documentsProject(), ".venv");
const ready = existsSync(envPython(env));
const seatbelt = defaultSandbox().kind === "seatbelt";

let ws: Ws;
beforeEach(() => {
  ws = makeWs({ documentsEnv: env });
});
afterEach(() => ws.cleanup());

const put = (rel: string, name: string) => {
  copyFileSync(join(evals, rel), join(ws.dir, name));
  return join(ws.dir, name);
};
/** Скрипт агента: файл в рабочей папке и docpy в bash. */
const docpy = async (code: string) => {
  ws.file("job.py", code);
  return (await ws.run("bash", { command: "docpy job.py" })).content;
};
const text = async (name: string) => (await ws.run("read_file", { path: join(ws.dir, name) })).content;

describe("docpy без окружения", () => {
  it("объясняет, как установить; без documentsEnv команды нет", async () => {
    const own = makeWs({ sandbox: noSandbox, documentsEnv: "/nonexistent/it's" });
    try {
      const r = await own.run("bash", { command: "docpy x.py" });
      expect(r.content).toMatch(/^exit=127\n.*harness docs install/);
    } finally {
      own.cleanup();
    }
    expect(docpyEnv("/a'b")["BASH_FUNC_docpy%%"]).toContain(`'/a'\\''b/bin/python'`);
  });
});

describe.skipIf(!ready)("docpy и docs_kit", () => {
  it("библиотеки есть, обычный python3 не подменён", async () => {
    const r = await ws.run("bash", {
      command: "docpy -c 'import sys, docx, openpyxl, pptx, reportlab; print(sys.prefix)'; type python3",
    });
    expect(r.content).toContain(env);
    expect(r.content).toMatch(/python3 is \/(opt|usr)/);
  });

  it.skipIf(!seatbelt)("песочница та же: окружение и чужие папки только для чтения, сети нет", async () => {
    const r = await docpy(
      `import socket, sys
for f in (sys.prefix + "/x", ${JSON.stringify(documentsProject())} + "/x"):
    try: open(f, "w"); print("ЗАПИСАНО")
    except OSError: print("закрыто")
try: socket.create_connection(("1.1.1.1", 443), 2); print("СЕТЬ")
except OSError: print("закрыто")`,
    );
    expect(r).toBe("exit=0\nзакрыто\nзакрыто\nзакрыто");
  });

  it("replace_text: куски, таблица, колонтитул, сноска, неразрывный пробел; оформление цело", async () => {
    const out = await docpy(`
import docx
from docs_kit import replace_text
d = docx.Document()
p = d.add_paragraph("ТОО «Век")
p.add_run("тор» и ТОО «Вектор»").bold = True
p.add_run(" — конец").italic = True
d.add_table(1, 1).cell(0, 0).text = "ТОО\\u00a0«Вектор»"
d.sections[0].header.paragraphs[0].text = "ТОО «Вектор»"
print(replace_text(d, "ТОО «Вектор»", "АО «Юг»"), replace_text(d, "нет такого", "x"))
d.save("a.docx")
print([(r.text, r.bold, r.italic) for r in docx.Document("a.docx").paragraphs[0].runs])`);
    expect(out).toContain("4 0");
    expect(out).toContain("[('АО «Юг»', None, None), (' и АО «Юг»', True, None), (' — конец', None, True)]");
    const t = await text("a.docx");
    expect(t).not.toContain("Вектор");
    expect(t.match(/АО «Юг»/g)).toHaveLength(4);
  });

  it("replace_text: слайды, таблицы и заметки презентации", async () => {
    const out = await docpy(`
from docs_kit import new_presentation, replace_text
from pptx.util import Inches
d = new_presentation()
s = d.slides.add_slide(d.slide_layouts[1])
s.shapes.title.text = "План 2025"
s.placeholders[1].text = "раз 2025\\nдва"
s.shapes.add_table(1, 1, 0, 0, Inches(2), Inches(1)).table.cell(0, 0).text = "2025"
s.notes_slide.notes_text_frame.text = "Заметка 2025"
print(replace_text(d, "2025", "2026"), round(d.slide_width / d.slide_height, 2))
right = max(x.left + x.width for x in s.placeholders)
print(0.9 < right / d.slide_width < 1)
d.save("a.pptx")`);
    expect(out).toBe("exit=0\n4 1.78\nTrue");
    const t = await text("a.pptx");
    expect(t).not.toContain("2025");
    expect(t).toContain("Заметка 2026");
  });

  it("insert_row сдвигает формулы всей книги, объединения, таблицы, правила и имена", async () => {
    const out = await docpy(`
from openpyxl import Workbook, load_workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Font
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.table import Table
from docs_kit import insert_row
wb = Workbook(); a = wb.active; a.title = "Лист 1"; b = wb.create_sheet("Б")
for r in (["п", "к"], ["x", 1], ["y", 2], ["Итого", "=SUM(B2:B3)"], ["доля", "=B2/$B$4"]): a.append(r)
a["A6"] = "низ"; a.merge_cells("A6:B6"); a.row_dimensions[6].height = 40
a["B3"].number_format = "0.00"; a["B3"].font = Font(bold=True)
b["A1"] = "='Лист 1'!B4+B4"; b["A2"] = '="B4"&B2'; b["B4"] = 7
wb.defined_names["total"] = DefinedName("total", attr_text="'Лист 1'!$B$4")
v = DataValidation(type="whole"); v.add("B2:B5"); a.add_data_validation(v)
a.conditional_formatting.add("B2:B5", CellIsRule(operator="greaterThan", formula=["$B$4"]))
a.auto_filter.ref = "A1:B5"
b["D1"] = "h"; b["D2"] = 1; b.add_table(Table(displayName="T", ref="D1:D2"))
insert_row(a, 4)
wb.save("a.xlsx")
w = load_workbook("a.xlsx"); a = w["Лист 1"]; b = w["Б"]
print([a[c].value for c in ("B4", "B5", "B6", "A7")], b["A1"].value, b["A2"].value)
print(a.merged_cells.ranges, a.row_dimensions[7].height, a["B4"].number_format, a["B4"].font.b)
print(w.defined_names["total"].attr_text, a.data_validations.dataValidation[0].sqref, a.auto_filter.ref, b.tables["T"].ref)
c = list(a.conditional_formatting)[0]; print(c.sqref, c.rules[0].formula)`);
    expect(out.split("\n").slice(1)).toEqual([
      "Проверь Лист 1!B5: диапазон B2:B3 не включает новую строку 4",
      `[None, '=SUM(B2:B3)', '=B2/$B$5', 'низ'] ='Лист 1'!B5+B4 ="B4"&B2`,
      "{<MergedCellRange A7:B7>} 40.0 0.00 True",
      "'Лист 1'!$B$5 B2:B6 A1:B6 D1:D2",
      "B2:B6 ['$B$5']",
    ]);
  });

  it("diff показывает правку и потерянную картинку", async () => {
    put("edit-01-letter-docx/fixture/letter.docx", "a.docx");
    const run = (b: string) => ws.run("bash", { command: `docpy -m docs_kit diff a.docx ${b}` });
    expect((await run("a.docx")).content).toContain("Текст не изменился");
    await docpy(`
import docx
from docs_kit import replace_text
d = docx.Document("a.docx"); replace_text(d, "Гарантия", "Поддержка"); d.save("b.docx")
n = docx.Document(); n.add_paragraph("пусто"); n.save("c.docx")`);
    const b = (await run("b.docx")).content;
    expect(b).toMatch(/^exit=0\n-- Гарантия.*\n\+- Поддержка.*$/);
    expect((await run("c.docx")).content).toContain("ПОТЕРЯНО: картинки — было 1, стало 0");
    expect((await run("нет.docx")).content).toContain("Не удалось сравнить");
  });
});

describe.skipIf(!ready)("read_file view: страницы картинками", () => {
  const view = (path: string, offset = 1, w = ws) => w.run("read_file", { path, view: true, offset });
  const pdf = async (pages: number) => {
    await docpy(`
from docs_kit import pdf_font
from reportlab.pdfgen.canvas import Canvas
c = Canvas("a.pdf"); f = pdf_font()
for i in range(${pages}):
    c.setFont(f, 20); c.drawString(72, 700, f"Страница {i + 1}"); c.showPage()
c.save()`);
    return join(ws.dir, "a.pdf");
  };
  /** Папки просмотра, которые не убраны; у параллельных тестов — свои папки, без source.pdf. */
  const leftovers = () =>
    readdirSync(tmpdir()).filter(
      (n) => n.startsWith("harness-bash-") && existsSync(join(tmpdir(), n, "source.pdf")),
    );

  it("PDF с текстом: по 4 страницы, дальше по offset; кириллица в PDF читается", async () => {
    const path = await pdf(5);
    const before = leftovers();
    const a = await view(path);
    expect(a.images).toHaveLength(4);
    expect(a.content).toBe("[a.pdf: страницы 1–4 из 5]\n… Дальше: view: true, offset=5");
    const b = await view(path, 5);
    expect(b).toMatchObject({ content: "[a.pdf: страница 5 из 5]" });
    expect(b.images).toHaveLength(1);
    expect(await view(path, 6)).toMatchObject({
      isError: true,
      content: expect.stringContaining("страниц: 5"),
    });
    expect(leftovers()).toEqual(before);
    expect(await text("a.pdf")).toContain("Страница 5");
  });

  it("модель без зрения и ссылка наружу — отказ", async () => {
    const blind = makeWs({ documentsEnv: env, vision: false });
    try {
      const r = await view(blind.file("a.docx", "x"), 1, blind);
      expect(r).toMatchObject({ isError: true, content: expect.stringContaining("без view") });
    } finally {
      blind.cleanup();
    }
    expect(await view("/etc/a.pdf")).toMatchObject({ isError: true });
    expect(await view(join(ws.dir, "нет.docx"))).toMatchObject({ isError: true });
  });

  it("Office через LibreOffice: все страницы; конвертер видит только копию файла, сети и записи нет", async () => {
    const pages = await pdf(2);
    const bin = makeWs({ sandbox: noSandbox });
    copyFileSync(pages, join(bin.dir, "ready.pdf"));
    // поддельный LibreOffice: записывает в PDF, что ему было доступно
    const fake = bin.file(
      "soffice",
      `#!/bin/bash
while [ $# -gt 0 ]; do [ "$1" = --outdir ] && out=$2; last=$1; shift; done
[ -s "$last" ] || exit 1
echo x > ${JSON.stringify(join(bin.dir, "leak"))}
/bin/cat ${JSON.stringify(pages)} > /dev/null && exit 1
/bin/cat ${JSON.stringify(join(bin.dir, "ready.pdf"))} > "$out/source.pdf"
`,
    );
    chmodSync(fake, 0o755);
    const own = makeWs({ documentsEnv: env, soffice: fake });
    try {
      copyFileSync(join(evals, "make-03-talk-pptx/expected/talk.pptx"), join(own.dir, "talk.pptx"));
      const r = await view(join(own.dir, "talk.pptx"), 1, own);
      expect(existsSync(join(bin.dir, "leak"))).toBe(!seatbelt);
      if (seatbelt) {
        expect(r.content).toBe("[talk.pptx: страницы 1–2 из 2]");
        expect(r.images).toHaveLength(2);
      }
    } finally {
      own.cleanup();
      bin.cleanup();
    }
  });

  it.skipIf(process.platform !== "darwin")("без LibreOffice — первая страница через Quick Look", async () => {
    const own = makeWs({ documentsEnv: env, soffice: null });
    try {
      const path = join(own.dir, "отчёт за 'май'.docx");
      copyFileSync(join(evals, "make-02-resume-docx/expected/resume.docx"), path);
      const r = await view(path, 1, own);
      expect(r.content).toContain("первая страница, вид приблизительный");
      expect(r.images).toHaveLength(1);
      expect(await view(path, 2, own)).toMatchObject({ isError: true });
    } finally {
      own.cleanup();
    }
  });
});
