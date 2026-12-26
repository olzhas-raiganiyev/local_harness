import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import type { AgentTemp } from "./temp.js";

/**
 * Платформенный интерфейс песочницы (ARCHITECTURE §14). macOS — Seatbelt.
 * bash — профиль на каждый вызов; файловые инструменты — долгоживущий воркер с профилем папки
 * (`seatbeltWorkerProfile`, D-043). Правила allow/ask/deny — `permissions.ts` (P2-04).
 */
export interface Sandbox {
  readonly kind: "seatbelt" | "none";
  /** Как запустить команду bash в рабочей папке; readAllow — что ещё можно читать этой команде. */
  wrap(
    command: string,
    workspace: string,
    temp: AgentTemp,
    readAllow?: string[],
  ): { file: string; args: string[] };
}

export const SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".config/gh", "Library/Keychains", ".netrc"];

/**
 * Что в $HOME можно читать: тулчейны и конфиг git. Всё остальное в /Users и $HOME — нет (BUG-010):
 * там бывают токены (~/.claude.json, ~/.codex, ~/.npmrc, ~/.docker/config.json).
 */
export const HOME_READ_ALLOW = [
  ".gitconfig",
  ".gitignore_global",
  ".config/git",
  ".nvm",
  ".volta",
  ".fnm",
  ".bun",
  ".deno",
  ".pyenv",
  ".rbenv",
  ".rustup",
  ".cargo",
  "go",
  ".sdkman",
  ".local/bin",
  ".local/lib",
  ".local/share/uv",
  ".local/share/pnpm",
  "Library/pnpm",
  "Library/Python",
  ".cache/uv",
  ".cache/pip",
  ".cache/node/corepack",
  ".conda",
  "miniconda3",
  "anaconda3",
];

/**
 * Общие временные папки: файлы других программ пользователя (BUG-022). Содержимое закрыто,
 * открыта только пара папок своего треда (`temp.ts`).
 */
export const SHARED_TEMP = ["/private/var/folders", "/private/tmp", "/private/var/tmp"];

/** Внешние, сетевые диски и образы (BUG-024). Рабочая папка на таком диске остаётся доступной. */
export const EXTERNAL_VOLUMES = "/Volumes";

export interface SeatbeltOptions {
  home?: string;
  /** Временные папки треда: чтение и запись. Без них доступна только рабочая папка. */
  temp?: string[];
  /** Дополнительные пути только для чтения (абсолютные). */
  readAllow?: string[];
}

/**
 * Служебные папки внутри рабочей: только чтение для любого процесса агента (P2-04).
 * `.harness` — всегда; `.git` — если он уже есть на момент вызова: история и хуки репозитория
 * пользователя защищены, а новый `git init` в пустой папке работает (его репозиторий — агента).
 */
export function protectedWritePaths(workspace: string): string[] {
  const root = workspace.replace(/\/+$/, "");
  const out = [`${root}/.harness`];
  if (existsSync(`${root}/.git`)) out.push(`${root}/.git`);
  // worktree: основной .git — только чтение, даже если репозиторий лежит там, куда писать можно (temp)
  out.push(...worktreeGitDirs(root));
  return out;
}

/**
 * Папка — git worktree (P2-09): `.git` в ней — файл `gitdir: <репо>/.git/worktrees/<имя>`, сама
 * история лежит в основном `.git` вне папки. Его разрешаем только читать — иначе `git status`
 * в worktree не работает (основной репозиторий обычно в $HOME, а чтение $HOME закрыто).
 */
export function worktreeGitDirs(workspace: string): string[] {
  const dotGit = `${workspace.replace(/\/+$/, "")}/.git`;
  try {
    if (!statSync(dotGit).isFile()) return [];
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
    if (!m?.[1]) return [];
    const gitdir = resolvePath(dirname(dotGit), m[1].trim());
    const common = existsSync(`${gitdir}/commondir`)
      ? resolvePath(gitdir, readFileSync(`${gitdir}/commondir`, "utf8").trim())
      : gitdir;
    return [...new Set([gitdir, common])];
  } catch {
    return [];
  }
}

function protectedWrites(workspace: string): string {
  return `(deny file-write* ${subpaths(protectedWritePaths(workspace))})`;
}

function sbString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const subpaths = (paths: string[]) => paths.map((p) => `(subpath ${sbString(p)})`).join(" ");

/** Seatbelt сверяет настоящий путь (/var → /private/var); папки может ещё не быть — тогда по родителю. */
function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const up = dirname(p);
    return up === p ? p : join(realPath(up), basename(p));
  }
}

const CLOSED = subpaths([...SHARED_TEMP, EXTERNAL_VOLUMES]);
const CLOSED_RULES = `(deny file-read* ${CLOSED})\n(allow file-read-metadata ${CLOSED})`;

/**
 * Просьбы к системе сделать что-то за агента (BUG-057). Процессы самого агента остаются в песочнице,
 * но `open`, Apple Events и «Быстрые команды» запускают программу снаружи: с сетью и доступом к файлам.
 * Например, `open https://…` отправил бы данные через браузер человека.
 */
