import type { FrameRead, Line } from "./read-page.js";

/** Прочитанный фрейм: туда же пойдут действия (P5-05). Новые номера в нём — `first`…`next - 1`. */
export interface FrameAt {
  session?: string;
  context: number;
  first: number;
  next: number;
  refs?: number[];
  /** Страница, на которой стоит фрейм, и его номер там; у самой страницы нет. */
  parent?: FrameAt;
  index?: number;
}

export interface Snapshot {
  url: string;
  title: string;
  lines: string[];
  /** Меню, шапка, подвал и боковые колонки — только при чтении (`reading`). */
  side: string[];
  frames: FrameAt[];
  /** Пропущено кусков текста, которых не видит человек. */
  hidden: number;
  busy: boolean;
  cut: boolean;
  /** Не страница, а файл, который Chromium показал сам: его тип. */
  file?: string;
}

/** Фрейм со вложенными: `inside[k]` — содержимое строки `{ frame: k }`. */
export interface FrameTree {
  read: FrameRead;
  at: FrameAt;
  inside: Map<number, FrameTree>;
}

const LONG = 1_000;

/** Очень длинная строка режется по словам: часть страницы не должна зависеть от одной строки. */
function wrap(line: string): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > LONG) {
    const at = rest.lastIndexOf(" ", LONG);
    const cut = at > LONG / 2 ? at : LONG;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out;
}

function host(url: string): string {
  return URL.parse(url)?.host ?? "";
}

/** Строки страницы с фреймами на своих местах; содержимое меню складывается в `side`. */
function lay(t: FrameTree, side: string[], lines: Line[] = t.read.lines): string[] {
  return lines.flatMap((l: Line) => {
    if (typeof l === "string") return wrap(l);
    if ("side" in l) {
      side.push(...lay(t, side, l.side));
      return [];
    }
    const child = t.inside.get(l.frame);
    if (!child) return [];
    const from = host(child.read.url);
    const name = [l.name && `"${l.name}"`, from && from !== host(t.read.url) ? `(${from})` : ""].filter(
      Boolean,
    );
    const body = lay(child, side);
    return body.length ? [`${["iframe", ...name].join(" ")}:`, ...body.map((x) => `  ${x}`)] : [];
  });
}

/** Номера фреймов в строках страницы, в том числе внутри меню. */
export const framesIn = (lines: Line[]): number[] =>
  lines.flatMap((l) => (typeof l === "string" ? [] : "side" in l ? framesIn(l.side) : [l.frame]));

export function assemble(t: FrameTree): Snapshot {
  const all: FrameTree[] = [];
  const visit = (x: FrameTree) => {
    all.push(x);
    for (const c of x.inside.values()) visit(c);
  };
  visit(t);
  const side: string[] = [];
  const lines = lay(t, side);
  return {
    url: t.read.url,
    title: t.read.title,
    lines,
    side,
    frames: all.map((x) => x.at),
    hidden: all.reduce((n, x) => n + x.read.hidden, 0),
    busy: all.some((x) => x.read.busy),
    cut: all.some((x) => x.read.cut),
    ...(t.read.type && !/html|xml|^text\/|json/i.test(t.read.type) ? { file: t.read.type } : {}),
  };
}

export interface Part {
  text: string;
  /** Номера строк, с 1; пустая страница — 0. */
  from: number;
  to: number;
  total: number;
}

/** Около 3 тыс. токенов: столько страницы модель видит за раз. */
export const PART_CHARS = 8_000;

/** Кусок снимка, начиная со строки `from`; строки не рвутся. */
export function part(s: Pick<Snapshot, "lines">, from = 1, limit = PART_CHARS): Part {
  const total = s.lines.length;
  const start = Math.min(Math.max(1, Math.trunc(from) || 1), Math.max(1, total));
  let end = start - 1;
  let size = 0;
  while (end < total) {
    const len = (s.lines[end] ?? "").length + 1;
    if (size + len > limit && end >= start) break;
    size += len;
    end++;
  }
  return { text: s.lines.slice(start - 1, end).join("\n"), from: total ? start : 0, to: end, total };
}
