import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

/**
 * Файлы для окна (P4-07, D-076): рендерер не читает диск, а просит main показать миниатюру или
 * системный Quick Look. Только эти типы: html, svg и ярлыки просмотр мог бы исполнить или открыть сеть.
 */
const PREVIEW = new Set(
  (
    "png jpg jpeg heic heif gif webp tif tiff bmp pdf doc docx xls xlsx ppt pptx rtf csv tsv txt md json " +
    "mp3 m4a wav aac flac aif aiff mp4 mov m4v"
  ).split(" "),
);

export function canPreview(path: unknown): path is string {
  if (typeof path !== "string" || !isAbsolute(path)) return false;
  if (!PREVIEW.has(extname(path).slice(1).toLowerCase())) return false;
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Что можно вставить из буфера без файла на диске (снимок экрана, картинка из браузера). */
const PASTE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/tiff": "tiff",
  "application/pdf": "pdf",
};
const MAX_PASTE = 100 * 1024 ** 2;

/** Вставленные байты ждут отправки во временной папке: при отправке демон сделает свою копию. */
export class PasteStore {
  private dir: string | null = null;
  private n = 0;
  private readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  save(type: unknown, data: unknown): string {
    const ext = typeof type === "string" && Object.hasOwn(PASTE, type) ? PASTE[type] : undefined;
    if (!ext || !(data instanceof ArrayBuffer))
      throw new Error("Такое содержимое вставить нельзя. Сохрани его файлом и перетащи в чат.");
    if (data.byteLength > MAX_PASTE) throw new Error("Вставка больше 100 МБ. Перетащи её файлом.");
    this.dir ??= mkdtempSync(join(this.base, "harness-paste-"));
    const sub = join(this.dir, String(++this.n));
    mkdirSync(sub, { mode: 0o700 });
    const file = join(sub, `Вставка ${this.n}.${ext}`);
    writeFileSync(file, Buffer.from(data), { mode: 0o600, flag: "wx" });
    return file;
  }

  dispose(): void {
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
  }
}
