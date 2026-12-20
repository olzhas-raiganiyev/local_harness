import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { ToolError } from "./types.js";

/**
 * Граница файловых инструментов: всё — внутри рабочей папки треда.
 * Симлинки раскрываются (realpath ближайшего существующего предка), так что
 * ссылка из папки наружу не открывает доступ к чужим файлам.
 */
export class Workspace {
  /** realpath рабочей папки. */
  readonly root: string;
  /** Рабочая папка так, как её видит пользователь и модель (может отличаться от realpath: /var → /private/var). */
  readonly cwd: string;
  private readonly readRoots: string[];

  private constructor(root: string, cwd: string, readRoots: string[]) {
    this.root = root;
    this.cwd = cwd;
    this.readRoots = readRoots;
  }

  static async open(cwd: string, extraReadRoots: string[] = []): Promise<Workspace> {
    if (!isAbsolute(cwd)) throw new ToolError(`Рабочая папка должна быть абсолютным путём: ${cwd}`);
    let root: string;
    try {
      root = await realpath(cwd);
    } catch {
      throw new ToolError(`Рабочая папка не существует: ${cwd}`);
    }
    const extra: string[] = [];
    for (const r of extraReadRoots) {
      try {
        extra.push(await realpath(r));
      } catch {
        // каталога ещё нет — читать оттуда нечего
      }
    }
    return new Workspace(root, resolve(cwd), extra);
  }

  /**
   * Абсолютный путь внутри папки. Относительный путь трактуется от корня (модели ошибаются,
   * лишний шаг на ошибку дороже). read разрешает ещё и readRoots (сброшенный полный вывод).
   */
  async resolve(raw: string, mode: "read" | "write"): Promise<string> {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new ToolError(`Нужен путь внутри ${this.cwd}. Пример: ${this.cwd}/README.md`);
    }
    if (raw.startsWith("~")) {
      throw new ToolError(`«~» не раскрывается. Нужен абсолютный путь внутри ${this.cwd}`);
    }
    const real = await realpathLoose(resolve(this.root, raw));
    const roots = mode === "read" ? [this.root, ...this.readRoots] : [this.root];
    if (!roots.some((r) => inside(r, real))) {
      throw new ToolError(`Путь вне рабочей папки запрещён: ${raw}. Рабочая папка: ${this.cwd}`);
    }
    return real;
  }

  rel(abs: string): string {
    return relative(this.root, abs) || ".";
  }

  /** Путь для вывода: в терминах cwd пользователя, а не realpath. */
  show(abs: string): string {
    return inside(this.root, abs) ? resolve(this.cwd, relative(this.root, abs)) : abs;
  }
}

function inside(root: string, p: string): boolean {
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** realpath для пути, которого может ещё не быть: раскрываем ближайшего существующего предка. */
async function realpathLoose(p: string): Promise<string> {
  const tail: string[] = [];
  let cur = p;
  for (;;) {
    try {
      const real = await realpath(cur);
      return tail.length ? resolve(real, ...tail.reverse()) : real;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw e;
      const parent = dirname(cur);
      if (parent === cur) return p;
      tail.push(cur.slice(parent.length).replace(/^[/\\]+/, ""));
      cur = parent;
    }
  }
}
