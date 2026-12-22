import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Временные папки агента (BUG-022, D-062): своя пара на тред вместо общих T и C пользователя.
 * Имя — хэш ключа: по нему не узнать id треда, а уборка узнаёт только свои папки.
 */
export interface AgentTemp {
  /** Временные файлы (`TMPDIR`). */
  temp: string;
  /** Кэш программ (модули clang). */
  cache: string;
  /** Имя папки: одинаковое в T и C. */
  name: string;
}

const PREFIX = "harness-bash-";
const OWN = /^harness-bash-[0-9a-f]{16}$/;
const KEEP_MS = 3 * 86_400_000;

/**
 * Системные T и C пользователя. Спрашиваем у ОС, а не берём `TMPDIR`: демон можно запустить без него,
 * а clang и mktemp всё равно пойдут в системные.
 */
let bases: { temp: string; cache: string } | undefined;
function baseDirs(): { temp: string; cache: string } {
  if (bases) return bases;
  const conf = (name: string) =>
    realpathSync(execFileSync("/usr/bin/getconf", [name], { encoding: "utf8" }).trim());
  try {
    if (process.platform !== "darwin") throw new Error("только macOS");
    bases = { temp: conf("DARWIN_USER_TEMP_DIR"), cache: conf("DARWIN_USER_CACHE_DIR") };
  } catch {
    const t = realpathSync(tmpdir());
    bases = { temp: t, cache: t };
  }
  pruneAgentTemp([bases.temp, bases.cache]);
  return bases;
}

/** Папки для ключа (id треда); создаёт их и отмечает время использования. */
export function agentTemp(key: string): AgentTemp {
  const b = baseDirs();
  const name = PREFIX + createHash("sha256").update(key).digest("hex").slice(0, 16);
  const out = { temp: join(b.temp, name), cache: join(b.cache, name), name };
  ensureDir(out.temp);
  ensureDir(out.cache);
  return out;
}

/** Агент может подменить свою папку ссылкой — тогда создаём заново (сама ссылка удаляется, не цель). */
function ensureDir(dir: string): void {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) rmSync(dir, { force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = new Date();
  utimesSync(dir, now, now);
}

/** Убрать папки тредов, которыми не пользовались 3 дня. C система сама не чистит. */
export function pruneAgentTemp(dirs: string[]): void {
  for (const base of new Set(dirs)) {
    try {
      for (const name of readdirSync(base)) {
        if (!OWN.test(name)) continue;
        const dir = join(base, name);
        if (Date.now() - lstatSync(dir).mtimeMs > KEEP_MS) rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      // уборка необязательна: не мешаем команде
    }
  }
}

/**
 * Окружение, которое ведёт программы в папки треда. Одного `TMPDIR` мало:
 * - `xcrun` (а через него `/usr/bin/git`, `python3`, `make`) хранит кэш путей в T — `xcrun_db`;
 * - clang и swiftc пишут модули в C — `DIRHELPER_USER_DIR_SUFFIX` (libc) сдвигает её;
 * - `/usr/bin/mktemp` без шаблона не смотрит на `TMPDIR` — функция bash добавляет `-p`.
 */
export function agentTempEnv(t: AgentTemp): Record<string, string> {
  if (process.platform !== "darwin") return { TMPDIR: t.temp };
  return {
    TMPDIR: t.temp,
    DIRHELPER_USER_DIR_SUFFIX: t.name,
    xcrun_db: join(t.temp, "xcrun_db"),
    "BASH_FUNC_mktemp%%": MKTEMP,
  };
}

const MKTEMP =
  '() { local a t= p=1; for a in "$@"; do case $a in --tmpdir*) t=1;; --*) ;; -*[tp]*) t=1;; -*) ;; *) p=;; esac; done; ' +
  'if [ -n "$t$p" ]; then /usr/bin/mktemp -p "$TMPDIR" "$@"; else /usr/bin/mktemp "$@"; fi; }';
