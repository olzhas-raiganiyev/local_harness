import type { CellLook, CellValue, Workbook, WorkbookSheet } from "@harness/protocol";
import { formatCell, general } from "./cell-format.js";

/** Таблица для вкладки (U-05): размеры, поиск ячейки и выделение. Без React и DOM, чтобы проверять тестами. */

export interface Cell {
  /** Как видно на листе. */
  text: string;
  value: CellValue;
  formula?: string;
  look: CellLook;
  /** Числа и даты — справа, логические и ошибки — по центру, остальное слева. */
  align: "left" | "center" | "right";
}

export interface Area {
  r: number;
  c: number;
  r2: number;
  c2: number;
}

export interface Sheet {
  name: string;
  hidden: boolean;
  rows: number;
  columns: number;
  freeze: { rows: number; columns: number };
  cells: Array<Array<Cell | undefined> | undefined>;
  /** Левый край каждого столбца и верх каждой строки; последний — общий размер. */
  xs: number[];
  ys: number[];
  merges: Area[];
  cut: boolean;
}

const ROW = 26;
const LINE = 18;
const MAX_LINES = 12;
const COLUMN = { empty: 72, min: 64, max: 320 };
const PLAIN: CellLook = {};

/** Сколько места займёт строка текста: точный замер каждой ячейки был бы в сотни раз дольше. */
export function textWidth(text: string, look: CellLook = PLAIN): number {
  let digits = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) digits++;
  }
  // цифры одинаковой ширины, и они шире букв
  return ((text.length - digits) * 7.8 + digits * 8.8) * (look.bold ? 1.1 : 1) * fontScale(look) + 18;
}
export const fontScale = (look: CellLook): number => Math.min(2, Math.max(0.8, (look.size ?? 11) / 11));

export function fromWorkbook(book: Workbook): Sheet[] {
  return book.sheets.map((s) => {
    const cells: Sheet["cells"] = [];
    for (const [r, line] of s.lines) {
      const row: Array<Cell | undefined> = [];
      for (const [c, value, look, formula] of line) {
        const style = book.styles[look] ?? PLAIN;
        row[c] = {
          text: formatCell(value, style.format, book.epoch1904),
          value,
          look: style,
          align: style.align ?? side(value),
          ...(formula !== undefined ? { formula } : {}),
        };
      }
      cells[r] = row;
    }
    return sized(s, cells);
  });
}

const side = (v: CellValue): Cell["align"] =>
  typeof v === "number"
    ? "right"
    : typeof v === "boolean" || /^#(DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!)$/.test(String(v))
      ? "center"
      : "left";

type Given = Omit<WorkbookSheet, "lines">;

function sized(s: Given, cells: Sheet["cells"]): Sheet {
  const widths = new Array<number>(s.columns).fill(0);
  for (const row of cells) {
    if (!row) continue;
    const filled = row.filter(Boolean).length;
    row.forEach((cell, c) => {
      // заголовок над таблицей один в строке: он ляжет поверх пустых соседей
      if (!cell || (filled === 1 && cell.align !== "right") || cell.look.wrap) return;
      widths[c] = Math.max(widths[c] as number, longest(cell));
    });
  }
  const xs = offsets(s.columns, (c) => {
    const given = s.widths[c];
    if (given !== undefined) return given && given * 1.1 + 6;
    const need = widths[c] as number;
    return need ? Math.min(COLUMN.max, Math.max(COLUMN.min, need)) : COLUMN.empty;
  });
  const ys = offsets(s.rows, (r) => {
    const given = s.heights[r];
    if (given !== undefined) return given && Math.max(ROW - 2, given * 1.2);
    let height = ROW;
    cells[r]?.forEach((cell, c) => {
      if (!cell) return;
      const scale = fontScale(cell.look);
      const width = (xs[c + 1] as number) - (xs[c] as number) || COLUMN.min;
      const lines = !cell.look.wrap
        ? 1
        : cell.text
            .split("\n")
            .reduce(
              (n, t) => n + Math.max(1, Math.ceil((textWidth(t, cell.look) - 18) / Math.max(20, width - 16))),
              0,
            );
      height = Math.max(height, Math.min(lines, MAX_LINES) * LINE * scale + 8);
    });
    return height;
  });
  const merges = s.merges.map(([r, c, r2, c2]) => ({
    r,
    c,
    r2: Math.min(r2, s.rows - 1),
    c2: Math.min(c2, s.columns - 1),
  }));
  return {
    name: s.name,
    hidden: s.hidden,
    rows: s.rows,
    columns: s.columns,
    freeze: { rows: Math.min(s.freeze[0], s.rows), columns: Math.min(s.freeze[1], s.columns) },
    cells,
    xs,
    ys,
    merges: merges.filter((m) => m.r <= m.r2 && m.c <= m.c2),
    cut: s.cut,
  };
}

