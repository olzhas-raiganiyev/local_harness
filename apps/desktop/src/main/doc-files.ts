import { createReadStream } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { Readable } from "node:stream";

/**
 * Файлы для вкладок с документами (U-04, D-092): что умеем показать, откуда можно открыть и что отдаём
 * странице. Без Electron, чтобы проверять тестами.
 */
export type DocKind = "pdf" | "html" | "image" | "markdown" | "text" | "audio" | "video";

const KINDS: Record<DocKind, string> = {
  pdf: "pdf",
  html: "html htm",
  image: "png jpg jpeg gif webp bmp svg avif ico heic heif tif tiff",
  markdown: "md markdown",
  audio: "mp3 m4a wav aac flac ogg opus",
  video: "mp4 mov m4v webm",
  text:
    "txt log json jsonl yaml yml toml ini xml css scss js mjs cjs jsx ts tsx py rb go rs java kt swift c h cc cpp hpp " +
    "cs php sh bash zsh sql graphql vue svelte diff patch tex srt vtt",
};
const KIND_OF = new Map(
  Object.entries(KINDS).flatMap(([kind, all]) => all.split(" ").map((e) => [e, kind as DocKind] as const)),
);
const ext = (path: string) => extname(path).slice(1).toLowerCase();

/** Чем показываем; не умеем — undefined, такой файл открывает системный просмотр. */
export const docKind = (path: string): DocKind | undefined => KIND_OF.get(ext(path));

/** Документы Office: сначала их переводит демон (U-05). Word и PowerPoint станут PDF, Excel — таблицей. */
export type OfficeKind = "office" | "table";
const OFFICE = /^(docx?|docm|dotx|rtf|odt|pptx?|pptm|ppsx?|potx|odp)$/;
const TABLE = /^(xlsx?|xlsm|xltx|ods|csv|tsv)$/;
export const officeKind = (path: string): OfficeKind | undefined =>
  OFFICE.test(ext(path)) ? "office" : TABLE.test(ext(path)) ? "table" : undefined;

/** Таблица обычным текстом: её разбирает само окно. */
export const isTextTable = (path: string): boolean => /^(csv|tsv)$/.test(ext(path));

/** Chromium эти картинки не рисует: отдаём их через macOS. */
export const needsConversion = (path: string): boolean => /^(heic|heif|tiff?)$/.test(ext(path));

/** Программы и сценарии «открыть в программе» запустило бы, поэтому для кода есть только Finder. */
export const canOpenOutside = (path: string): boolean =>
  officeKind(path) !== undefined ||
  !["text", undefined].includes(docKind(path)) ||
  /^(txt|log|json|xml)$/.test(ext(path));

/** Где лежит документ. `alone` — соседних файлов странице не даём: это «Загрузки» или папка вложений. */
export interface DocPlace {
  file: string;
  root: string;
  alone: boolean;
}

export interface Allowed {
  /** Папка чата: странице доступны файлы рядом с ней. */
  folder?: string | undefined;
  /** Папки самого приложения (вложения, картинки): только сам файл. */
  own: string[];
  /** Человек сам выбрал или перетащил этот файл. */
  picked: ReadonlySet<string>;
}

const within = (path: string, root: string) => path.startsWith(root.endsWith(sep) ? root : root + sep);

/** Файл из разрешённого места или null. Ссылки раскрываем до проверки: `отчёт.txt` может вести в `~/.ssh`. */
export async function findDoc(path: unknown, allowed: Allowed): Promise<DocPlace | null> {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) return null;
  const file = await realpath(path).catch(() => null);
  if (!file || !(await isFile(file))) return null;
  const alone = { file, root: dirname(file), alone: true };
  if (allowed.folder) {
    const root = await realpath(allowed.folder).catch(() => null);
    if (root && within(file, root)) return { file, root, alone: false };
  }
  for (const dir of allowed.own) {
    const root = await realpath(dir).catch(() => null);
    if (root && within(file, root)) return alone;
  }
  return allowed.picked.has(path) ? alone : null;
}

