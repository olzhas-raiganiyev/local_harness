import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { noSandbox } from "@harness/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "./__tests__/fake.js";
import { type Check, grade, type RunRecord, snapshot } from "./eval/graders.js";
import {
  colName,
  parseXml,
  readDocx,
  readPptx,
  readXlsx,
  sheetRows,
  unzip,
  wordErrorRate,
} from "./eval/office.js";
import { loadTasks, prepare, sessionsOf } from "./eval/tasks.js";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const root = join(repo, "evals", "tasks-docs");
const file = (rel: string) => readFileSync(join(root, rel));

/** Минимальный zip без сжатия: читатель берёт размеры из каталога, контрольные суммы не нужны. */
function zip(files: Record<string, string>): Buffer {
  const body: Buffer[] = [];
  const dir: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const n = Buffer.from(name);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(at, 42);
    body.push(l, n, data);
    dir.push(c, n);
    at += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, ...dir, end]);
}

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** Книга с одним листом: ссылка → [значение из файла, формула]. */
function book(cells: Record<string, { v?: number | string; f?: string }>, name = "Лист"): Buffer {
  const c = Object.entries(cells).map(([r, { v, f }]) => {
    const t = typeof v === "string" ? ' t="str"' : "";
    return `<c r="${r}"${t}>${f ? `<f>${f}</f>` : ""}${v === undefined ? "" : `<v>${v}</v>`}</c>`;
  });
  return zip({
    "_rels/.rels": `<Relationships><Relationship Id="r1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook><sheets><sheet name="${name}" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Type="${REL}/worksheet" Target="worksheets/s.xml"/></Relationships>`,
    "xl/worksheets/s.xml": `<worksheet><sheetData><row>${c.join("")}</row></sheetData></worksheet>`,
  });
}
const calc = (f: string, cells: Record<string, { v?: number | string; f?: string }> = {}) =>
  readXlsx(
    book({ A1: { v: 2 }, A2: { v: 3 }, B1: { v: "x" }, B2: { v: "y" }, ...cells, Z9: { f } }),
  )[0]?.cells.get("Z9")?.value;

describe("чтение файлов Office", () => {
  it("XML: сущности, CDATA, комментарии, > внутри атрибута, свой id рядом с r:id", () => {
    const n = parseXml(
      '<?xml version="1.0"?><!-- <x> --><w:a id="1" r:id="q" t="a>b">&lt;&#1071;&#x44F;<![CDATA[<&]]><b/></w:a>',
    );
    expect(n.children[0]).toMatchObject({
      name: "a",
      attrs: { id: "1", "r:id": "q", t: "a>b" },
      text: "<Яя<&",
      children: [{ name: "b" }],
    });
  });

  it("не архив — понятная ошибка", () => {
    expect(() => unzip(Buffer.from("текст"))).toThrow("не zip");
  });

  it("docx: стили, жирное из нескольких кусков, таблица, колонтитулы", () => {
    const b = readDocx(file("edit-01-letter-docx/fixture/letter.docx"));
    expect(b[0]).toEqual({ style: "heading 1", text: "Коммерческое предложение" });
    expect(b[1]?.text).toContain("Компания **ТОО «Вектор»** предлагает");
    expect(b.find((x) => x.style === "table")?.text).toContain("Кресло | 54 500 | 3 дня");
    expect(b.at(-1)).toEqual({ style: "header", text: "ТОО «Вектор» · исх. № 214" });
  });

  it("pptx: заголовок, строки, таблица, заметки", () => {
    const s = readPptx(file("read-05-deck-pptx/fixture/deck.pptx"));
    expect(s).toHaveLength(6);
    expect(s[2]).toMatchObject({ title: "Что делаем", notes: "" });
    expect(s[2]?.body).toHaveLength(3);
    expect(s[3]?.body).toContain("14,5");
    expect(s[4]?.notes).toContain("6 апреля");
  });

  it("xlsx: формулы без сохранённых значений считаются, формат числа виден", () => {
    const [smeta, svodka] = readXlsx(file("edit-02-estimate-xlsx/fixture/estimate.xlsx"));
    expect(smeta && sheetRows(smeta).at(-1)).toEqual(["Итого", null, null, 292000]);
    expect(svodka?.cells.get("B4")).toMatchObject({
      value: 338720,
      format: "#,##0.00",
      formula: "B2*(1+B3)",
    });
  });
});

