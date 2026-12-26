import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_OUTPUT_LIMIT } from "./truncate.js";
import { type RawImage, ToolError, type ToolOutcome } from "./types.js";

/**
 * Чтение документов (P4-02, D-071): Python-скрипт `python/read_document.py` в отдельном окружении.
 * Процесс запускает воркер файловых инструментов, поэтому на него действует та же песочница:
 * сети нет, запись вне рабочей папки запрещает ОС.
 */
export const DOCUMENT_TYPES = new Set([".pdf", ".docx", ".docm", ".xlsx", ".xlsm", ".pptx", ".pptm"]);
const OLD_OFFICE = new Set([".doc", ".xls", ".ppt"]);

const MAX_FILE = 100 * 1024 * 1024;
const MAX_ANSWER = 64 * 1024 * 1024;
const TIMEOUT_MS = 90_000;
/** Длинный абзац переносится, а не обрезается: в документе строка — это целый абзац. */
const WRAP = 400;
/** Страница ответа целиком влезает в лимит инструмента: иначе из середины пропал бы текст. */
export const PAGE_CHARS = DEFAULT_OUTPUT_LIMIT - 400;

/** Имя файла в окружении: из какого uv.lock оно собрано. */
export const ENV_MARK = "harness-lock.sha256";

/** Папка Python-проекта: рядом с пакетом, а в собранном приложении — рядом с бандлом. */
export function documentsProject(): string {
  for (const rel of ["../python/", "./python/"]) {
    const dir = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(join(dir, "read_document.py"))) return dir;
  }
  throw new Error("Нет скрипта чтения документов (python/read_document.py)");
}

export const envPython = (envDir: string) => join(envDir, "bin", "python");

/** Строка для bash без подстановок. */
export const shellQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/**
 * Команда `docpy` в bash (P4-04): Python с библиотеками документов и модулем `docs_kit`. Функция, а не папка
 * окружения в PATH: `python3` пользователя с его пакетами остаётся прежним.
 */
export function docpyEnv(envDir: string): Record<string, string> {
  const python = shellQuote(envPython(envDir));
  return {
    "BASH_FUNC_docpy%%":
      `() { if [ -x ${python} ]; then PYTHONPATH=${shellQuote(documentsProject())} ${python} "$@"; ` +
      `else echo 'Работа с документами не установлена. Попроси пользователя выполнить в терминале: harness docs install' >&2; return 127; fi; }`,
  };
}

/** Папка для PATH: в ней один файл `docpy`, чтобы команду находил и `which` (BUG-050). */
export const docpyBin = () => join(documentsProject(), "bin");

export const lockHash = (project = documentsProject()) =>
  createHash("sha256")
    .update(readFileSync(join(project, "uv.lock")))
    .digest("hex");

export type EnvState = "missing" | "outdated" | "ready";

export function documentsEnvState(envDir: string): EnvState {
  if (!existsSync(envPython(envDir))) return "missing";
  try {
    return readFileSync(join(envDir, ENV_MARK), "utf8").trim() === lockHash() ? "ready" : "outdated";
  } catch {
    return "outdated";
  }
}

export const isDocument = (path: string) => DOCUMENT_TYPES.has(extname(path).toLowerCase());

export const IMAGE_TYPES = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".heic",
  ".heif",
  ".webp",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
]);
export const isImage = (path: string) => IMAGE_TYPES.has(extname(path).toLowerCase());

/** Сканов за один вызов: каждый — до ~1 700 токенов, остальные — следующим вызовом по offset. */
export const MAX_IMAGES = 4;

/** Токены картинки у Qwen-VL: один на квадрат 32×32 плюс начало и конец. */
export const imageTokens = (width: number, height: number) =>
  Math.ceil(width / 32) * Math.ceil(height / 32) + 2;

interface Answer {
  text: string;
  kind: string;
  count: number | null;
  /** [строка текста с 0, страница PDF] — страницы-сканы. */
  scans: [number, number][];
}

export interface PageImage extends RawImage {
  /** Размер исходной картинки. */
  source?: [number, number];
  frames?: number;
  page?: number;
}

/** Последние прочитанные документы: чтение по частям не разбирает файл заново. */
const cache = new Map<string, Promise<{ answer: Answer; lines: string[]; scans: Map<number, number> }>>();
const CACHE_SIZE = 4;

function script<T>(envDir: string, args: string[]): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      envPython(envDir),
      ["-I", "-B", join(documentsProject(), "read_document.py"), ...args],
      { cwd: "/", timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_ANSWER, encoding: "utf8" },
      (err, stdout, stderr) => {
        let answer: T & { error?: string };
        try {
          answer = JSON.parse(stdout);
        } catch {
          const e = err as (Error & { killed?: boolean; signal?: string }) | null;
          // SIGXCPU — предел процессорного времени внутри скрипта
          const slow = e?.killed || e?.signal === "SIGXCPU" || e?.signal === "SIGKILL";
          const why = slow
            ? "Документ слишком сложный: не прочитан за отведённое время."
            : `Не удалось прочитать документ: ${(stderr || e?.message || "нет ответа").trim().slice(-300)}`;
          return reject(new ToolError(why));
        }
        if (answer.error !== undefined) return reject(new ToolError(answer.error));
        resolve(answer);
      },
    );
  });
}

