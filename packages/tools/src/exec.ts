import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { docpyBin, docpyEnv, documentsProject } from "./documents.js";
import type { Sandbox } from "./sandbox.js";
import { type AgentTemp, agentTemp, agentTempEnv } from "./temp.js";

const MAX_CAPTURE = 2 * 1024 * 1024;

export interface CommandResult {
  code: number;
  output: string;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  /** Сколько символов вывода не влезло в буфер. */
  dropped: number;
}

export interface CommandOptions {
  command: string;
  cwd: string;
  sandbox: Sandbox;
  timeoutMs: number;
  /** Чья временная папка: id треда. Без него — своя на рабочую папку. */
  tempKey?: string;
  /** Python-окружение документов: в команде появляется `docpy` (P4-04). */
  documentsEnv?: string;
  /** Что ещё можно читать, кроме рабочей папки. */
  readAllow?: string[];
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
}

/** Минимальное окружение процесса агента: ни токенов, ни настроек из окружения демона. */
export const commandEnv = (temp: AgentTemp, documentsEnv?: string): Record<string, string> => ({
  PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin${documentsEnv ? `:${docpyBin()}` : ""}`,
  HOME: homedir(),
  LANG: "en_US.UTF-8",
  LC_ALL: "en_US.UTF-8",
  ...agentTempEnv(temp),
  ...(documentsEnv ? docpyEnv(documentsEnv) : {}),
  PYTHONDONTWRITEBYTECODE: "1",
  TERM: "dumb",
  NO_COLOR: "1",
});

/**
 * Запуск команды bash в песочнице: своя группа процессов (по таймауту/прерыванию убивается всё дерево),
 * stdout и stderr вперемешку, минимальное окружение. Общий код для инструмента bash и грейдеров evals.
 */
export async function runCommand(opts: CommandOptions): Promise<CommandResult> {
  const temp = agentTemp(opts.tempKey ?? `cwd:${opts.cwd}`);
  const { file, args } = opts.sandbox.wrap(opts.command, opts.cwd, temp, [
    ...(opts.documentsEnv ? [opts.documentsEnv, documentsProject()] : []),
    ...(opts.readAllow ?? []),
  ]);
  const started = Date.now();
  const child = spawn(file, args, {
    cwd: opts.cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: commandEnv(temp, opts.documentsEnv),
  });
  let output = "";
  let dropped = 0;
  const onData = (s: string) => {
    opts.onOutput?.(s);
    if (output.length < MAX_CAPTURE) output += s;
    else dropped += s.length;
  };
  // куски режутся по байтам: без setEncoding буква на границе куска портится (BUG-029)
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);

  let timedOut = false;
  let aborted = false;
  const killTree = () => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // уже завершился
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    killTree();
  }, opts.timeoutMs);
  const onAbort = () => {
    aborted = true;
    killTree();
  };
  if (opts.signal?.aborted) onAbort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  const code = await new Promise<number>((resolve) => {
    child.on("error", (e) => {
      output += `\nне удалось запустить: ${e.message}`;
      resolve(127);
    });
    child.on("close", (c, sig) => resolve(c ?? (sig ? 128 + signalNumber(sig) : 1)));
  });
  clearTimeout(timer);
  opts.signal?.removeEventListener("abort", onAbort);
  return { code, output, timedOut, aborted, durationMs: Date.now() - started, dropped };
}

function signalNumber(sig: NodeJS.Signals): number {
  return sig === "SIGKILL" ? 9 : sig === "SIGTERM" ? 15 : sig === "SIGINT" ? 2 : 1;
}