describe("вычислитель формул", () => {
  it.each([
    ["1+2*3^2-4/2", 17],
    ["-(A1+A2)*10%", -0.5],
    ["SUM(A1:A2,10)", 15],
    ["SUM(A:A)", 5],
    ['$A$1&amp;"-"&amp;B2', "2-y"],
    ['SUMIF(B1:B2,"Y",A1:A2)', 3],
    ['SUMIFS(A1:A2,B1:B2,"x",A1:A2,"&lt;3")', 2],
    ['COUNTIF(A1:A2,"&gt;=3")', 1],
    ["SUMPRODUCT(A1:A2,A1:A2)", 13],
    ["ROUND(AVERAGE(A1:A2)/3,2)", 0.83],
    ['IF(A1&lt;A2,"да","нет")', "да"],
    ["'Лист'!A2+Лист!A1", 5],
  ])("%s", (f, want) => {
    expect(calc(f)).toBe(want);
  });

  it("пересчитывает устаревшее значение, а незнакомую формулу и цикл оставляет как в файле", () => {
    expect(calc("A3*2", { A3: { v: 99, f: "A1+A2" } })).toBe(10);
    expect(calc("XLOOKUP(1,A1,A2)")).toBeNull();
    expect(calc("A4", { A4: { v: 7, f: "A5" }, A5: { v: 8, f: "A4" } })).toBeNull();
    expect(calc("A1/0")).toBeNull();
  });

  it("имена столбцов", () => {
    expect([1, 26, 27, 703].map(colName)).toEqual(["A", "Z", "AA", "AAA"]);
  });
});

it("ошибка по словам: регистр, знаки и ё не в счёт", () => {
  expect(wordErrorRate("ещё РАЗ, привет", "еще раз привет!")).toBe(0);
  expect(wordErrorRate("один три четыре", "один два три")).toBeCloseTo(2 / 3);
  expect(wordErrorRate("", "один два")).toBe(1);
});