/** Перенос длинных строк; сканы переезжают на новые номера строк. */
function layout(answer: Answer): { answer: Answer; lines: string[]; scans: Map<number, number> } {
  const at = new Map(answer.scans ?? []);
  const scans = new Map<number, number>();
  const lines: string[] = [];
  for (const [i, line] of answer.text.split("\n").entries()) {
    const page = at.get(i);
    if (page !== undefined) scans.set(lines.length, page);
    lines.push(...wrapLine(line));
  }
  return { answer, lines, scans };
}

export interface SourceFile {
  path: string;
  shown: string;
  size: number;
  mtimeMs: number;
}

export function checkSource(file: SourceFile, envDir: string | undefined, what: string): string {
  if (!envDir || !existsSync(envPython(envDir)))
    throw new ToolError(
      `${what} не установлено. Попроси пользователя выполнить в терминале: harness docs install`,
    );
  if (file.size > MAX_FILE)
    throw new ToolError(`Файл слишком большой: ${file.size} байт, предел ${MAX_FILE}.`);
  return envDir;
}

export const NO_VISION = "Текущая модель не видит картинок.";

/** Картинка → модель (P4-03): уменьшенная копия в rawImages, в тексте — имя и размеры. */
export async function readImage(
  file: SourceFile,
  envDir: string | undefined,
  vision: boolean,
): Promise<ToolOutcome> {
  if (!vision)
    throw new ToolError(`${NO_VISION} Скажи об этом пользователю: нужна модель с поддержкой изображений.`);
  const env = checkSource(file, envDir, "Чтение картинок");
  const { images } = await script<{ images: PageImage[] }>(env, [file.path, "--images"]);
  const im = images[0];
  if (!im) throw new ToolError("Не удалось прочитать картинку.");
  const [w, h] = im.source ?? [im.width, im.height];
  const small = w !== im.width || h !== im.height ? `, показана уменьшенной до ${im.width}×${im.height}` : "";
  const frames = (im.frames ?? 1) > 1 ? `, кадр 1 из ${im.frames}` : "";
  return {
    content: `[Картинка ${basename(file.path)}, ${w}×${h}${small}${frames}]`,
    metadata: { path: file.shown, image: { width: w, height: h } },
    rawImages: [{ data: im.data, width: im.width, height: im.height }],
  };
}

export function wrapLine(line: string, width = WRAP): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > width) {
    const at = rest.lastIndexOf(" ", width);
    const cut = at > width / 2 ? at : width;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...out, rest];
}

const UNITS: Record<string, string> = { PDF: "страниц", Excel: "листов", PowerPoint: "слайдов" };

export async function readDocument(
  file: SourceFile,
  range: { offset: number; limit: number },
  envDir: string | undefined,
  vision: boolean,
): Promise<ToolOutcome> {
  const env = checkSource(file, envDir, "Чтение документов");
  const key = `${file.path}\0${file.size}\0${file.mtimeMs}`;
  let entry = cache.get(key);
  if (!entry) {
    entry = script<Answer>(env, [file.path]).then(layout);
    cache.set(key, entry);
    // ошибку не запоминаем: окружение могли обновить
    entry.catch(() => cache.delete(key));
    for (const old of cache.keys()) {
      if (cache.size <= CACHE_SIZE) break;
      cache.delete(old);
    }
  }
  const { answer, lines, scans } = await entry;
  const total = lines.length;
  const start = range.offset;
  if (start > total) throw new ToolError(`В документе ${total} строк, offset=${start} за концом.`);
  const width = String(Math.min(total, start + range.limit - 1)).length;
  const body: string[] = [];
  const pages: number[] = [];
  let size = 0;
  for (const [i, line] of lines.slice(start - 1, start - 1 + range.limit).entries()) {
    const row = `${String(start + i).padStart(width)}\t${line}`;
    if (body.length && size + row.length > PAGE_CHARS) break;
    const page = scans.get(start - 1 + i);
    if (page !== undefined) {
      if (vision && pages.length === MAX_IMAGES) break;
      pages.push(page);
    }
    body.push(row);
    size += row.length + 1;
  }
  const end = start + body.length - 1;
  const images =
    vision && pages.length
      ? (await script<{ images: PageImage[] }>(env, [file.path, "--images", ...pages.map(String)])).images
      : [];
  const shown = !pages.length
    ? ""
    : vision
      ? `\n[Ниже картинками — страницы: ${pages.join(", ")}]`
      : `\n[Страницы ${pages.join(", ")} — сканы. ${NO_VISION}]`;
  const unit = UNITS[answer.kind];
  const head = `[${answer.kind}${unit ? `, ${unit}: ${answer.count}` : ""}, строк текста: ${total}]`;
  const more =
    end < total ? `\n… показаны строки ${start}–${end} из ${total}. Дальше: offset=${end + 1}` : "";
  return {
    content: `${head}\n${body.join("\n")}${shown}${more}`,
    metadata: {
      path: file.shown,
      lines: total,
      from: start,
      to: end,
      document: { kind: answer.kind, count: answer.count },
    },
    ...(images.length
      ? { rawImages: images.map(({ data, width, height }) => ({ data, width, height })) }
      : {}),
  };
}

export function oldOfficeHint(path: string): string | null {
  return OLD_OFFICE.has(extname(path).toLowerCase())
    ? "Старый формат Office (.doc, .xls, .ppt) не читается. Попроси пользователя пересохранить файл в .docx, .xlsx или .pptx."
    : null;
}