const longest = (cell: Cell) => Math.max(...cell.text.split("\n", 20).map((t) => textWidth(t, cell.look)));

function offsets(count: number, size: (i: number) => number): number[] {
  const out = [0];
  for (let i = 0; i < count; i++) out.push(Math.round((out[i] as number) + size(i)));
  return out;
}

/** На какой строке или столбце точка `at`; за краем — последний. */
export function indexAt(edges: number[], at: number): number {
  let [low, high] = [0, edges.length - 2];
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((edges[mid] as number) <= at) low = mid;
    else high = mid - 1;
  }
  return Math.max(0, low);
}

// ───────────────────────── csv ─────────────────────────

const MAX_ROWS = 100_000;
const MAX_COLUMNS = 200;

export function fromCsv(text: string, name: string, tabs = false): Sheet {
  const own = /^sep=(.)\r?\n/i.exec(text);
  const body = own ? text.slice(own[0].length) : text;
  const { rows, cut } = parseCsv(body, own?.[1] ?? (tabs ? "\t" : delimiterOf(body)));
  const columns = Math.min(MAX_COLUMNS, Math.max(0, ...chunked(rows.map((r) => r.length))));
  const cells = rows.map((row) =>
    row
      .slice(0, MAX_COLUMNS)
      .map((t): Cell | undefined =>
        t ? { text: t, value: t, look: PLAIN, align: NUMBER.test(t.trim()) ? "right" : "left" } : undefined,
      ),
  );
  const wide = rows.some((r) => r.length > MAX_COLUMNS);
  return sized(
    {
      name,
      hidden: false,
      rows: rows.length,
      columns,
      freeze: [rows.length > 1 ? 1 : 0, 0],
      widths: {},
      heights: {},
      merges: [],
      cut: cut || wide,
    },
    cells,
  );
}

/** Длинные коды и номера телефонов — не числа. */
const NUMBER = /^[-−+]?(\d{1,15}|\d{1,3}([\s\u00a0\u202f]\d{3})+)([.,]\d+)?\s?%?$/;

/** Math.max с сотней тысяч аргументов переполняет стек. */
function* chunked(all: number[]): Generator<number> {
  for (let i = 0; i < all.length; i += 10_000) yield Math.max(...all.slice(i, i + 10_000));
}

/** Русский Excel разделяет точкой с запятой: выбираем тот знак, которого в первых строках поровну. */
export function delimiterOf(text: string): string {
  let best = { d: ",", score: 0 };
  for (const d of [";", ",", "\t", "|"]) {
    const counts = parseCsv(text.slice(0, 20_000), d)
      .rows.slice(0, 20)
      .filter((r) => r.some(Boolean))
      .map((r) => r.length - 1);
    const least = counts.length ? Math.min(...counts.slice(0, Math.max(1, counts.length - 1))) : 0;
    const same = counts.filter((n) => n === counts[0]).length / (counts.length || 1);
    const score = least > 0 ? same * 10 + Math.min(least, 9) / 10 : 0;
    if (score > best.score) best = { d, score };
  }
  return best.d;
}

export function parseCsv(text: string, d: string): { rows: string[][]; cut: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (rows.length === MAX_ROWS) return { rows, cut: true };
    let value: string;
    if (text[i] === '"') {
      let end = i + 1;
      while (end < text.length) {
        const q = text.indexOf('"', end);
        if (q < 0) end = text.length;
        else if (text[q + 1] === '"') end = q + 2;
        else {
          end = q;
          break;
        }
      }
      value = text.slice(i + 1, end).replaceAll('""', '"');
      i = Math.min(end + 1, text.length);
      // мусор после закрывающей кавычки не теряем
      const rest = i;
      while (i < text.length && text[i] !== d && text[i] !== "\n" && text[i] !== "\r") i++;
      value += text.slice(rest, i);
    } else {
      const from = i;
      while (i < text.length && text[i] !== d && text[i] !== "\n" && text[i] !== "\r") i++;
      value = text.slice(from, i);
    }
    row.push(value);
    if (text[i] === d) {
      i++;
      if (i === text.length) row.push("");
      continue;
    }
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    i++;
    rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return { rows, cut: false };
}

