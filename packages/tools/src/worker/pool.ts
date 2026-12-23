import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { seatbeltWorkerProfile } from "../sandbox.js";
import { ToolError, type ToolOutcome } from "../types.js";

export interface WorkerRequest {
  name: string;
  args: Record<string, unknown>;
  cwd: string;
  readRoots?: string[];
  documentsEnv?: string;
  vision?: boolean;
}

interface Pending {
  resolve: (o: ToolOutcome) => void;
  reject: (e: Error) => void;
}

interface Worker {
  child: ChildProcessWithoutNullStreams;
  pending: Map<number, Pending>;
  buf: string;
  lastUsed: number;
}

export interface FileWorkerPoolOptions {
  /** Под Seatbelt (macOS) или обычным дочерним процессом (тесты на других ОС). */
  seatbelt: boolean;
  /** Дополнительные пути только для чтения в профиле (сброшенный вывод инструментов). */
  readAllow?: string[];
  /** Сколько воркеров держать одновременно (по одному на папку), старые закрываются. */
  max?: number;
  /** Включить тестовую операцию записи в обход проверок путей (тесты K3). */
  probe?: boolean;
}

/** Путь к собранной точке входа воркера: из dist, даже если хост загружен из src (тесты). */
export function workerEntry(): string {
  const here = fileURLToPath(new URL("./main.js", import.meta.url));
  if (existsSync(here)) return here;
  const fromDist = here.replace(`${join("src", "worker")}`, join("dist", "worker"));
  if (existsSync(fromDist)) return fromDist;
  throw new Error(`Воркер файловых инструментов не собран: нет ${fromDist}. Запусти pnpm build.`);
}

/** Корень пакета (папка с package.json) для файла модуля. */
function packageRoot(file: string): string {
  let d = dirname(file);
  while (d !== dirname(d)) {
    if (existsSync(join(d, "package.json"))) return d;
    d = dirname(d);
  }
  return dirname(file);
}

/** Что воркеру нужно читать, кроме рабочей папки: node, свой пакет и его зависимости. */
export function runtimeReadPaths(entry: string): string[] {
  const out = new Set<string>();
  const node = realpathSync(process.execPath);
  out.add(dirname(dirname(node)));
  out.add(realpathSync(packageRoot(entry)));
  for (const dep of ["zod", "diff"]) {
    try {
      // корень по имени: у пакетов бывают вложенные package.json (diff/libesm)
      let d = realpathSync(fileURLToPath(import.meta.resolve(dep)));
      while (d !== dirname(d) && !(basename(d) === dep && basename(dirname(d)) === "node_modules"))
        d = dirname(d);
      if (d !== dirname(d)) out.add(d);
    } catch {
      // зависимость не найдена — воркер упадёт с понятной ошибкой импорта
    }
  }
  return [...out];
}

/**
 * Пул воркеров по рабочим папкам (D-043). Простаивающий воркер не держит процесс хоста
 * (unref); пока есть запросы — держит. Упавший воркер перезапускается на следующем вызове.
 */
export class FileWorkerPool {
  private readonly workers = new Map<string, Worker>();
  private readonly entry: string;
  private readonly runtime: string[];
  private seq = 0;

  private readonly opts: FileWorkerPoolOptions;

  constructor(opts: FileWorkerPoolOptions) {
    this.opts = opts;
    this.entry = workerEntry();
    this.runtime = runtimeReadPaths(this.entry);
  }

  get seatbelt(): boolean {
    return this.opts.seatbelt;
  }

  /** Профиль Seatbelt для папки (для отладки и тестов). */
  profile(root: string): string {
    return seatbeltWorkerProfile(root, {
      runtimeRead: this.runtime,
      ...(this.opts.readAllow ? { readAllow: this.opts.readAllow } : {}),
    });
  }

  run(root: string, req: WorkerRequest, signal: AbortSignal): Promise<ToolOutcome> {
    return this.send(root, req, signal);
  }

  /** Тестовая запись в обход проверок путей: доказывает, что наружу не пускает ОС. */
  probeWrite(root: string, path: string): Promise<ToolOutcome> {
    return this.send(root, { probe: { write: path } }, new AbortController().signal);
  }

