import { existsSync } from "node:fs";
import { homedir } from "node:os";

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

function sbString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Профиль: запись только в рабочую папку и системный temp, сеть закрыта, секреты не читаются. */
export function seatbeltProfile(workspace: string, home = homedir()): string {
  const secrets = SECRET_DIRS.map((d) => `(subpath ${sbString(`${home}/${d}`)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(allow network* (remote unix-socket))",
    `(deny file-read* ${secrets})`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${sbString(workspace)}) (subpath "/private/var/folders") (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
    "",
  ].join("\n");
}

export function seatbeltSandbox(home = homedir()): Sandbox {
  return {
    kind: "seatbelt",
    wrap: (command, workspace) => ({
      file: "/usr/bin/sandbox-exec",
      args: ["-p", seatbeltProfile(workspace, home), "/bin/bash", "-c", command],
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
