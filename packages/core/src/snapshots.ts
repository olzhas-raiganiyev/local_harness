import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

/**
 * Теневые снимки рабочей папки (P2-05, D-051). Отдельный git-каталог вне пользовательского `.git`:
 * `<dir>/<sha256(realpath папки)[:16]>`, рабочее дерево — сама папка. Снимок — хэш дерева
 * (`git add -A` + `git write-tree`); `.gitignore` папки учитывается, `.git` git не трогает никогда.
 * Глобальный и системный конфиг git отключены: байт-в-байт без autocrlf, хуков и чужих исключений.
 *
 * Откат: резервный снимок текущего состояния → маркер `REWIND_PENDING` (цель + резерв) на диск →
 * удалить лишние файлы, записать изменённые и удалённые → убрать маркер. Упал посреди
 * (kill -9) — `recover()` перед любой следующей операцией докатывает откат до цели.
 */

export interface SnapshotOptions {
  /** Где хранить теневые репозитории; по умолчанию `$HARNESS_HOME/snapshots` или `~/.harness/snapshots`. */
  dir?: string;
  /** Таймаут одной команды git, мс. */
  timeoutMs?: number;
  /** Тесты: вызывается после каждого удалённого/записанного файла отката (чтобы убить процесс посреди). */
  onRestoreFile?: (path: string) => void;
}

/** Инструменты, перед которыми делается снимок: они могут менять файлы. */
export const MUTATING_TOOLS = new Set(["write_file", "edit_file", "bash"]);

/** Изменение файла между двумя снимками (review, P2-06). */
export interface FileDiff {
  path: string;
  status: "added" | "modified" | "deleted" | "typechange";
  additions: number;
  deletions: number;
  binary: boolean;
  /** Unified diff без заголовков файлов (с первого @@); нет — бинарный или слишком большой. */
  diff?: string;
  /** diff обрезан по лимиту. */
  truncated?: boolean;
}

/** Файл, содержимое которого пропало: копии нет нигде в папке (BUG-033). */
export interface LostFile {
  path: string;
  kind: "deleted" | "overwritten" | "emptied";
  /** Содержимое до потери: по нему видно, что файл вернулся. */
  blob: string;
}

/** Переименование с правкой — не потеря; порог выше обычных 50 %, чтобы не принять чужой файл за свой. */
const RENAME_SIMILARITY = "-M75%";
const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

const DIFF_LIMIT = 200_000;
const MAX_FILES = 300;

export class SnapshotError extends Error {
  override name = "SnapshotError";
}

interface Pending {
  target: string;
  backup: string;
}

export const defaultSnapshotDir = (env: NodeJS.ProcessEnv = process.env) =>
  join(env.HARNESS_HOME ?? join(homedir(), ".harness"), "snapshots");

export class Snapshots {
  readonly dir: string;
  private readonly timeoutMs: number;
  private readonly onRestoreFile: ((path: string) => void) | undefined;
  /** Одна операция на папку за раз: снимок и откат не должны пересекаться. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(opts: SnapshotOptions = {}) {
    this.dir = opts.dir ?? defaultSnapshotDir();
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.onRestoreFile = opts.onRestoreFile;
  }

  /** Снимок папки: хэш дерева. Одинаковое содержимое — тот же хэш. */
  take(cwd: string): Promise<string> {
    return this.locked(cwd, async (repo) => {
      await this.recoverIn(repo);
      return this.writeTree(repo);
    });
  }

  /**
   * Вернуть папку к снимку. Возвращает хэш резервного снимка состояния до отката
   * (по нему откат можно отменить).
   */
  restore(cwd: string, target: string): Promise<string> {
    return this.locked(cwd, async (repo) => {
      await this.recoverIn(repo);
      await this.git(repo, ["cat-file", "-e", `${target}^{tree}`]).catch(() => {
        throw new SnapshotError(`Снимок ${target} не найден`);
      });
      const backup = await this.writeTree(repo);
      writeAtomic(this.marker(repo), JSON.stringify({ target, backup } satisfies Pending));
      await this.apply(repo, target);
      unlinkSync(this.marker(repo));
      return backup;
    });
  }