describe("набор docs: испорченный результат не проходит", () => {
  let ws: string;
  let cleanup: () => void;
  beforeEach(() => {
    ({ dir: ws, cleanup } = tempDir("harness-docs-"));
  });
  afterEach(() => cleanup());

  /** Эталон задачи с порчей: какие проверки упали. */
  async function failed(id: string, spoil: () => void = () => {}): Promise<string[]> {
    const entry = loadTasks(root, [id])[0];
    const s = entry && sessionsOf(entry)[0];
    if (!s) throw new Error(`нет задачи ${id}`);
    prepare(s.dir, ws);
    const before = snapshot(ws);
    cpSync(join(s.dir, "expected"), ws, { recursive: true });
    spoil();
    const run: RunRecord = { answer: "", commands: [], metrics: {} };
    const r = await grade(s.checks as Check[], ws, before, run, noSandbox);
    return r.checks.filter((c) => !c.ok).map((c) => c.type);
  }
  /** Заменить текст внутри файла Office. */
  const patch = (rel: string, part: string, from: string, to: string) => {
    const files = Object.fromEntries(
      [...unzip(readFileSync(join(ws, rel)))].map(([k, v]) => [k, v.toString("latin1")]),
    );
    const b = (s: string) => Buffer.from(s).toString("latin1");
    if (!files[part]?.includes(b(from))) throw new Error(`в ${part} нет ${from}`);
    files[part] = files[part].replace(b(from), b(to));
    const latin = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v, "latin1")]));
    writeFileSync(join(ws, rel), zipBuffers(latin));
  };
  const zipBuffers = (files: Record<string, Buffer>) => {
    // двоичные части (логотип) zip() испортил бы: собираем стандартным zipfile
    const out = join(ws, "patched.zip");
    const script =
      "import sys,json,base64,zipfile\nd=json.load(sys.stdin)\nz=zipfile.ZipFile(sys.argv[1],'w')\n[z.writestr(k,base64.b64decode(v)) for k,v in d.items()]\nz.close()";
    const input = JSON.stringify(
      Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.toString("base64")])),
    );
    const r = spawnSync("python3", ["-I", "-c", script, out], { input, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
    return readFileSync(out);
  };

  it("эталоны без порчи проходят", async () => {
    for (const id of [
      "edit-01-letter-docx",
      "edit-02-estimate-xlsx",
      "make-01-sales-xlsx",
      "make-02-resume-docx",
    ])
      expect(await failed(id), id).toEqual([]);
  });

  it("письмо: забытый колонтитул, потерянное жирное, потерянный логотип", async () => {
    const id = "edit-01-letter-docx";
    const header =
      [...unzip(file(`${id}/expected/letter.docx`)).keys()].find((k) => /header\d*\.xml$/.test(k)) ?? "";
    expect(await failed(id, () => patch("letter.docx", header, "Горизонт", "Вектор"))).toEqual([
      "docx_equals",
    ]);
    expect(await failed(id, () => patch("letter.docx", "word/document.xml", "<w:b/>", ""))).toEqual([
      "docx_equals",
    ]);
    const logo = [...unzip(file(`${id}/expected/letter.docx`)).keys()].find((k) => k.endsWith(".png")) ?? "";
    expect(await failed(id, () => patch("letter.docx", logo, "IHDR", "IHDX"))).toEqual(["zip_has_sha"]);
  });

  it("смета: итог без новой строки, число вместо формулы, старая ссылка в сводке", async () => {
    const id = "edit-02-estimate-xlsx";
    const sheet = "xl/worksheets/sheet1.xml";
    expect(await failed(id, () => patch("estimate.xlsx", sheet, "SUM(D2:D6)", "SUM(D2:D5)"))).toContain(
      "xlsx_rows",
    );
    expect(
      await failed(id, () => patch("estimate.xlsx", sheet, "<f>B6*C6</f><v></v>", "<v>90000</v>")),
    ).toEqual(["xlsx_cells"]);
    expect(await failed(id, () => patch("estimate.xlsx", "xl/worksheets/sheet2.xml", "D7", "D6"))).toEqual([
      "xlsx_cells",
    ]);
  });

  it("резюме: заголовок без стиля, чужой порядок не проходят", async () => {
    const id = "make-02-resume-docx";
    expect(
      await failed(id, () => patch("resume.docx", "word/document.xml", '<w:pStyle w:val="Heading1"/>', "")),
    ).toEqual(["docx_headings"]);
    expect(await failed(id, () => patch("resume.docx", "word/document.xml", "родной", "B1"))).toEqual([
      "docx_table",
    ]);
  });

  it("презентация: нет заметок, нет файла", async () => {
    const id = "make-03-talk-pptx";
    expect(await failed(id)).toEqual([]);
    expect(
      await failed(id, () =>
        patch(
          "talk.pptx",
          "ppt/notesSlides/notesSlide1.xml",
          "Зимой склад приходится проветривать каждые два часа. Средний возраст машин — девять лет.",
          "",
        ),
      ),
    ).toEqual(["pptx_slides"]);
    expect(await failed("read-05-deck-pptx", () => writeFileSync(join(ws, "answer.json"), "{}"))).toEqual([
      "json_equals",
    ]);
  });
});

it("setup.sh создаёт файлы в рабочей папке, а его ошибка не проходит молча", () => {
  const { dir, cleanup } = tempDir("harness-setup-");
  try {
    writeFileSync(join(dir, "setup.sh"), "echo звук > a.txt\n");
    prepare(dir, join(dir, "ws"));
    expect(readFileSync(join(dir, "ws", "a.txt"), "utf8")).toBe("звук\n");
    writeFileSync(join(dir, "setup.sh"), "echo 'нет голоса' >&2\nfalse\necho x > b.txt\n");
    expect(() => prepare(dir, join(dir, "ws2"))).toThrow("нет голоса");
    expect(existsSync(join(dir, "ws2", "b.txt"))).toBe(false);
  } finally {
    cleanup();
  }
});
