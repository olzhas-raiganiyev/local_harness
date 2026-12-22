import { spawn } from "node:child_process";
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

export function readDaemon(home = harnessHome()): DaemonConn | null {
  try {
    const d = JSON.parse(readFileSync(join(home, "daemon.json"), "utf8")) as DaemonFile;
    return alive(d.pid) ? { url: d.url, ticket: d.ticket } : null;
  } catch {
    return null;
  }
}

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
): Promise<DaemonConn> {
  const home = harnessHome();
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
