import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { documentsProject, envPython, shellQuote } from "./documents.js";
import { convertOffice, findSoffice, type SandboxedCopy, withCopy } from "./office.js";
import type { Sandbox } from "./sandbox.js";
import { ToolError } from "./types.js";
import { readAnswer } from "./view.js";

/**
 * Документы Office для вкладок приложения (U-05, D-093): Word и PowerPoint — в PDF через LibreOffice,
 * Excel — в JSON с ячейками. Чужой файл разбирают в той же песочнице, что и у агента; готовое лежит в папке
 * демона и берётся повторно, пока файл не изменился.
 */
export type PreviewAs = "pdf" | "table";
export type Preview = { file: string } | { problem: string; need?: "libreoffice" | "docs" };

const MAX_FILE = 100 * 1024 * 1024;
const TABLE_MS = 90_000;
/** Меняется вместе с видом готового файла. */
const VERSION = 1;
const KEEP = 60;
/** Книги, которые Python читает сам; остальные сначала переводит LibreOffice. */
const MODERN = /^\.(xlsx|xlsm|xltx|xltm)$/;

export interface PreviewsOptions {
  dir: string;
  sandbox: Sandbox;
  documentsEnv?: string;
  soffice?: string | null;
}

export class Previews {
  private readonly o: PreviewsOptions;
  private readonly making = new Map<string, Promise<Preview>>();
  /** По одному: LibreOffice и так занимает несколько ядер. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly stop = new AbortController();

  constructor(o: PreviewsOptions) {
    this.o = o;
  }

  async get(path: string, as: PreviewAs): Promise<Preview> {
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) return { problem: "Файла больше нет на месте." };
    if (st.size > MAX_FILE) return { problem: "Файл больше 100 МБ: здесь его не показать." };
    const id = createHash("sha256")
      .update(JSON.stringify([VERSION, as, path, st.size, st.mtimeMs]))
      .digest("hex")
      .slice(0, 32);
    const file = join(this.o.dir, `${id}.${as === "pdf" ? "pdf" : "json"}`);
    if (existsSync(file)) {
      const now = new Date();
      await utimes(file, now, now).catch(() => {});
      return { file };
    }
    let job = this.making.get(file);
    if (!job) {
      job = this.queue.then(() => this.make(path, as, file));
      this.queue = job.catch(() => {});
      this.making.set(file, job);
      job.finally(() => this.making.delete(file)).catch(() => {});
    }
    return await job;
  }

  close(): void {
    this.stop.abort();
  }

  private async make(path: string, as: PreviewAs, file: string): Promise<Preview> {
    const soffice = findSoffice(this.o.soffice);
    const env = this.o.documentsEnv;
    const modern = MODERN.test(extname(path).toLowerCase());
    if (!soffice && (as === "pdf" || !modern))
      return { problem: "Чтобы показать этот файл здесь, нужен LibreOffice.", need: "libreoffice" };
    if (as === "table" && !(env && existsSync(envPython(env)))) return OLD_DOCS;
    try {
      this.stop.signal.throwIfAborted();
      const o = { shown: "файл", sandbox: this.o.sandbox, signal: this.stop.signal, read: [path] };
      return await withCopy(path, o, async (copy) => {
        if (as === "table") return await this.table(copy, modern, soffice, env as string, file);
        const pdf = await convertOffice(copy, soffice as string, "pdf");
        if (!pdf) return { problem: UNREADABLE };
        // папку заполнял разбор чужого файла: ссылку вместо PDF не открываем
        const fh = await open(pdf, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          return await this.keep(file, await fh.readFile());
        } finally {
          await fh.close();
        }
      });
    } catch (e) {
      if (e instanceof ToolError) return { problem: e.message };
      return { problem: `Не удалось показать файл: ${(e as Error).message}` };
    }
  }

  private async table(
    copy: SandboxedCopy,
    modern: boolean,
    soffice: string | null,
    env: string,
    file: string,
  ): Promise<Preview> {
    const read = async (book: string, values?: string) => {
      const answer = join(copy.dir, "answer.json");
      const args = [
        join(documentsProject(), "read_document.py"),
        book,
        "--sheets",
        ...(values ? [values] : []),
      ];
      const r = await copy.run(
        `${[envPython(env), "-I", "-B", ...args].map(shellQuote).join(" ")} > ${shellQuote(answer)}`,
        TABLE_MS,
        [env, documentsProject()],
      );
      return await readAnswer<{ stale?: boolean; old?: boolean }>(answer, r.output, "прочитать таблицу");
    };
    let book: string | null = copy.source;
    if (!modern) book = await convertOffice(copy, soffice as string, "xlsx");
    if (!book) return { problem: UNREADABLE };
    let got = await read(book);
    // openpyxl сохраняет формулы без значений, а человеку нужны числа: их посчитает LibreOffice
    if (got.stale && modern && soffice) {
      const counted = await convertOffice(copy, soffice, "xlsx");
      const again = counted && (await read(book, counted));
      if (again && again.error === undefined) got = again;
    }
    if (got.old) return OLD_DOCS;
    if (got.error !== undefined) return { problem: got.error };
    return await this.keep(file, JSON.stringify(got));
  }

  private async keep(file: string, data: string | Uint8Array): Promise<Preview> {
    const { dir } = this.o;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(`${file}.tmp`, data, { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    await this.prune();
    return { file };
  }

  /** Оставить те, что смотрели последними. */
  private async prune(): Promise<void> {
    const { dir } = this.o;
    const all = await Promise.all(
      (await readdir(dir)).map(async (name) => ({
        path: join(dir, name),
        at: (await stat(join(dir, name)).catch(() => null))?.mtimeMs ?? 0,
      })),
    );
    all.sort((a, b) => b.at - a.at);
    await Promise.all(all.slice(KEEP).map((f) => rm(f.path, { force: true })));
  }
}

const UNREADABLE = "LibreOffice не смог открыть файл: он повреждён или защищён паролем.";
const OLD_DOCS = {
  problem: "Чтобы показать таблицу здесь, нужны библиотеки для документов.",
  need: "docs",
} as const;
