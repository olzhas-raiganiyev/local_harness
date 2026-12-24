import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Desktop не импортирует core (правило слоёв): демон — отдельный процесс `harness daemon`,
 * связь только по протоколу. Здесь — найти живой демон или запустить его системным node ≥ 26
 * (внутри Electron Node 24, ядру нужен 26: node:sqlite, fs.glob).
 */
export interface DaemonConn {
  url: string;
  ticket: string;
}

interface DaemonFile extends DaemonConn {
  pid: number;
  /** Нет у сборок до BUG-034. */
  build?: string;
}

export function harnessHome(): string {
  return process.env.HARNESS_HOME ?? join(homedir(), ".harness");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function daemonFile(home: string): DaemonFile | null {
  try {
    const d = JSON.parse(readFileSync(join(home, "daemon.json"), "utf8")) as DaemonFile;
    return alive(d.pid) ? d : null;
  } catch {
    return null;
  }
}

export function readDaemon(home = harnessHome()): DaemonConn | null {
  const d = daemonFile(home);
  return d && { url: d.url, ticket: d.ticket };
}

/** Отпечаток CLI: тот же расчёт демон пишет в daemon.json. */
export function buildOf(cli: string): string {
  return createHash("sha256").update(readFileSync(cli)).digest("hex").slice(0, 16);
}

/**
 * Pid демона другой версии (BUG-034): окно новой сборки молча работало бы со старым ядром.
 * Команду процесса сверяем: после падения демона его pid мог достаться чужой программе.
 */
export function staleDaemon(cli: string, home = harnessHome()): number | null {
  const d = daemonFile(home);
  if (!d || !existsSync(cli) || d.build === buildOf(cli)) return null;
  try {
    const cmd = execFileSync("/bin/ps", ["-p", String(d.pid), "-o", "command="], { encoding: "utf8" }).trim();
    return /\.m?js daemon\b/.test(cmd) ? d.pid : null;
  } catch {
    return null;
  }
}

/** Мягкая остановка: демон сам закрывает ходы и базу. Силой не завершаем. */
async function stopDaemon(pid: number, timeoutMs = 10_000): Promise<void> {
  process.kill(pid, "SIGTERM");
  const until = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() > until) throw new Error(`Прежний фоновый процесс (pid ${pid}) не остановился`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Демоны другой версии, которые человек решил оставить: второй раз не спрашиваем. */
const kept = new Set<number>();

/** CLI из монорепо: apps/desktop/dist/main → apps/cli/dist/main.js. Переопределяется HARNESS_CLI. */
export function cliPath(): string {
  return process.env.HARNESS_CLI ?? resolve(import.meta.dirname, "../../../cli/dist/main.js");
}

/** Чем запускать демон. По умолчанию — системный node и CLI из монорепо (разработка). */
export interface DaemonLaunch {
  cli: string;
  node: string;
  /** Добавить к окружению: в собранном приложении — ELECTRON_RUN_AS_NODE (D-059). */
  env?: Record<string, string>;
}

export function devLaunch(): DaemonLaunch {
  return { cli: cliPath(), node: process.env.HARNESS_NODE ?? "node" };
}

/**
 * Собранное приложение: CLI-бандл в Resources/cli, а node — сам бинарник Electron в режиме node
 * (D-059). Пользователю не нужен ни node 26, ни монорепо.
 */
export function packagedLaunch(resourcesPath: string, execPath: string): DaemonLaunch {
  return {
    cli: process.env.HARNESS_CLI ?? join(resourcesPath, "cli", "harness.mjs"),
    node: execPath,
    env: { ELECTRON_RUN_AS_NODE: "1" },
  };
}

export async function ensureDaemon(
  launch: DaemonLaunch = devLaunch(),
  timeoutMs = 15_000,
  /** Работает демон другой версии: true — перезапустить, false — оставить как есть. */
  askReplace: () => Promise<boolean> = async () => false,
): Promise<DaemonConn> {
  const home = harnessHome();
  const stale = staleDaemon(launch.cli, home);
  if (stale !== null && !kept.has(stale)) {
    if (await askReplace()) await stopDaemon(stale);
    else kept.add(stale);
  }
  const running = readDaemon(home);
  if (running) return running;
  const { cli, node } = launch;
  if (!existsSync(cli)) throw new Error(`Не найден CLI харнесса: ${cli}. Собери проект: pnpm build`);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const logPath = join(home, "daemon.log");
  // в ошибку — только то, что написал этот запуск: старые попытки не повторяются
  const logStart = existsSync(logPath) ? statSync(logPath).size : 0;
  const log = openSync(logPath, "a");
  const child = spawn(node, [cli, "daemon"], {
    detached: true,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      ...launch.env,
      PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? "/usr/bin:/bin"}`,
    },
  });
  let exitCode: number | null = null;
  child.on("exit", (c) => {
    exitCode = c;
  });
  child.unref();
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const d = readDaemon(home);
    if (d) return d;
    if (exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const tail = existsSync(logPath) ? logTail(readFileSync(logPath).subarray(logStart).toString("utf8")) : "";
  throw new Error(`Демон не запустился${exitCode !== null ? ` (код ${exitCode})` : ""}. ${tail}`);
}

/** Последние строки лога без повторов (CLI печатает одну и ту же ошибку дважды). */
export function logTail(text: string, max = 3): string {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return [...new Set(lines)].slice(-max).join("\n");
}