/** Адрес документа внутри его места: `/папка/отчёт.html`. */
export const docPath = (p: DocPlace): string =>
  `/${relative(p.root, p.file).split(sep).map(encodeURIComponent).join("/")}`;

/** Что страница просит по этому адресу; скрытые файлы и всё за пределами её места — null. */
export async function findResource(p: DocPlace, pathname: string): Promise<string | null> {
  let parts: string[];
  try {
    parts = decodeURIComponent(pathname).split("/").filter(Boolean);
  } catch {
    return null;
  }
  const wanted = join(p.root, ...parts);
  if (wanted === p.file) return p.file;
  if (p.alone || pathname.includes("\0") || parts.some((s) => s.startsWith("."))) return null;
  const file = await realpath(wanted).catch(() => null);
  if (!file || !within(file, p.root) || !(await isFile(file))) return null;
  // ссылка могла привести в скрытую папку
  return relative(p.root, file)
    .split(sep)
    .some((s) => s.startsWith("."))
    ? null
    : file;
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() ?? false;
}

const TYPES: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  svg: "image/svg+xml",
  xml: "text/xml",
  txt: "text/plain",
  md: "text/plain",
  csv: "text/csv",
  vtt: "text/vtt",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  aac: "audio/aac",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/mp4",
  webm: "video/webm",
};
export function mimeType(path: string): string {
  const type = TYPES[ext(path)] ?? "application/octet-stream";
  return /^text\/|json|xml/.test(type) ? `${type}; charset=utf-8` : type;
}

/** Часть файла для перемотки; null — отдать целиком, "bad" — такой части нет. */
export function byteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | null | "bad" {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? "bad" : { start, end };
}

export async function serveFile(file: string, range: string | null, headers: Record<string, string> = {}) {
  const { size } = await stat(file);
  const part = byteRange(range, size);
  const all = {
    "content-type": mimeType(file),
    "x-content-type-options": "nosniff",
    "x-dns-prefetch-control": "off",
    "cache-control": "no-store",
    "accept-ranges": "bytes",
    ...headers,
  };
  if (part === "bad")
    return new Response(null, { status: 416, headers: { ...all, "content-range": `bytes */${size}` } });
  const { start, end } = part ?? { start: 0, end: size - 1 };
  const body = size ? (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream) : null;
  return new Response(body, {
    status: part ? 206 : 200,
    headers: {
      ...all,
      "content-length": String(size ? end - start + 1 : 0),
      ...(part ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    },
  });
}

export const TEXT_LIMIT = 1024 ** 2;
/** Таблицу смотрят целиком: окно рисует только видимые строки. */
export const TABLE_LIMIT = 16 * 1024 ** 2;

export interface DocText {
  text: string;
  /** Показано только начало. */
  cut: boolean;
}

/** Текст файла; двоичный — null. Не UTF-8 — значит, старая русская кодировка Windows. */
export async function readText(file: string, limit = TEXT_LIMIT): Promise<DocText | null> {
  const f = await open(file);
  try {
    const { size } = await f.stat();
    const { bytesRead, buffer } = await f.read(Buffer.alloc(Math.min(size, limit)), 0, null, 0);
    const bytes = buffer.subarray(0, bytesRead);
    const cut = size > bytesRead;
    // так Excel сохраняет «Текст Юникод»
    if (bytes[0] === 0xff && bytes[1] === 0xfe)
      return { text: new TextDecoder("utf-16le").decode(bytes, { stream: cut }), cut };
    if (bytes.includes(0)) return null;
    try {
      // stream: обрезанная посередине буква в конце — не повод считать кодировку другой
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut }), cut };
    } catch {
      return { text: new TextDecoder("windows-1251").decode(bytes), cut };
    }
  } finally {
    await f.close();
  }
}

export const docName = (p: DocPlace): string => basename(p.file);
