import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

/**
 * git worktree на тред (P2-09, D-056). Тред получает свою ветку `harness/<название>-<id>` и папку
 * `<dir>/<репо>-<хэш>/<ветка>`; основная папка пользователя не трогается, пока он не скажет «слить».
 * Все команды git выполняет хост (не песочница) с обычным конфигом пользователя: коммит при слиянии
 * — от его имени.
 */

export interface WorktreeInfo {
  /** Корень основного рабочего дерева репозитория. */
  repo: string;
  /** Папка worktree. */
  path: string;
  branch: string;
  /** Ветка основной папки на момент создания (null — detached HEAD). */
  baseBranch: string | null;
  baseCommit: string;
  /** Подпапка репозитория, в которой создан тред («» — корень). */
  subdir: string;
  state: "active" | "merged" | "removed" | "kept";
}

export class WorktreeError extends Error {
  override name = "WorktreeError";
}

export interface WorktreeStatus {
  /** Изменённых, новых и удалённых файлов в worktree (незакоммиченных). */
  changed: number;
  /** Коммитов в ветке сверх базы. */
  ahead: number;
}

export class Worktrees {
  readonly dir: string;

  constructor(opts: { dir: string }) {
    this.dir = opts.dir;
  }

  /** Новый worktree от текущего HEAD репозитория, в котором лежит `cwd`. */
  async create(cwd: string, label: string): Promise<WorktreeInfo> {
    const top = await this.git(cwd, ["rev-parse", "--show-toplevel"]).catch(() => {
      throw new WorktreeError(`Папка не в git-репозитории: ${cwd}`);
    });
    const repo = realpathSync(top.trim());
    const baseCommit = (
      await this.git(repo, ["rev-parse", "--verify", "HEAD"]).catch(() => {
        throw new WorktreeError("В репозитории ещё нет коммитов: worktree создать не из чего");
      })
    ).trim();
    const baseBranch =
      (await this.git(repo, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim() || null;
    const id = randomBytes(3).toString("hex");
    const name = `${slug(label) || "thread"}-${id}`;
    const branch = `harness/${name}`;
    const group = `${basename(repo)}-${createHash("sha256").update(repo).digest("hex").slice(0, 8)}`;
    const path = join(this.dir, group, name);
    mkdirSync(join(this.dir, group), { recursive: true });
    await this.git(repo, ["worktree", "add", "-q", "-b", branch, path, baseCommit]);
    const sub = relative(repo, realpathSync(cwd));
    return {
      repo,
      path: realpathSync(path),
      branch,
      baseBranch,
      baseCommit,
      subdir: sub.startsWith("..") ? "" : sub,
      state: "active",
    };
  }

  /** Рабочая папка треда в worktree (с той же подпапкой, что была у пользователя). */
  cwdOf(info: WorktreeInfo): string {
    return info.subdir ? join(info.path, info.subdir) : info.path;
  }

  async status(info: WorktreeInfo): Promise<WorktreeStatus> {
    if (!existsSync(info.path)) return { changed: 0, ahead: 0 };
    const porcelain = await this.git(info.path, ["status", "--porcelain", "--untracked-files=all"]);
    const ahead = await this.git(info.path, ["rev-list", "--count", `${info.baseCommit}..HEAD`]);
    return { changed: porcelain.split("\n").filter(Boolean).length, ahead: Number(ahead.trim()) || 0 };
  }

  /**
   * Слить: закоммитить изменения worktree (от имени пользователя), влить ветку в текущую ветку
   * основной папки, убрать worktree и ветку. Основная папка должна быть без незакоммиченных
   * изменений; конфликт — слияние отменяется, ничего не удаляется.
   */
  async merge(info: WorktreeInfo, message: string): Promise<{ into: string; commits: number }> {
    if (info.state !== "active") throw new WorktreeError(`Worktree уже ${info.state}`);
    const st = await this.status(info);
    if (st.changed > 0) {
      await this.git(info.path, ["add", "-A"]);
      await this.git(info.path, ["commit", "-q", "-m", message]).catch((e: Error) => {
        throw new WorktreeError(`Не удалось закоммитить изменения в ветке ${info.branch}: ${e.message}`);
      });
    }
    const commits =
      Number((await this.git(info.path, ["rev-list", "--count", `${info.baseCommit}..HEAD`])).trim()) || 0;
    const into = (
      await this.git(info.repo, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")
    ).trim();
    if (!into) throw new WorktreeError("Основная папка в detached HEAD: переключи её на ветку и повтори");
    if (commits > 0) {
      const dirty = (await this.git(info.repo, ["status", "--porcelain"])).trim();
      if (dirty) {
        throw new WorktreeError(
          `В основной папке ${info.repo} есть незакоммиченные изменения — закоммить или убери их, потом слей`,
        );
      }
      try {
        await this.git(info.repo, ["merge", "--no-edit", "-q", info.branch]);
      } catch (e) {
        const conflicts = (
          await this.git(info.repo, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "")
        )
          .split("\n")
          .filter(Boolean);
        await this.git(info.repo, ["merge", "--abort"]).catch(() => {});
        throw new WorktreeError(
          conflicts.length
            ? `Конфликт при слиянии в ${into}: ${conflicts.join(", ")}. Слияние отменено, ветка ${info.branch} на месте`
            : `Слияние не удалось: ${(e as Error).message}`,
        );
      }
    }
    await this.drop(info);
    return { into, commits };
  }

  /** Удалить worktree и его ветку (несохранённое в ветке пропадёт). */
  async remove(info: WorktreeInfo): Promise<void> {
    if (info.state !== "active") throw new WorktreeError(`Worktree уже ${info.state}`);
    await this.drop(info);
  }

  private async drop(info: WorktreeInfo): Promise<void> {
    if (existsSync(info.path)) await this.git(info.repo, ["worktree", "remove", "--force", info.path]);
    await this.git(info.repo, ["worktree", "prune"]);
    await this.git(info.repo, ["branch", "-D", "-q", info.branch]).catch(() => {});
  }

  private git(cwd: string, args: string[]): Promise<string> {
    return new Promise((ok, fail) => {
      execFile(
        "git",
        ["-C", resolve(cwd), ...args],
        {
          timeout: 120_000,
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LANG: "C" },
        },
        (error, stdout, stderr) => {
          if (error) {
            const code = (error as NodeJS.ErrnoException).code;
            fail(
              new WorktreeError(
                code === "ENOENT" ? "git не найден" : `git ${args[0]}: ${stderr.trim() || error.message}`,
              ),
            );
          } else ok(stdout);
        },
      );
    });
  }
}

/** Безопасная часть имени ветки: латиница, цифры, дефисы; кириллица транслитерируется. */
export function slug(s: string): string {
  const map: Record<string, string> = {
    а: "a",
    б: "b",
    в: "v",
    г: "g",
    д: "d",
    е: "e",
    ё: "e",
    ж: "zh",
    з: "z",
    и: "i",
    й: "y",
    к: "k",
    л: "l",
    м: "m",
    н: "n",
    о: "o",
    п: "p",
    р: "r",
    с: "s",
    т: "t",
    у: "u",
    ф: "f",
    х: "h",
    ц: "c",
    ч: "ch",
    ш: "sh",
    щ: "sch",
    ъ: "",
    ы: "y",
    ь: "",
    э: "e",
    ю: "yu",
    я: "ya",
  };
  return s
    .toLowerCase()
    .split("")
    .map((c) => map[c] ?? c)
    .join("")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}
