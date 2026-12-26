import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { documentsProject, envPython, PAGE_CHARS, shellQuote, wrapLine } from "./documents.js";
import { runCommand } from "./exec.js";
import type { Sandbox } from "./sandbox.js";
import { agentTemp } from "./temp.js";
import { ToolError, type ToolOutcome } from "./types.js";
import { readAnswer } from "./view.js";
import type { Workspace } from "./workspace.js";

/**
 * Звук для read_file (P4-05, D-074): ffmpeg и Whisper в одном процессе на запись, в песочнице без сети.
 * Расшифровка хранится по хэшу содержимого: чтение по частям и повтор не распознают запись заново.
 */
export const AUDIO_TYPES = new Set([
  ".mp3",
  ".m4a",
  ".wav",
  ".aac",
  ".flac",
  ".ogg",
  ".oga",
  ".opus",
  ".aif",
  ".aiff",
  ".caf",
  ".wma",
  ".amr",
]);
export const isAudio = (path: string) => AUDIO_TYPES.has(extname(path).toLowerCase());

/** Меняется модель или разбор — меняется и ключ: старые расшифровки не подойдут. */
const VERSION = "whisper-large-v3-turbo-2";
const MAX_FILE = 4 * 1024 ** 3;
const TIMEOUT_MS = 3_600_000;
/** Короткие фразы собираем в строку примерно такой длины: меньше меток — меньше токенов. */
const LINE_CHARS = 160;

const FFMPEG_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
export const findFfmpeg = (): string | null =>
  FFMPEG_DIRS.map((d) => join(d, "ffmpeg")).find((p) => existsSync(p)) ?? null;

/** Папка модели; null — расшифровка не установлена (`harness docs install --audio`). */
export function whisperModel(envDir: string): string | null {
  try {
    const { model } = JSON.parse(readFileSync(join(envDir, "whisper.json"), "utf8")) as { model: string };
    return existsSync(join(model, "weights.safetensors")) ? model : null;
  } catch {
    return null;
  }
}

/** Что читать ради модели: веса в кэше Hugging Face — ссылка на файл в общей папке, открываем только его. */
export const modelFiles = (model: string): string[] => [
  model,
  ...["config.json", "weights.safetensors"].map((f) => realpathSync(join(model, f))),
];

export interface Transcript {
  duration: number;
  language: string | null;
  /** [секунда начала, текст]. */
  segments: [number, string][];
}

export interface AudioOptions {
  ws: Workspace;
  sandbox: Sandbox;
  signal: AbortSignal;
  threadId: string;
  onOutput: (chunk: string) => void;
  documentsEnv?: string;
  /** false — модель не видит картинок: у видео остаётся только звук. */
  vision?: boolean;
  /** Где хранить расшифровки. */
  dir: string;
}

export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, "0");
  const tail = `${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${tail}` : tail;
}