// ───────────────────────── адреса, выделение, цвет ─────────────────────────

export function columnName(c: number): string {
  let out = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

export const cellName = (r: number, c: number): string => `${columnName(c)}${r + 1}`;

/** Прямоугольник от одной ячейки до другой вместе с объединёнными, которые он задел. */
export function areaOf(s: Sheet, from: { r: number; c: number }, to: { r: number; c: number }): Area {
  const a = {
    r: Math.min(from.r, to.r),
    c: Math.min(from.c, to.c),
    r2: Math.max(from.r, to.r),
    c2: Math.max(from.c, to.c),
  };
  // столбец или строка целиком: объединённые их не расширяют, как в Excel
  const whole = (from: number, to: number, count: number) => count > 1 && from === 0 && to === count - 1;
  if (whole(a.r, a.r2, s.rows) || whole(a.c, a.c2, s.columns)) return a;
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of s.merges) {
      if (!meets(a, m)) continue;
      const next = {
        r: Math.min(a.r, m.r),
        c: Math.min(a.c, m.c),
        r2: Math.max(a.r2, m.r2),
        c2: Math.max(a.c2, m.c2),
      };
      if (next.r !== a.r || next.c !== a.c || next.r2 !== a.r2 || next.c2 !== a.c2) {
        Object.assign(a, next);
        grew = true;
      }
    }
  }
  return a;
}

export const meets = (a: Area, b: Area): boolean => a.r <= b.r2 && b.r <= a.r2 && a.c <= b.c2 && b.c <= a.c2;

/** Для буфера обмена: так текст понимают Excel, Numbers и Google Таблицы. */
export function toTsv(s: Sheet, a: Area): string {
  const out: string[] = [];
  for (let r = a.r; r <= a.r2; r++) {
    const row: string[] = [];
    for (let c = a.c; c <= a.c2; c++) {
      const text = s.cells[r]?.[c]?.text ?? "";
      row.push(/[\t\n"]/.test(text) && a.r + a.c !== a.r2 + a.c2 ? `"${text.replaceAll('"', '""')}"` : text);
    }
    out.push(row.join("\t"));
  }
  return out.join("\n");
}

/** Полное содержимое ячейки: формула или значение без округления. */
export function content(cell: Cell | undefined): string {
  if (!cell) return "";
  if (cell.formula !== undefined) return cell.formula;
  // у даты без округления — непонятное число
  const dated = typeof cell.value === "number" && /\d[.:-]\d|[а-я]{3}/i.test(cell.text) && cell.look.format;
  return typeof cell.value === "number" && !dated ? general(cell.value) : cell.text;
}

const light = (hex: string) => {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const x = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string): number => {
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** Панель в светлой и тёмной теме (`--card`). */
const PAPER = { light: "FFFFFF", dark: "1A1D29" };
const HEX = /^[0-9A-F]{6}$/;

/** Цвета ячейки: свои, пока текст читается; иначе чёрный, белый или обычный цвет окна. */
export function colors(look: CellLook): { background?: string; color?: string } {
  const ink = look.ink && HEX.test(look.ink) ? look.ink : undefined;
  if (look.fill && HEX.test(look.fill)) {
    const own = ink ?? "000000";
    const best = contrast("000000", look.fill) >= contrast("FFFFFF", look.fill) ? "000000" : "FFFFFF";
    return { background: `#${look.fill}`, color: `#${contrast(own, look.fill) >= 2.5 ? own : best}` };
  }
  if (!ink) return {};
  const on = (paper: string) => (contrast(ink, paper) >= 3 ? `#${ink}` : "var(--ink)");
  return { color: `light-dark(${on(PAPER.light)}, ${on(PAPER.dark)})` };
}
