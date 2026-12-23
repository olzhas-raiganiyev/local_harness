import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_OUTPUT_LIMIT } from "./truncate.js";
import { ToolError, type ToolOutcome } from "./types.js";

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
const PAGE_CHARS = DEFAULT_OUTPUT_LIMIT - 400;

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

interface Answer {
  text: string;
  kind: string;
  count: number | null;
}

/** Последние прочитанные документы: чтение по частям не разбирает файл заново. */
const cache = new Map<string, Promise<{ answer: Answer; lines: string[] }>>();
const CACHE_SIZE = 4;

function convert(path: string, envDir: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    execFile(
      envPython(envDir),
      ["-I", "-B", join(documentsProject(), "read_document.py"), path],
      { cwd: "/", timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_ANSWER, encoding: "utf8" },
      (err, stdout, stderr) => {
        let answer: Partial<Answer> & { error?: string };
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
        resolve({ text: answer.text ?? "", kind: answer.kind ?? "", count: answer.count ?? null });
      },
    );
  });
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
  file: { path: string; shown: string; size: number; mtimeMs: number },
  range: { offset: number; limit: number },
  envDir: string | undefined,
): Promise<ToolOutcome> {
  if (!envDir || !existsSync(envPython(envDir)))
    throw new ToolError(
      "Чтение документов не установлено. Попроси пользователя выполнить в терминале: harness docs install",
    );
  if (file.size > MAX_FILE)
    throw new ToolError(`Документ слишком большой: ${file.size} байт, предел ${MAX_FILE}.`);
  const key = `${file.path}\0${file.size}\0${file.mtimeMs}`;
  let entry = cache.get(key);
  if (!entry) {
    entry = convert(file.path, envDir).then((answer) => ({
      answer,
      lines: answer.text.split("\n").flatMap((l) => wrapLine(l)),
    }));
    cache.set(key, entry);
    // ошибку не запоминаем: окружение могли обновить
    entry.catch(() => cache.delete(key));
    for (const old of cache.keys()) {
      if (cache.size <= CACHE_SIZE) break;
      cache.delete(old);
    }
  }
  const { answer, lines } = await entry;
  const total = lines.length;
  const start = range.offset;
  if (start > total) throw new ToolError(`В документе ${total} строк, offset=${start} за концом.`);
  const width = String(Math.min(total, start + range.limit - 1)).length;
  const body: string[] = [];
  let size = 0;
  for (const [i, line] of lines.slice(start - 1, start - 1 + range.limit).entries()) {
    const row = `${String(start + i).padStart(width)}\t${line}`;
    if (body.length && size + row.length > PAGE_CHARS) break;
    body.push(row);
    size += row.length + 1;
  }
  const end = start + body.length - 1;
  const unit = UNITS[answer.kind];
  const head = `[${answer.kind}${unit ? `, ${unit}: ${answer.count}` : ""}, строк текста: ${total}]`;
  const more =
    end < total ? `\n… показаны строки ${start}–${end} из ${total}. Дальше: offset=${end + 1}` : "";
  return {
    content: `${head}\n${body.join("\n")}${more}`,
    metadata: {
      path: file.shown,
      lines: total,
      from: start,
      to: end,
      document: { kind: answer.kind, count: answer.count },
    },
  };
}

export function oldOfficeHint(path: string): string | null {
  return OLD_OFFICE.has(extname(path).toLowerCase())
    ? "Старый формат Office (.doc, .xls, .ppt) не читается. Попроси пользователя пересохранить файл в .docx, .xlsx или .pptx."
    : null;
}