  private send(root: string, payload: object, signal: AbortSignal): Promise<ToolOutcome> {
    const w = this.get(root);
    const id = ++this.seq;
    return new Promise<ToolOutcome>((resolve, reject) => {
      if (signal.aborted) return reject(abortError());
      const onAbort = () => {
        w.pending.delete(id);
        this.idle(w);
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      w.pending.set(id, {
        resolve: (o) => {
          signal.removeEventListener("abort", onAbort);
          resolve(o);
        },
        reject: (e) => {
          signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      });
      this.busy(w);
      w.lastUsed = Date.now();
      w.child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    });
  }

  private get(root: string): Worker {
    const existing = this.workers.get(root);
    if (existing && existing.child.exitCode === null && !existing.child.killed) return existing;
    this.evict();
    const env: NodeJS.ProcessEnv = {
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      HOME: homedir(),
      LANG: "en_US.UTF-8",
      // в собранном приложении process.execPath — бинарник Electron: без этого он откроет окно (D-059)
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      ...(this.opts.probe ? { HARNESS_WORKER_PROBE: "1" } : {}),
    };
    // папка запуска хоста обычно в $HOME и закрыта профилем: process.cwd() в воркере дал бы EPERM (BUG-023)
    const cwd = "/";
    const child = this.opts.seatbelt
      ? spawn("/usr/bin/sandbox-exec", ["-p", this.profile(root), process.execPath, this.entry], { env, cwd })
      : spawn(process.execPath, [this.entry], { env, cwd });
    const w: Worker = { child, pending: new Map(), buf: "", lastUsed: Date.now() };
    let stderr = "";
    child.stderr.on("data", (b: Buffer) => {
      stderr = (stderr + b.toString("utf8")).slice(-2000);
    });
    // куски режутся по байтам: без setEncoding буква на границе куска портится (BUG-029)
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s: string) => {
      w.buf += s;
      let nl = w.buf.indexOf("\n");
      while (nl >= 0) {
        const line = w.buf.slice(0, nl);
        w.buf = w.buf.slice(nl + 1);
        this.onLine(w, line);
        nl = w.buf.indexOf("\n");
      }
    });
    child.on("exit", (code, sig) => {
      const why = `воркер файловых инструментов завершился (${sig ?? code})${stderr ? `: ${stderr.trim()}` : ""}`;
      for (const p of w.pending.values()) p.reject(new Error(why));
      w.pending.clear();
      if (this.workers.get(root) === w) this.workers.delete(root);
    });
    child.on("error", (e) => {
      for (const p of w.pending.values()) p.reject(e);
      w.pending.clear();
    });
    this.workers.set(root, w);
    this.idle(w);
    return w;
  }

  private onLine(w: Worker, line: string): void {
    let msg: {
      id: number;
      outcome?: ToolOutcome;
      error?: { message: string; tool?: boolean; code?: string };
    };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const p = w.pending.get(msg.id);
    if (!p) return;
    w.pending.delete(msg.id);
    if (msg.outcome) p.resolve(msg.outcome);
    else {
      const e = msg.error?.tool
        ? new ToolError(msg.error.message)
        : new Error(msg.error?.message ?? "ошибка воркера");
      if (msg.error?.code) (e as NodeJS.ErrnoException).code = msg.error.code;
      p.reject(e);
    }
    if (w.pending.size === 0) this.idle(w);
  }

  private busy(w: Worker): void {
    w.child.ref();
    (w.child.stdout as unknown as { ref?: () => void }).ref?.();
  }

  private idle(w: Worker): void {
    if (w.pending.size > 0) return;
    w.child.unref();
    (w.child.stdout as unknown as { unref?: () => void }).unref?.();
    (w.child.stderr as unknown as { unref?: () => void }).unref?.();
    (w.child.stdin as unknown as { unref?: () => void }).unref?.();
  }

  private evict(): void {
    const max = this.opts.max ?? 8;
    while (this.workers.size >= max) {
      let oldest: [string, Worker] | undefined;
      for (const e of this.workers) {
        if (e[1].pending.size > 0) continue; // занятый не трогаем
        if (!oldest || e[1].lastUsed < oldest[1].lastUsed) oldest = e;
      }
      if (!oldest) return;
      this.workers.delete(oldest[0]);
      oldest[1].child.kill();
    }
  }

  dispose(): void {
    for (const w of this.workers.values()) w.child.kill();
    this.workers.clear();
  }
}

function abortError(): Error {
  const e = new Error("Прервано");
  e.name = "AbortError";
  return e;
}
