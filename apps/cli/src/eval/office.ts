import { posix } from "node:path";
import { inflateRawSync } from "node:zlib";

/**
 * Чтение docx/xlsx/pptx для грейдеров набора docs (P4-01). Своё и без зависимостей: грейдер не должен
 * зависеть от библиотек, которыми файл создан или прочитан агентом.
 */

// ───────────────────────── zip и XML ─────────────────────────

const MAX_ENTRY = 50 * 1024 * 1024;

/** Файлы архива по центральному каталогу. */
export function unzip(buf: Buffer): Map<string, Buffer> {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error("не zip-архив");
  const out = new Map<string, Buffer>();
  let p = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("повреждён каталог zip");
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    if (!name.endsWith("/"))
      out.set(name, method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: MAX_ENTRY }));
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

/** Узел XML: имя и атрибуты без префикса; атрибуты связей (`r:id`) — с префиксом, рядом бывает свой `id`. */
export interface Node {
  name: string;
  attrs: Record<string, string>;
  children: Node[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#"
      ? String.fromCodePoint(/^#x/i.test(e) ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : (ENTITIES[e] ?? m),
  );
const local = (n: string) => n.slice(n.indexOf(":") + 1);

export function parseXml(src: string): Node {
  const root: Node = { name: "", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<(\/?)([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const m of src.matchAll(re)) {
    const top = stack.at(-1) as Node;
    if (m[6] !== undefined) top.text += decode(m[6]);
    else if (m[1] !== undefined) top.text += m[1];
    else if (m[3] !== undefined) {
      if (m[2]) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const a of (m[4] ?? "").matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        attrs[a[1]?.startsWith("r:") ? a[1] : local(a[1] ?? "")] = decode(a[2] ?? a[3] ?? "");
      const node: Node = { name: local(m[3]), attrs, children: [], text: "" };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    }
  }
  return root;
}

const kid = (n: Node | undefined, name: string) => n?.children.find((c) => c.name === name);
const kids = (n: Node | undefined, name: string) => n?.children.filter((c) => c.name === name) ?? [];
export function all(n: Node | undefined, name: string): Node[] {
  return (n?.children ?? []).flatMap((c) => [...(c.name === name ? [c] : []), ...all(c, name)]);
}

class Package {
  readonly files: Map<string, Buffer>;
  constructor(buf: Buffer) {
    this.files = unzip(buf);
  }
  xml(path: string): Node | undefined {
    const b = this.files.get(path);
    return b && parseXml(b.toString("utf8"));
  }
  /** Связи части: id → путь и тип. */
  rels(path: string): Map<string, { path: string; type: string }> {
    const dir = posix.dirname(path);
    const rels = this.xml(posix.join(dir, "_rels", `${posix.basename(path)}.rels`));
    return new Map(
      all(rels, "Relationship").map((r) => {
        const target = r.attrs.Target ?? "";
        const full = target.startsWith("/") ? target.slice(1) : posix.join(dir === "." ? "" : dir, target);
        return [r.attrs.Id ?? "", { path: full, type: (r.attrs.Type ?? "").split("/").pop() ?? "" }];
      }),
    );
  }
  /** Главная часть документа по `_rels/.rels`. */
  main(): string {
    for (const r of this.rels("").values()) if (r.type === "officeDocument") return r.path;
    throw new Error("в файле нет главной части документа");
  }
}

const clean = (s: string) => s.replace(/[\u00a0\s]+/g, " ").trim();

// ───────────────────────── docx ─────────────────────────

export interface DocxBlock {
  /** Имя стиля в нижнем регистре (`heading 1`, `normal`) или `table`. */
  style: string;
  /** Текст; жирное — в `**…**`. Строка таблицы — ячейки через ` | `, строки — через `\n`. */
  text: string;
}

const isOn = (n: Node | undefined) => n !== undefined && !["0", "false", "off"].includes(n.attrs.val ?? "1");

export function readDocx(buf: Buffer): DocxBlock[] {
  const pkg = new Package(buf);
  const path = pkg.main();
  const doc = pkg.xml(path);
  const styles = [...pkg.rels(path).values()].find((r) => r.type === "styles");
  const names = new Map(
    all(styles && pkg.xml(styles.path), "style").map((s) => [
      s.attrs.styleId ?? "",
      (kid(s, "name")?.attrs.val ?? "").toLowerCase(),
    ]),
  );
  const runText = (r: Node): string =>
    r.children
      .map((c) => (c.name === "t" ? c.text : c.name === "tab" || c.name === "br" ? " " : ""))
      .join("");
  const runs = (n: Node): { text: string; bold: boolean }[] =>
    n.children.flatMap((c) => {
      if (c.name === "r") return [{ text: runText(c), bold: isOn(kid(kid(c, "rPr"), "b")) }];
      return c.name === "del" || c.name === "pPr" ? [] : runs(c);
    });
  const paragraph = (p: Node, marks = true): string => {
    let out = "";
    let bold = false;
    // соседние куски с одним начертанием — одно целое: библиотеки режут текст по-разному
    for (const r of runs(p).filter((x) => x.text)) {
      if (marks && r.bold !== bold && r.text.trim()) {
        out += "**";
        bold = r.bold;
      }
      out += r.text;
    }
    return clean(bold ? `${out}**` : out);
  };
  const blocks = (n: Node | undefined): DocxBlock[] =>
    (n?.children ?? []).flatMap((c): DocxBlock[] => {
      if (c.name === "p") {
        const id = kid(kid(c, "pPr"), "pStyle")?.attrs.val;
        const text = paragraph(c);
        return text ? [{ style: id ? (names.get(id) ?? id.toLowerCase()) : "normal", text }] : [];
      }
      if (c.name === "tbl") {
        const rows = kids(c, "tr").map((r) =>
          kids(r, "tc")
            .map((cell) =>
              all(cell, "p")
                .map((p) => paragraph(p, false))
                .filter(Boolean)
                .join(" "),
            )
            .join(" | "),
        );
        return [{ style: "table", text: rows.join("\n") }];
      }
      return c.name === "sdt" || c.name === "sdtContent" ? blocks(c) : [];
    });
  // колонтитулы — после текста: замена в документе должна дойти и до них
  const parts = [...pkg.rels(path).values()].filter((r) => r.type === "header" || r.type === "footer");
  parts.sort((a, b) => (a.path < b.path ? -1 : 1));
  return [
    ...blocks(kid(kid(doc, "document"), "body")),
    ...parts.flatMap((r) => blocks(pkg.xml(r.path)?.children.at(-1)).map((b) => ({ ...b, style: r.type }))),
  ];
}

export const isHeading = (b: DocxBlock) => /^(heading|title|заголовок|название)/.test(b.style);

// ───────────────────────── pptx ─────────────────────────

export interface Slide {
  title: string;
  /** Абзацы и ячейки таблиц слайда, кроме заголовка. */
  body: string[];
  notes: string;
  pictures: number;
}

export function readPptx(buf: Buffer): Slide[] {
  const pkg = new Package(buf);
  const path = pkg.main();
  const rels = pkg.rels(path);
  const paras = (n: Node) =>
    all(n, "p")
      .map((p) =>
        clean(
          all(p, "t")
            .map((t) => t.text)
            .join(""),
        ),
      )
      .filter(Boolean);
  const kind = (sp: Node) => all(sp, "ph")[0]?.attrs.type;
  return all(pkg.xml(path), "sldId").map((s) => {
    const slidePath = rels.get(s.attrs["r:id"] ?? "")?.path ?? "";
    const slide = pkg.xml(slidePath);
    const shapes = all(slide, "sp");
    const isTitle = (sp: Node) => ["title", "ctrTitle"].includes(kind(sp) ?? "");
    const notes = [...pkg.rels(slidePath).values()].find((r) => r.type === "notesSlide");
    return {
      title: shapes.filter(isTitle).flatMap(paras).join(" "),
      body: [...shapes.filter((sp) => !isTitle(sp)).flatMap(paras), ...all(slide, "tc").flatMap(paras)],
      notes: notes
        ? all(pkg.xml(notes.path), "sp")
            .filter((sp) => kind(sp) === "body")
            .flatMap(paras)
            .join("\n")
        : "",
      pictures: all(slide, "pic").length,
    };
  });
}

// ───────────────────────── xlsx ─────────────────────────

export type Value = string | number | boolean | null;

export interface Cell {
  value: Value;
  formula?: string;
  format: string;
}

export interface Sheet {
  name: string;
  hidden: boolean;
  cells: Map<string, Cell>;
}

const BUILTIN_FORMATS: Record<string, string> = {
  "0": "General",
  "1": "0",
  "2": "0.00",
  "3": "#,##0",
  "4": "#,##0.00",
  "9": "0%",
  "10": "0.00%",
  "14": "mm-dd-yy",
};

export function readXlsx(buf: Buffer): Sheet[] {
  const pkg = new Package(buf);
  const path = pkg.main();
  const rels = pkg.rels(path);
  const part = (type: string) => {
    const r = [...rels.values()].find((x) => x.type === type);
    return r && pkg.xml(r.path);
  };
  const text = (n: Node) =>
    all(n, "t")
      .map((t) => t.text)
      .join("");
  const strings = all(part("sharedStrings"), "si").map(text);
  const styles = part("styles");
  const custom = new Map(
    all(styles, "numFmt").map((f) => [f.attrs.numFmtId ?? "", f.attrs.formatCode ?? ""]),
  );
  const formats = kids(all(styles, "cellXfs")[0], "xf").map((x) => {
    const id = x.attrs.numFmtId ?? "0";
    return custom.get(id) ?? BUILTIN_FORMATS[id] ?? `#${id}`;
  });
  const sheets = all(pkg.xml(path), "sheet").map((s): Sheet => {
    const cells = new Map<string, Cell>();
    for (const c of all(pkg.xml(rels.get(s.attrs["r:id"] ?? "")?.path ?? ""), "c")) {
      const v = kid(c, "v")?.text;
      const f = kid(c, "f")?.text;
      let value: Value = null;
      if (c.attrs.t === "inlineStr") value = text(c);
      else if (v !== undefined && v !== "")
        value =
          c.attrs.t === "s"
            ? (strings[Number(v)] ?? "")
            : c.attrs.t === "b"
              ? v === "1"
              : c.attrs.t === "str" || c.attrs.t === "e"
                ? v
                : Number(v);
      const format = formats[Number(c.attrs.s ?? 0)] ?? "General";
      cells.set(c.attrs.r ?? "", { value, format, ...(f ? { formula: f } : {}) });
    }
    return { name: s.attrs.name ?? "", hidden: (s.attrs.state ?? "visible") !== "visible", cells };
  });
  // Кэш значений формул бывает пустым (openpyxl) или устаревшим: считаем сами, что умеем
  const calc = new Calculator(sheets);
  for (const s of sheets)
    for (const [ref, c] of s.cells)
      if (c.formula) {
        const v = calc.tryCell(s.name, ref);
        if (v !== undefined) c.value = v;
      }
  return sheets;
}

const colNumber = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
export function colName(n: number): string {
  return n > 0 ? colName(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)) : "";
}

type Arg = Value | Value[];
const flat = (args: Arg[]): Value[] => args.flat() as Value[];
const nums = (args: Arg[]): number[] => flat(args).filter((v): v is number => typeof v === "number");
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const list = (a: Arg | undefined): Value[] => (Array.isArray(a) ? a : [a ?? null]);

function criterion(c: Value): (v: Value) => boolean {
  const m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(String(c ?? ""));
  const op = m?.[1] ?? "=";
  const raw = m?.[2] ?? "";
  const n = raw.trim() === "" ? Number.NaN : Number(raw);
  return (v) => {
    if (op === "=" || op === "<>") {
      const same = Number.isNaN(n)
        ? String(v ?? "").toLowerCase() === raw.toLowerCase()
        : v !== null && v !== "" && Number(v) === n;
      return same === (op === "=");
    }
    if (typeof v !== "number") return false;
    return op === "<" ? v < n : op === ">" ? v > n : op === "<=" ? v <= n : v >= n;
  };
}

/** Строки, где выполнены все пары «диапазон, условие». */
function matching(args: Arg[], length: number): boolean[] {
  const pairs: [Value[], (v: Value) => boolean][] = [];
  for (let i = 0; i + 1 < args.length; i += 2)
    pairs.push([list(args[i]), criterion(list(args[i + 1])[0] ?? null)]);
  return Array.from({ length }, (_, i) => pairs.every(([r, ok]) => ok(r[i] ?? null)));
}

const pick = (values: Value[], on: boolean[]) =>
  values.filter((v, i): v is number => Boolean(on[i]) && typeof v === "number");
const avg = (a: number[]) => {
  if (!a.length) throw new Error("#DIV/0!");
  return sum(a) / a.length;
};

const FUNCTIONS: Record<string, (a: Arg[]) => Value> = {
  SUM: (a) => sum(nums(a)),
  AVERAGE: (a) => avg(nums(a)),
  MIN: (a) => Math.min(...nums(a)),
  MAX: (a) => Math.max(...nums(a)),
  COUNT: (a) => nums(a).length,
  COUNTA: (a) => flat(a).filter((v) => v !== null).length,
  ABS: (a) => Math.abs(Number(list(a[0])[0])),
  ROUND: (a) => {
    const k = 10 ** Number(a[1] ?? 0);
    return Math.round(Number(list(a[0])[0]) * k + 1e-9) / k;
  },
  IF: (a) => list(list(a[0])[0] ? a[1] : (a[2] ?? false))[0] ?? null,
  IFERROR: (a) => list(a[0])[0] ?? null,
  SUMPRODUCT: (a) =>
    sum(list(a[0]).map((_, i) => a.reduce<number>((p, col) => p * (Number(list(col)[i]) || 0), 1))),
  COUNTIF: (a) => matching(a.slice(0, 2), list(a[0]).length).filter(Boolean).length,
  COUNTIFS: (a) => matching(a, list(a[0]).length).filter(Boolean).length,
  SUMIF: (a) => sum(pick(list(a[2] ?? a[0]), matching(a.slice(0, 2), list(a[0]).length))),
  AVERAGEIF: (a) => avg(pick(list(a[2] ?? a[0]), matching(a.slice(0, 2), list(a[0]).length))),
  SUMIFS: (a) => sum(pick(list(a[0]), matching(a.slice(1), list(a[0]).length))),
};

const TOKEN =
  /\s*(?:(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|"((?:[^"]|"")*)"|((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?(?![\p{L}\p{N}_(])|((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?\$?([A-Z]{1,3}):\$?([A-Z]{1,3})(?![\p{L}\p{N}_(])|([A-Z][A-Z0-9.]*)(?=\()|(TRUE|FALSE)|(<=|>=|<>|[-+*/^&=<>(),%]))/uy;

/** Небольшой вычислитель формул: ссылки, арифметика, сравнения и функции из FUNCTIONS. */
class Calculator {
  private readonly busy = new Set<string>();
  private readonly sheets: Sheet[];
  constructor(sheets: Sheet[]) {
    this.sheets = sheets;
  }

  /** undefined — формулу не умеем, остаётся значение из файла. */
  tryCell(sheet: string, ref: string): Value | undefined {
    try {
      return this.cell(sheet, ref);
    } catch {
      return undefined;
    }
  }

  private cell(sheet: string, ref: string): Value {
    const s = this.sheets.find((x) => x.name.toLowerCase() === sheet.toLowerCase());
    if (!s) throw new Error(`нет листа ${sheet}`);
    const c = s.cells.get(ref);
    if (!c?.formula) return c?.value ?? null;
    const key = `${s.name}!${ref}`;
    if (this.busy.has(key)) throw new Error("циклическая ссылка");
    this.busy.add(key);
    try {
      return this.evaluate(c.formula, s.name);
    } finally {
      this.busy.delete(key);
    }
  }

  private evaluate(formula: string, sheet: string): Value {
    const tokens: RegExpExecArray[] = [];
    TOKEN.lastIndex = 0;
    const src = formula.replace(/^=/, "").trim();
    while (TOKEN.lastIndex < src.length) {
      const m = TOKEN.exec(src);
      if (!m) throw new Error("непонятная формула");
      tokens.push(m);
    }
    let i = 0;
    const op = (...ops: string[]) => {
      const t = tokens[i]?.[13];
      if (t === undefined || !ops.includes(t)) return undefined;
      i++;
      return t;
    };
    const scalar = (a: Arg): Value => {
      if (!Array.isArray(a)) return a;
      if (a.length === 1) return a[0] ?? null;
      throw new Error("диапазон вместо значения");
    };
    const num = (a: Arg): number => {
      const n = Number(scalar(a) ?? 0);
      if (Number.isNaN(n)) throw new Error("#VALUE!");
      return n;
    };
    const binary = (next: () => Arg, ops: string[], fn: (o: string, a: Arg, b: Arg) => Value) => (): Arg => {
      let left = next();
      for (let o = op(...ops); o; o = op(...ops)) left = fn(o, left, next());
      return left;
    };
    const primary = (): Arg => {
      if (op("-")) return -num(primary());
      if (op("+")) return primary();
      const t = tokens[i++];
      if (!t) throw new Error("формула оборвана");
      let v: Arg;
      if (t[1] !== undefined) v = Number(t[1]);
      else if (t[2] !== undefined) v = t[2].replace(/""/g, '"');
      else if (t[4] !== undefined) v = this.range(t[3], sheet, t[4], Number(t[5]), t[6], Number(t[7]));
      else if (t[9] !== undefined) v = this.column(t[8], sheet, t[9], t[10] ?? t[9]);
      else if (t[11] !== undefined) {
        const f = FUNCTIONS[t[11]];
        if (!f || !op("(")) throw new Error(`функция ${t[11]}`);
        const args: Arg[] = [];
        if (!op(")")) {
          do args.push(compare());
          while (op(","));
          if (!op(")")) throw new Error("нет скобки");
        }
        v = f(args);
      } else if (t[12] !== undefined) v = t[12] === "TRUE";
      else if (t[13] === "(") {
        v = compare();
        if (!op(")")) throw new Error("нет скобки");
      } else throw new Error("непонятная формула");
      while (op("%")) v = num(v) / 100;
      return v;
    };
    const power = binary(primary, ["^"], (_, a, b) => num(a) ** num(b));
    const product = binary(power, ["*", "/"], (o, a, b) => {
      if (o === "/" && num(b) === 0) throw new Error("#DIV/0!");
      return o === "*" ? num(a) * num(b) : num(a) / num(b);
    });
    const sums = binary(product, ["+", "-"], (o, a, b) => (o === "+" ? num(a) + num(b) : num(a) - num(b)));
    const concat = binary(sums, ["&"], (_, a, b) => `${scalar(a) ?? ""}${scalar(b) ?? ""}`);
    const compare = binary(concat, ["<=", ">=", "<>", "=", "<", ">"], (o, a, b) => {
      const [x, y] = [scalar(a), scalar(b)];
      if (o === "=" || o === "<>") return (x === y) === (o === "=");
      const [l, r] = [x ?? 0, y ?? 0];
      return o === "<" ? l < r : o === ">" ? l > r : o === "<=" ? l <= r : l >= r;
    });
    const v = scalar(compare());
    if (i < tokens.length) throw new Error("лишнее в формуле");
    return v;
  }

  private sheetName(prefix: string | undefined, current: string): string {
    if (!prefix) return current;
    const n = prefix.slice(0, -1);
    return n.startsWith("'") ? n.slice(1, -1).replace(/''/g, "'") : n;
  }

  private range(
    prefix: string | undefined,
    current: string,
    c1: string,
    r1: number,
    c2: string | undefined,
    r2: number,
  ): Arg {
    const sheet = this.sheetName(prefix, current);
    if (!c2) return this.cell(sheet, `${c1}${r1}`);
    const out: Value[] = [];
    for (let r = r1; r <= Math.min(r2, 100_000); r++)
      for (let c = colNumber(c1); c <= colNumber(c2); c++) out.push(this.cell(sheet, `${colName(c)}${r}`));
    return out;
  }

  /** Столбцы целиком (`B:B`) — до последней занятой строки листа. */
  private column(prefix: string | undefined, current: string, c1: string, c2: string): Arg {
    const name = this.sheetName(prefix, current);
    const s = this.sheets.find((x) => x.name.toLowerCase() === name.toLowerCase());
    const last = Math.max(1, ...[...(s?.cells.keys() ?? [])].map((r) => Number(r.replace(/\D/g, ""))));
    return this.range(prefix, current, c1, 1, c2, last);
  }
}

/** Прямоугольник значений от A1: пустые хвосты строк и пустые строки в конце убраны. */
export function sheetRows(s: Sheet): Value[][] {
  const rows: Value[][] = [];
  for (const [ref, c] of s.cells) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m || c.value === null || c.value === "") continue;
    const r = Number(m[2]) - 1;
    while (rows.length <= r) rows.push([]);
    const row = rows[r] as Value[];
    const col = colNumber(m[1] ?? "A") - 1;
    while (row.length < col) row.push(null);
    row[col] = c.value;
  }
  return rows;
}

// ───────────────────────── распознавание речи ─────────────────────────

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, "е")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Доля ошибок по словам: (замены + пропуски + вставки) / слов в эталоне. */
export function wordErrorRate(actual: string, expected: string): number {
  const a = words(actual);
  const e = words(expected);
  let row = Array.from({ length: a.length + 1 }, (_, i) => i);
  e.forEach((w, i) => {
    const next = [i + 1];
    a.forEach((x, j) => {
      next.push(Math.min((row[j + 1] ?? 0) + 1, (next[j] ?? 0) + 1, (row[j] ?? 0) + (x === w ? 0 : 1)));
    });
    row = next;
  });
  return (row[a.length] ?? 0) / Math.max(1, e.length);
}
