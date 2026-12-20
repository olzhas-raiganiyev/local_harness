import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname } from "node:path";

/**
 * Платформенный интерфейс песочницы (ARCHITECTURE §14). macOS — Seatbelt.
 * Правила allow/ask/deny и пакет `packages/sandbox` — P2-01; профиль тот же, что проверен в evals (D-014).
 */
export interface Sandbox {
  readonly kind: "seatbelt" | "none";
  /** Как запустить команду bash в рабочей папке. */
  wrap(command: string, workspace: string): { file: string; args: string[] };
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
 * Временные папки текущего пользователя: /private/var/folders/xx/<hash>/{T,C,0}.
 * Раньше запись была разрешена во всю /private/var/folders.
 */
export function userTempRoot(): string {
  try {
    return dirname(realpathSync(tmpdir()));
  } catch {
    return "/private/var/folders";
  }
}

export interface SeatbeltOptions {
  home?: string;
  /** Куда ещё можно писать, кроме рабочей папки (по умолчанию — временные папки пользователя). */
  tempRoot?: string;
  /** Дополнительные пути только для чтения (абсолютные). */
  readAllow?: string[];
}

function sbString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const subpaths = (paths: string[]) => paths.map((p) => `(subpath ${sbString(p)})`).join(" ");

/**
 * Профиль (порядок важен: в SBPL побеждает последнее совпавшее правило):
 * 1. сеть закрыта (кроме unix-сокетов);
 * 2. чтение содержимого в /Users и $HOME запрещено, метаданные (stat) — можно: иначе ломается разбор путей;
 * 3. чтение тулчейнов и рабочей папки разрешено;
 * 4. запись — только рабочая папка и временные папки пользователя;
 * 5. секреты запрещены последними — их не откроет ни одно разрешение выше.
 */
export function seatbeltProfile(workspace: string, opts: SeatbeltOptions | string = {}): string {
  const o = typeof opts === "string" ? { home: opts } : opts;
  const home = o.home ?? homedir();
  const private_ = subpaths(["/Users", home]);
  const allowRead = subpaths([...HOME_READ_ALLOW.map((d) => `${home}/${d}`), ...(o.readAllow ?? [])]);
  const secrets = subpaths(SECRET_DIRS.map((d) => `${home}/${d}`));
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(allow network* (remote unix-socket))",
    `(deny file-read* ${private_})`,
    `(allow file-read-metadata ${private_})`,
    `(allow file-read* ${allowRead})`,
    `(allow file-read* (subpath ${sbString(workspace)}))`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${sbString(workspace)}) (subpath ${sbString(o.tempRoot ?? userTempRoot())}) (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
    `(deny file-read* file-write* ${secrets})`,
    "",
  ].join("\n");
}

export function seatbeltSandbox(opts: SeatbeltOptions | string = {}): Sandbox {
  return {
    kind: "seatbelt",
    wrap: (command, workspace) => ({
      file: "/usr/bin/sandbox-exec",
      args: ["-p", seatbeltProfile(workspace, opts), "/bin/bash", "-c", command],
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
