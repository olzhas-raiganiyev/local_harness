import { accessSync, chmodSync, constants, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import * as pty from "node-pty";

/**
 * Встроенный терминал (P2-10): shell в псевдотерминале node-pty в main-процессе Electron.
 * Ядро не участвует — терминал принадлежит пользователю, а не агенту, поэтому слои не нарушаются
 * и песочница агента сюда не относится. Рендерер получает только id сессии и поток байтов.
 */

export type TerminalEvent =
  { type: "data"; id: string; data: string } | { type: "exit"; id: string; code: number; signal?: number };

export interface OpenRequest {
  cwd: string;
  cols: number;
  rows: number;
}

export interface OpenResult {
  id: string;
  shell: string;
  cwd: string;
}

export interface TerminalOptions {
  /** Сколько сессий может держать одно окно. */
  maxSessions?: number;
  /** Окно склейки вывода, мс: меньше IPC-сообщений при потоке вроде `cat` большого файла. */
  flushMs?: number;
  /** Порог склейки: при таком объёме буфер уходит сразу. */
  flushBytes?: number;
  shell?: string;
  shellArgs?: string[];
  env?: NodeJS.ProcessEnv;
}

export class TerminalError extends Error {}

interface Session {
  id: string;
  owner: number;
  proc: pty.IPty;
  buf: string[];
  size: number;
  timer: ReturnType<typeof setTimeout> | null;
  exited: boolean;
}

/** Переменные, которые не должны утечь в shell пользователя: служебные для Electron и dev-сервера. */
const DROP_ENV = /^(ELECTRON_|VITE_|NODE_OPTIONS$)/;

export function shellEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !DROP_ENV.test(k)) env[k] = v;
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.TERM_PROGRAM = "local_harness";
  // приложение из Dock стартует без LANG: без него zsh и git портят кириллицу
  if (!env.LANG && !env.LC_ALL) env.LANG = "en_US.UTF-8";
  return env;
}

export function defaultShell(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SHELL) return env.SHELL;
  try {
    const s = userInfo().shell;
    if (s) return s;
  } catch {
    // нет записи в passwd — ниже запасной вариант
  }
  return process.platform === "win32" ? "powershell.exe" : "/bin/zsh";
}

/**
 * В npm-пакете node-pty 1.1.0 у `spawn-helper` нет бита исполнения, и любой spawn падает с
 * «posix_spawnp failed» (BUG-018). Чиним один раз при первом открытии.
 */
let helperChecked = false;
export function ensureSpawnHelper(): void {
  if (helperChecked || process.platform === "win32") return;
  helperChecked = true;
  // в собранном .app пакет лежит в app.asar, а бинарники — в app.asar.unpacked (как ищет сам node-pty)
  const root = dirname(createRequire(import.meta.url).resolve("node-pty/package.json")).replace(
    /\bapp\.asar(?=\/|$)/,
    "app.asar.unpacked",
  );
  const candidates = [
    join(root, "build", "Release", "spawn-helper"),
    join(root, "build", "Debug", "spawn-helper"),
    join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
  ];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      accessSync(p, constants.X_OK);
    } catch {
      try {
        chmodSync(p, 0o755);
      } catch {
        // только для чтения (чужая установка) — spawn сам скажет понятную ошибку
      }
    }
  }
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
}

export class TerminalHost {
  private readonly sessions = new Map<string, Session>();
  private seq = 0;
  private readonly maxSessions: number;
  private readonly flushMs: number;
  private readonly flushBytes: number;
  private readonly send: (owner: number, ev: TerminalEvent) => void;
  private readonly opts: TerminalOptions;

  constructor(send: (owner: number, ev: TerminalEvent) => void, opts: TerminalOptions = {}) {
    this.send = send;
    this.opts = opts;
    this.maxSessions = opts.maxSessions ?? 8;
    this.flushMs = opts.flushMs ?? 8;
    this.flushBytes = opts.flushBytes ?? 64 * 1024;
  }

  open(owner: number, req: OpenRequest): OpenResult {
    const cwd = req?.cwd;
    if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new TerminalError("Нужен абсолютный путь папки");
    let dir = false;
    try {
      dir = statSync(cwd).isDirectory();
    } catch {
      dir = false;
    }
    if (!dir) throw new TerminalError(`Папки нет: ${cwd}`);
    const mine = [...this.sessions.values()].filter((s) => s.owner === owner).length;
    if (mine >= this.maxSessions) throw new TerminalError(`Не больше ${this.maxSessions} терминалов на окно`);

    ensureSpawnHelper();
    const shell = this.opts.shell ?? defaultShell(this.opts.env);
    // -l: приложение из Dock получает урезанный PATH; login-shell читает профиль пользователя
    const args = this.opts.shellArgs ?? (process.platform === "win32" ? [] : ["-l"]);
    const proc = pty.spawn(shell, args, {
      name: "xterm-256color",
      cwd,
      cols: clamp(req.cols, 2, 1000, 80),
      rows: clamp(req.rows, 1, 500, 24),
      env: shellEnv(this.opts.env ?? process.env),
    });
    const id = `term_${++this.seq}_${proc.pid}`;
    const s: Session = { id, owner, proc, buf: [], size: 0, timer: null, exited: false };
    this.sessions.set(id, s);
    proc.onData((chunk) => this.push(s, chunk));
    proc.onExit(({ exitCode, signal }) => {
      s.exited = true;
      this.flush(s);
      this.sessions.delete(id);
      this.send(owner, { type: "exit", id, code: exitCode, ...(signal ? { signal } : {}) });
    });
    return { id, shell, cwd };
  }

  write(owner: number, id: string, data: string): void {
    const s = this.own(owner, id);
    if (s && typeof data === "string") s.proc.write(data);
  }

  resize(owner: number, id: string, cols: number, rows: number): void {
    const s = this.own(owner, id);
    if (!s) return;
    try {
      s.proc.resize(clamp(cols, 2, 1000, 80), clamp(rows, 1, 500, 24));
    } catch {
      // процесс уже завершился между событиями — размер не важен
    }
  }

  close(owner: number, id: string): void {
    const s = this.own(owner, id);
    if (s) this.kill(s);
  }

  /** Окно закрыто или перезагружено: его shell'ы больше никто не читает. */
  closeOwner(owner: number): void {
    for (const s of [...this.sessions.values()]) if (s.owner === owner) this.kill(s);
  }

  dispose(): void {
    for (const s of [...this.sessions.values()]) this.kill(s);
  }

  count(owner?: number): number {
    return [...this.sessions.values()].filter((s) => owner === undefined || s.owner === owner).length;
  }

  /** Чужое окно не может писать в сессию или закрыть её. */
  private own(owner: number, id: string): Session | undefined {
    const s = typeof id === "string" ? this.sessions.get(id) : undefined;
    return s && s.owner === owner && !s.exited ? s : undefined;
  }

  private kill(s: Session): void {
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    this.sessions.delete(s.id);
    s.exited = true;
    try {
      s.proc.kill();
    } catch {
      // уже завершился
    }
  }

  private push(s: Session, chunk: string): void {
    s.buf.push(chunk);
    s.size += chunk.length;
    if (s.size >= this.flushBytes) this.flush(s);
    else if (!s.timer) s.timer = setTimeout(() => this.flush(s), this.flushMs);
  }

  private flush(s: Session): void {
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    if (!s.buf.length) return;
    const data = s.buf.join("");
    s.buf = [];
    s.size = 0;
    this.send(s.owner, { type: "data", id: s.id, data });
  }
}