  /**
   * Что изменилось между снимками (`to` не задан — до текущего состояния папки).
   * Пути — относительно папки; diff — построчно, бинарные — без текста.
   */
  diff(cwd: string, from: string, to?: string): Promise<FileDiff[]> {
    return this.locked(cwd, async (repo) => {
      await this.recoverIn(repo);
      const head = to ?? (await this.writeTree(repo));
      if (head === from) return [];
      const names = (
        await this.git(repo, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, head])
      )
        .split("\0")
        .filter(Boolean);
      const nums = (await this.git(repo, ["diff-tree", "-r", "-z", "--no-renames", "--numstat", from, head]))
        .split("\0")
        .filter(Boolean);
      const stat = new Map<string, { add: number; del: number; binary: boolean }>();
      for (const rec of nums) {
        const [a, d, ...rest] = rec.split("\t");
        const path = rest.join("\t");
        stat.set(path, { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" && d === "-" });
      }
      const STATUS: Record<string, FileDiff["status"]> = {
        A: "added",
        M: "modified",
        D: "deleted",
        T: "typechange",
      };
      const out: FileDiff[] = [];
      for (let i = 0; i + 1 < names.length && out.length < MAX_FILES; i += 2) {
        const path = names[i + 1] as string;
        const s = stat.get(path) ?? { add: 0, del: 0, binary: false };
        const f: FileDiff = {
          path,
          status: STATUS[names[i] as string] ?? "modified",
          additions: s.add,
          deletions: s.del,
          binary: s.binary,
        };
        if (!s.binary) {
          const raw = await this.git(repo, ["diff-tree", "-p", "--no-color", "-U3", from, head, "--", path]);
          const at = raw.indexOf("\n@@");
          let body = at >= 0 ? raw.slice(at + 1) : "";
          if (body.length > DIFF_LIMIT) {
            body = body.slice(0, DIFF_LIMIT);
            f.truncated = true;
          }
          if (body) f.diff = body;
        }
        out.push(f);
      }
      return out;
    });
  }

  /**
   * Что пропало из-за команды (BUG-033): файлы снимка `before`, содержимого которых в папке больше нет.
   * Перемещение, переименование с правкой и обычная правка — не потеря. Файлы, созданные агентом уже
   * в этом ходе (нет в `start` ни пути, ни содержимого), не считаются: свои временные он убирает сам.
   * `pending` — потерянное раньше; `back` — что из этого вернулось. Не видит того, чего нет в снимке
   * (`.gitignore`).
   */
  losses(
    cwd: string,
    o: { before: string; start: string; pending?: LostFile[] },
  ): Promise<{ lost: LostFile[]; back: LostFile[] }> {
    return this.locked(cwd, async (repo) => {
      await this.recoverIn(repo);
      const after = await this.writeTree(repo);
      const pending = o.pending ?? [];
      const found = after === o.before ? [] : await this.vanished(repo, o.before, after);
      if (!found.length && !pending.length) return { lost: [], back: [] };
      const now = await this.entries(repo, after);
      const back = pending.filter(
        (f) => now.blobs.has(f.blob) || (f.kind === "deleted" && now.paths.has(f.path)),
      );
      const gone = found.filter((f) => !now.blobs.has(f.blob));
      if (!gone.length) return { lost: [], back };
      const was = await this.entries(repo, o.start);
      const hidden = await this.hiddenCopies(repo, gone);
      return {
        lost: gone.filter((f) => !hidden.has(f.blob) && (was.paths.has(f.path) || was.blobs.has(f.blob))),
        back,
      };
    });
  }

  /**
   * Вернуть отдельные файлы к снимку (review: «откатить файл/ход»). Файл, которого в снимке нет, —
   * удаляется. Возвращает резервный снимок до отката.
   */
  restorePaths(cwd: string, tree: string, paths: string[]): Promise<string> {
    return this.locked(cwd, async (repo) => {
      await this.recoverIn(repo);
      const backup = await this.writeTree(repo);
      if (paths.length === 0) return backup;
      const inTree = new Set(
        (await this.git(repo, ["ls-tree", "-r", "-z", "--name-only", tree, "--", ...paths]))
          .split("\0")
          .filter(Boolean),
      );
      const write = paths.filter((p) => inTree.has(p));
      for (const rel of paths.filter((p) => !inTree.has(p))) {
        const abs = join(repo.work, rel);
        if (!abs.startsWith(repo.work + sep)) continue; // только внутри папки
        try {
          unlinkSync(abs);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        pruneEmptyDirs(dirname(abs), repo.work);
      }
      if (write.length) {
        await this.git(repo, ["read-tree", tree]);
        await this.git(repo, ["checkout-index", "-f", "-z", "--stdin"], `${write.join("\0")}\0`);
      }
      return backup;
    });
  }

  /** Докатить откат, прерванный падением процесса. true — был незавершённый откат. */
  recover(cwd: string): Promise<boolean> {
    return this.locked(cwd, (repo) => this.recoverIn(repo));
  }

  /** Есть ли незавершённый откат (для диагностики и тестов). */
  async pending(cwd: string): Promise<Pending | null> {
    const repo = await this.repoFor(cwd);
    return existsSync(this.marker(repo))
      ? (JSON.parse(readFileSync(this.marker(repo), "utf8")) as Pending)
      : null;
  }

  /** Список файлов снимка (для тестов и UI). */
  async files(cwd: string, tree: string): Promise<string[]> {
    const repo = await this.repoFor(cwd);
    const out = await this.git(repo, ["ls-tree", "-r", "-z", "--name-only", tree]);
    return out.split("\0").filter(Boolean);
  }

  // ───────────────────────── внутреннее ─────────────────────────

  private async recoverIn(repo: Repo): Promise<boolean> {
    if (!existsSync(this.marker(repo))) return false;
    const p = JSON.parse(readFileSync(this.marker(repo), "utf8")) as Pending;
    await this.apply(repo, p.target);
    unlinkSync(this.marker(repo));
    return true;
  }

  /** Сделать рабочее дерево равным target (только файлы, которые видит снимок). Идемпотентно. */
  private async apply(repo: Repo, target: string): Promise<void> {
    const current = await this.writeTree(repo);
    if (current === target) return;
    const diff = await this.git(repo, [
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--name-status",
      target,
      current,
    ]);
    const parts = diff.split("\0").filter(Boolean);
    const extra: string[] = [];
    const write: string[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i] as string;
      const path = parts[i + 1] as string;
      if (status === "A") extra.push(path);
      else write.push(path); // M, D, T — взять из target
    }
    for (const rel of extra) {
      const abs = join(repo.work, rel);
      try {
        unlinkSync(abs);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      pruneEmptyDirs(dirname(abs), repo.work);
      this.onRestoreFile?.(rel);
    }
    if (write.length) {
      await this.git(repo, ["read-tree", target]);
      // по одному пути на вызов не нужно: checkout-index читает список из stdin
      await this.git(repo, ["checkout-index", "-f", "-z", "--stdin"], `${write.join("\0")}\0`);
      for (const rel of write) this.onRestoreFile?.(rel);
    }
  }

  /** Кандидаты в потери: удалённые без пары, затёртые другим файлом, ставшие пустыми. */
  private async vanished(repo: Repo, before: string, after: string): Promise<LostFile[]> {
    const raw = await this.git(repo, [
      "diff-tree",
      "-r",
      "-z",
      "--raw",
      "--no-abbrev",
      RENAME_SIMILARITY,
      before,
      after,
    ]);
    const parts = raw.split("\0");
    const out: LostFile[] = [];
    let known: Set<string> | undefined;
    for (let i = 0; i + 1 < parts.length; i += 2) {
      // «:100644 100644 <было> <стало> M», путь; у R и C путей два
      const [, , blob = "", next = "", status = ""] = (parts[i] as string).split(" ");
      const path = parts[i + 1] as string;
      if (/^[RC]/.test(status)) i++;
      if (blob === EMPTY_BLOB) continue; // терять было нечего
      if (status === "D") out.push({ path, blob, kind: "deleted" });
      else if (status === "T") out.push({ path, blob, kind: "overwritten" });
      else if (status === "M" && next === EMPTY_BLOB) out.push({ path, blob, kind: "emptied" });
      else if (status === "M" && next !== blob) {
        known ??= (await this.entries(repo, before)).blobs;
        if (known.has(next)) out.push({ path, blob, kind: "overwritten" });
      }
    }
    return out;
  }

  /** Файл перенесли туда, куда снимок не смотрит (`.gitignore`): ищем его там под тем же именем. */
  private async hiddenCopies(repo: Repo, gone: LostFile[]): Promise<Set<string>> {
    const names = new Set(gone.map((f) => basename(f.path)));
    const ignored = await this.git(repo, ["ls-files", "-o", "-i", "--exclude-standard", "-z"]);
    const same = ignored.split("\0").filter((p) => p && names.has(basename(p)) && !p.includes("\n"));
    if (!same.length) return new Set();
    const list = `${same.slice(0, 1000).join("\n")}\n`;
    return new Set(
      (await this.git(repo, ["hash-object", "--no-filters", "--stdin-paths"], list)).split("\n"),
    );
  }

  private async entries(repo: Repo, tree: string): Promise<{ paths: Set<string>; blobs: Set<string> }> {
    const paths = new Set<string>();
    const blobs = new Set<string>();
    for (const rec of (await this.git(repo, ["ls-tree", "-r", "-z", tree])).split("\0")) {
      const tab = rec.indexOf("\t");
      if (tab < 0) continue;
      paths.add(rec.slice(tab + 1));
      blobs.add(rec.slice(0, tab).split(" ")[2] as string);
    }
    return { paths, blobs };
  }

  private async writeTree(repo: Repo): Promise<string> {
    await this.git(repo, ["add", "-A", "--", "."]);
    return (await this.git(repo, ["write-tree"])).trim();
  }

  private async repoFor(cwd: string): Promise<Repo> {
    let work: string;
    try {
      work = await realpath(cwd);
    } catch {
      throw new SnapshotError(`Папка не существует: ${cwd}`);
    }
    if (work === resolve(homedir()) || work === "/") {
      throw new SnapshotError(`Снимки домашней и корневой папки не делаются: ${work}`);
    }
    const id = createHash("sha256").update(work).digest("hex").slice(0, 16);
    const gitDir = join(this.dir, id);
    const repo = { work, gitDir };
    if (!existsSync(join(gitDir, "HEAD"))) {
      mkdirSync(gitDir, { recursive: true });
      await this.git(repo, ["init", "-q"]);
      for (const [k, v] of [
        ["core.autocrlf", "false"],
        ["core.fileMode", "true"],
        ["core.symlinks", "true"],
        ["core.quotePath", "false"],
        ["gc.auto", "0"],
        ["advice.addEmbeddedRepo", "false"],
      ] as const) {
        await this.git(repo, ["config", k, v]);
      }
      writeFileSync(join(gitDir, "harness-workdir"), `${work}\n`);
    }
    return repo;
  }

  private marker(repo: Repo): string {
    return join(repo.gitDir, "REWIND_PENDING");
  }

  private async locked<T>(cwd: string, fn: (repo: Repo) => Promise<T>): Promise<T> {
    const repo = await this.repoFor(cwd);
    const prev = this.locks.get(repo.gitDir) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => fn(repo));
    this.locks.set(
      repo.gitDir,
      next.catch(() => {}),
    );
    return next;
  }

  private git(repo: Repo, args: string[], input?: string): Promise<string> {
    return new Promise((resolve_, reject) => {
      const child = execFile(
        "git",
        args,
        {
          cwd: repo.work,
          timeout: this.timeoutMs,
          maxBuffer: 64 * 1024 * 1024,
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: homedir(),
            GIT_DIR: repo.gitDir,
            GIT_WORK_TREE: repo.work,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
            LANG: "C",
          },
        },
        (error, stdout, stderr) => {
          if (error) {
            const code = (error as NodeJS.ErrnoException).code;
            reject(
              new SnapshotError(
                code === "ENOENT"
                  ? "git не найден: снимки недоступны"
                  : `git ${args[0]}: ${stderr.trim() || error.message}`,
              ),
            );
          } else resolve_(stdout);
        },
      );
      if (input !== undefined) child.stdin?.end(input);
    });
  }
}

interface Repo {
  work: string;
  gitDir: string;
}

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/** Удалить опустевшие папки вверх до корня (сам корень не трогаем). */
function pruneEmptyDirs(dir: string, root: string): void {
  let d = dir;
  while (d.startsWith(root + sep) && d !== root) {
    try {
      rmdirSync(d);
    } catch {
      return; // не пустая или уже нет
    }
    d = dirname(d);
  }
}