/** Фразы → строки с временем начала; строка кончается вместе с предложением или на длинной паузе. */
export function transcriptLines(segments: [number, string][]): string[] {
  const out: string[] = [];
  let at = 0;
  let line = "";
  let last = 0;
  const flush = () => {
    if (line) out.push(...wrapLine(`[${clock(at)}] ${line}`));
    line = "";
  };
  for (const [start, text] of segments) {
    if (line && (start - last > 20 || (line.length + text.length > LINE_CHARS && /[.!?…]["»)]?$/.test(line))))
      flush();
    if (!line) at = start;
    line = line ? `${line} ${text}` : text;
    last = start;
  }
  flush();
  return out;
}

/** Путь в рабочей папке и ключ хранения — хэш содержимого. */
export async function mediaFile(raw: string, o: AudioOptions): Promise<{ path: string; key: string }> {
  const path = await o.ws.resolve(raw, "read");
  const st = await stat(path).catch(() => null);
  if (!st?.isFile()) throw new ToolError(`Файл не найден: ${raw}. Найди его через glob или list_dir.`);
  if (st.size > MAX_FILE) throw new ToolError(`Файл слишком большой: ${st.size} байт, предел ${MAX_FILE}.`);
  const hash = createHash("sha256").update(`${VERSION}\0`);
  await pipeline(createReadStream(path), hash, { signal: o.signal });
  return { path, key: hash.digest("hex").slice(0, 32) };
}

export async function readAudio(
  raw: string,
  range: { offset: number; limit: number },
  o: AudioOptions,
): Promise<ToolOutcome> {
  const { path, key } = await mediaFile(raw, o);
  const t = await oneAtATime(o.signal, () => transcript(path, key, o));

  const shown = o.ws.show(path);
  const lines = transcriptLines(t.segments);
  const metadata = {
    path: shown,
    audio: { duration: t.duration, language: t.language },
    lines: lines.length,
  };
  if (!lines.length)
    return { content: `[Звук ${basename(path)}, ${clock(t.duration)}: речи не слышно]`, metadata };
  const start = range.offset;
  if (start > lines.length)
    throw new ToolError(`В расшифровке ${lines.length} строк, offset=${start} за концом.`);
  const body: string[] = [];
  let size = 0;
  for (const [i, line] of lines.slice(start - 1, start - 1 + range.limit).entries()) {
    const row = `${start + i}\t${line}`;
    if (body.length && size + row.length > PAGE_CHARS) break;
    body.push(row);
    size += row.length + 1;
  }
  const end = start + body.length - 1;
  const copy = await plainCopy(t, key, o.threadId);
  const more =
    end < lines.length
      ? `\n… показаны строки ${start}–${end} из ${lines.length}. Дальше: offset=${end + 1}`
      : "";
  return {
    content:
      `[Звук ${basename(path)}, ${clock(t.duration)}, язык: ${t.language}, строк: ${lines.length}. ` +
      `Распознано автоматически: имена и числа проверяй по смыслу]\n${body.join("\n")}${more}\n` +
      `[Весь текст без меток времени — в "$TMPDIR/${copy}": нужна расшифровка файлом — скопируй его в bash]`,
    metadata: { ...metadata, from: start, to: end },
  };
}

/** Модель занимает ~3 ГБ: записи расшифровываем по одной. */
let queue: Promise<unknown> = Promise.resolve();
export async function oneAtATime<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  const turn = queue.then(() => {
    signal.throwIfAborted();
    return run();
  });
  queue = turn.catch(() => {});
  return turn;
}

/** Расшифровка: сохранённая или новая. mute: "ok" — у видео без звука она пустая, а не ошибка. */
export async function transcript(
  path: string,
  key: string,
  o: AudioOptions,
  mute: "ok" | "error" = "error",
): Promise<Transcript> {
  return stored<Transcript>(join(o.dir, `${key}.json`), async () => {
    const env = o.documentsEnv;
    const model = env && existsSync(envPython(env)) ? whisperModel(env) : null;
    if (!env || !model)
      throw new ToolError(
        "Расшифровка звука не установлена. Попроси пользователя выполнить в терминале: harness docs install --audio",
      );
    const t = await mediaScript<Transcript & { mute?: boolean }>(
      "transcribe.py",
      path,
      [model],
      o,
      modelFiles(model),
    );
    if (t.mute && mute === "ok") return { duration: 0, language: null, segments: [] };
    if (t.error !== undefined) throw new ToolError(t.error);
    return t;
  });
}

/** Ответ из файла, а если его нет — от make; сохраняется целиком или никак. */
export async function stored<T>(file: string, make: () => Promise<T>): Promise<T> {
  try {
    const ready = JSON.parse(await readFile(file, "utf8")) as T;
    // по этой дате уборка узнаёт, что расшифровка ещё нужна
    const now = new Date();
    await utimes(file, now, now).catch(() => {});
    return ready;
  } catch {
    // ещё не готово
  }
  const value = await make();
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}`;
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, file);
  return value;
}

/** Скрипт с ffmpeg в песочнице без сети: рабочая папка только для чтения, своя временная папка потом удаляется. */
export async function mediaScript<T>(
  name: string,
  path: string,
  args: string[],
  o: AudioOptions,
  readAllow: string[] = [],
): Promise<T & { error?: string }> {
  const env = o.documentsEnv ?? "";
  const ffmpeg = findFfmpeg();
  if (!ffmpeg)
    throw new ToolError(
      "Для звука и видео нужен ffmpeg. Попроси пользователя выполнить в терминале: brew install ffmpeg",
    );
  const key = `media:${randomUUID()}`;
  const temp = agentTemp(key);
  try {
    const answer = join(temp.temp, "answer.json");
    const script = join(documentsProject(), name);
    const r = await runCommand({
      command: [envPython(env), "-I", "-B", script, path, ffmpeg, ...args, answer].map(shellQuote).join(" "),
      cwd: temp.temp,
      sandbox: o.sandbox,
      timeoutMs: TIMEOUT_MS,
      tempKey: key,
      signal: o.signal,
      onOutput: o.onOutput,
      readAllow: [o.ws.root, path, env, documentsProject(), ...readAllow],
    });
    o.signal.throwIfAborted();
    if (r.timedOut) throw new ToolError("Запись не обработана за час. Раздели её на части через ffmpeg.");
    return await readAnswer<T>(answer, r.output, "прочитать запись");
  } finally {
    rmSync(temp.temp, { recursive: true, force: true });
    rmSync(temp.cache, { recursive: true, force: true });
  }
}

/** Текст для команды cp агента. Имя могла занять ссылка агента: удаляем её и создаём файл заново. */
export async function plainCopy(t: Transcript, key: string, threadId: string): Promise<string> {
  const name = `transcript-${key.slice(0, 8)}.txt`;
  const file = join(agentTemp(threadId).temp, name);
  await rm(file, { recursive: true, force: true });
  const text = transcriptLines(t.segments).map((l) => l.replace(/^\[[\d:]+\] /, ""));
  await writeFile(file, `${text.join("\n")}\n`, { flag: "wx", mode: 0o600 });
  return name;
}
