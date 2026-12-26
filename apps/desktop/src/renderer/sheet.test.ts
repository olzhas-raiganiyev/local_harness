import type { Workbook } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import {
  areaOf,
  cellName,
  colors,
  columnName,
  content,
  delimiterOf,
  fromCsv,
  fromWorkbook,
  indexAt,
  parseCsv,
  toTsv,
} from "./sheet.js";

const book = (over: Partial<Workbook["sheets"][0]> = {}): Workbook => ({
  sheets: [
    {
      name: "Смета",
      hidden: false,
      rows: 4,
      columns: 3,
      freeze: [1, 0],
      widths: { 1: 0 },
      heights: { 0: 30 },
      merges: [[2, 0, 3, 1]],
      lines: [
        [
          0,
          [
            [0, "Позиция", 1],
            [2, "Сумма", 1],
          ],
        ],
        [
          1,
          [
            [0, "Кабель", 0],
            [2, 50400, 2, "=B2*C2"],
          ],
        ],
        [2, [[0, "Итого за весь объект", 0]]],
      ],
      cut: false,
      ...over,
    },
  ],
  styles: [{}, { bold: true, fill: "1F3864" }, { format: "#,##0.00" }],
  active: 0,
  charts: 0,
  stale: false,
  epoch1904: false,
});

describe("лист Excel (U-05)", () => {
  it("вид ячеек, скрытый столбец, свои размеры", () => {
    const [s] = fromWorkbook(book());
    const sum = s?.cells[1]?.[2];
    expect(sum).toMatchObject({ align: "right", formula: "=B2*C2", value: 50400 });
    expect(sum?.text.replace(/\s/g, " ")).toBe("50 400,00");
    expect(s?.xs[1]).toBe(s?.xs[2]); // столбец B скрыт
    expect(s?.ys[1]).toBe(36);
    expect(s?.freeze).toEqual({ rows: 1, columns: 0 });
    expect(content(sum)).toBe("=B2*C2");
  });

  it("заголовок над таблицей не растягивает столбец, а перенос делает строку выше", () => {
    const lines: Workbook["sheets"][0]["lines"] = [
      [0, [[0, "Очень длинный заголовок отчёта над всей таблицей целиком", 0]]],
      [
        1,
        [
          [0, "a", 0],
          [1, "b", 0],
        ],
      ],
      [
        2,
        [
          [0, "слово ".repeat(40), 3],
          [1, "b", 0],
        ],
      ],
    ];
    const b = book({ rows: 3, widths: {}, heights: {}, merges: [], lines });
    b.styles.push({ wrap: true });
    const [s] = fromWorkbook(b);
    expect(s?.xs[1]).toBeLessThan(100);
    expect((s?.ys[3] ?? 0) - (s?.ys[2] ?? 0)).toBeGreaterThan(150);
  });

  it("выделение захватывает объединённые целиком; копия — с табуляциями", () => {
    const [s] = fromWorkbook(book());
    if (!s) throw new Error("нет листа");
    expect(areaOf(s, { r: 1, c: 0 }, { r: 2, c: 0 })).toEqual({ r: 1, c: 0, r2: 3, c2: 1 });
    expect(areaOf(s, { r: 0, c: 0 }, { r: 3, c: 0 })).toEqual({ r: 0, c: 0, r2: 3, c2: 0 }); // весь столбец
    expect(toTsv(s, { r: 0, c: 0, r2: 1, c2: 2 }).replace(/[\u00a0\u202f]/g, " ")).toBe(
      "Позиция\t\tСумма\nКабель\t\t50 400,00",
    );
  });

  it("адреса и поиск строки по высоте", () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
    expect(cellName(6, 1)).toBe("B7");
    expect([0, 9, 10, 29, 30, 500].map((at) => indexAt([0, 10, 10, 30, 40], at))).toEqual([0, 0, 2, 2, 3, 3]);
  });

  it("текст читается на любой заливке и в тёмной теме", () => {
    expect(colors({})).toEqual({});
    expect(colors({ fill: "1F3864" })).toEqual({ background: "#1F3864", color: "#FFFFFF" });
    expect(colors({ fill: "FFFF00", ink: "FF0000" })).toEqual({ background: "#FFFF00", color: "#FF0000" });
    expect(colors({ ink: "1F3864" })).toEqual({ color: "light-dark(#1F3864, var(--ink))" });
    expect(colors({ fill: "red;}" as string })).toEqual({});
  });
});

describe("CSV (U-05)", () => {
  it("разделитель: точка с запятой, запятая, табуляция; запятая внутри чисел не мешает", () => {
    expect(delimiterOf("Имя;Цена\nМёд;1,5\nСыр;2,75\n")).toBe(";");
    expect(delimiterOf("a,b,c\n1,2,3\n")).toBe(",");
    expect(delimiterOf("a\tb\n1\t2")).toBe("\t");
    expect(delimiterOf("одна колонка\nвторая строка")).toBe(",");
  });

  it("кавычки, переносы внутри значения, пустые в конце", () => {
    expect(parseCsv('a,"б ""в"", г",\r\n"две\nстроки",2,3', ",").rows).toEqual([
      ["a", 'б "в", г', ""],
      ["две\nстроки", "2", "3"],
    ]);
    expect(parseCsv('"не закрыта', ",").rows).toEqual([["не закрыта"]]);
  });

  it("первая строка закреплена, числа справа, телефон и код — слева", () => {
    const s = fromCsv("sep=;\nИмя;Цена;Телефон\nМёд;1 250,5;87011234567890123\n", "a.csv");
    expect(s).toMatchObject({ rows: 2, columns: 3, freeze: { rows: 1, columns: 0 } });
    expect(s.cells[1]?.map((c) => c?.align)).toEqual(["left", "right", "left"]);
  });

  it("дата и сумма помещаются целиком", () => {
    const { xs } = fromCsv("Дата,Сумма\n2026-01-05,210000\n", "a.csv");
    // замер в окне: цифра — 8,5 px, поля ячейки — 17
    expect(xs[1]).toBeGreaterThan(97);
    expect((xs[2] ?? 0) - (xs[1] ?? 0)).toBeGreaterThan(68);
  });

  it("сто тысяч строк разбираются быстро, лишнее отрезано", () => {
    const from = performance.now();
    const s = fromCsv("товар,1,2,3\n".repeat(100_001), "a.csv");
    expect(s).toMatchObject({ rows: 100_000, cut: true });
    expect(performance.now() - from).toBeLessThan(3000);
  });
});