const ESCAPE_RULES = [
  "(deny lsopen)",
  "(deny appleevent-send)",
  "(deny job-creation)",
  '(deny mach-lookup (global-name "com.apple.siriactionsd.xpc") (global-name "com.apple.siri.VoiceShortcuts.xpc"))',
  // Микрофон (U-02): разрешение, которое человек дал приложению для диктовки, наследуют и команды агента.
  // Звуковые службы закрыты целиком: команда не видит ни одного устройства, а файлы обрабатывает как раньше.
  "(deny device-microphone)",
  "(deny device-camera)",
  '(deny mach-lookup (global-name "com.apple.audio.audiohald") (global-name "com.apple.audio.coreaudiod"))',
].join("\n");

/**
 * Профиль (порядок важен: в SBPL побеждает последнее совпавшее правило):
 * 1. сеть закрыта (кроме unix-сокетов);
 * 2. чтение содержимого в /Users и $HOME запрещено, метаданные (stat) — можно: иначе ломается разбор путей;
 *    так же закрыты общие временные папки — там файлы других программ (BUG-022),
 *    и подключённые диски (BUG-024);
 * 3. чтение тулчейнов, рабочей папки и временных папок треда разрешено;
 * 4. запись — только рабочая папка и временные папки треда; `.git` и `.harness` в ней — нет;
 * 5. запуск программ вне песочницы закрыт (BUG-057), микрофон и камера — тоже (U-02);
 * 6. секреты запрещены последними — их не откроет ни одно разрешение выше.
 */
export function seatbeltProfile(workspace: string, opts: SeatbeltOptions | string = {}): string {
  const o = typeof opts === "string" ? { home: opts } : opts;
  const home = o.home ?? homedir();
  const temp = subpaths(o.temp ?? []);
  const private_ = subpaths(["/Users", home]);
  const allowRead = subpaths([
    ...HOME_READ_ALLOW.map((d) => `${home}/${d}`),
    ...(o.readAllow ?? []).map(realPath),
    ...(o.temp ?? []),
    ...worktreeGitDirs(workspace),
  ]);
  const secrets = subpaths(SECRET_DIRS.map((d) => `${home}/${d}`));
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(allow network* (remote unix-socket))",
    `(deny file-read* ${private_})`,
    `(allow file-read-metadata ${private_})`,
    CLOSED_RULES,
    `(allow file-read* ${allowRead})`,
    `(allow file-read* (subpath ${sbString(workspace)}))`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${sbString(workspace)}) ${temp} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
    protectedWrites(workspace),
    ESCAPE_RULES,
    `(deny file-read* file-write* ${secrets})`,
    "",
  ].join("\n");
}

export interface WorkerProfileOptions extends SeatbeltOptions {
  /** Откуда воркер читает свой код: node, пакеты харнесса (абсолютные пути). */
  runtimeRead: string[];
}

/**
 * Профиль воркера файловых инструментов (D-043): как у bash, но без сети вовсе и без записи
 * во временные папки — только рабочая папка (кроме `.git`/`.harness`). Запись наружу отклоняет ОС,
 * даже если проверка путей в `Workspace.resolve` пропустит ошибку.
 */
export function seatbeltWorkerProfile(workspace: string, opts: WorkerProfileOptions): string {
  const home = opts.home ?? homedir();
  const private_ = subpaths(["/Users", home]);
  const allowRead = subpaths([
    ...HOME_READ_ALLOW.map((d) => `${home}/${d}`),
    ...(opts.readAllow ?? []).map(realPath),
    ...opts.runtimeRead,
    ...worktreeGitDirs(workspace),
  ]);
  const secrets = subpaths(SECRET_DIRS.map((d) => `${home}/${d}`));
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    `(deny file-read* ${private_})`,
    `(allow file-read-metadata ${private_})`,
    CLOSED_RULES,
    `(allow file-read* ${allowRead})`,
    `(allow file-read* (subpath ${sbString(workspace)}))`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${sbString(workspace)}) (literal "/dev/null"))`,
    protectedWrites(workspace),
    ESCAPE_RULES,
    `(deny file-read* file-write* ${secrets})`,
    "",
  ].join("\n");
}

export function seatbeltSandbox(opts: SeatbeltOptions | string = {}): Sandbox {
  const o = typeof opts === "string" ? { home: opts } : opts;
  return {
    kind: "seatbelt",
    wrap: (command, workspace, temp, readAllow = []) => ({
      file: "/usr/bin/sandbox-exec",
      args: [
        "-p",
        seatbeltProfile(workspace, {
          ...o,
          temp: [...(o.temp ?? []), temp.temp, temp.cache],
          readAllow: [...(o.readAllow ?? []), ...readAllow],
        }),
        "/bin/bash",
        "-c",
        command,
      ],
    }),
  };
}

/** Без изоляции: только для платформ, где песочницы ещё нет. Карточка UI покажет sandbox: none. */
export const noSandbox: Sandbox = {
  kind: "none",
  wrap: (command) => ({ file: "/bin/bash", args: ["-c", command] }),
};

export function defaultSandbox(): Sandbox {
  return process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") ? seatbeltSandbox() : noSandbox;
}
