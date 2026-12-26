import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@harness/protocol";
import { type ApprovalMode, type Harness, type HarnessOptions, openHarness } from "../harness.js";
import { Journal } from "../journal.js";
import { loadLearnOptions } from "../learn.js";
import { loadMemoryOptions } from "../memory.js";
import { loadNudgeOptions } from "../nudges.js";
import { envSecrets } from "../redact.js";
import { loadSkillsOptions, withBuiltinSkills } from "../skills.js";
import { loadWebOptions } from "../web.js";
import { BrowserBroker } from "./browser-broker.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./rpc-server.js";
import { listenWebSocket } from "./ws.js";

/** Шагов на одно сообщение в приложении: на 25 задача с ценами из нескольких магазинов обрывалась (P6-01). */
export const APP_MAX_STEPS = 60;

/** Что демон публикует для клиентов: ~/.harness/daemon.json (права 600). */
export interface DaemonInfo {
  pid: number;
  port: number;
  url: string;
  ticket: string;
  protocol: string;
  /** Отпечаток CLI, из которого запущен демон: приложение узнаёт по нему чужую версию (BUG-034). */
  build?: string;
  model: string;
  startedAt: string;
}

export function daemonInfoPath(home: string): string {
  return join(home, "daemon.json");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Живой демон или null (устаревший файл после kill -9 не считается). */
export function readDaemonInfo(home: string): DaemonInfo | null {
  try {
    const info = JSON.parse(readFileSync(daemonInfoPath(home), "utf8")) as DaemonInfo;
    return alive(info.pid) ? info : null;
  } catch {
    return null;
  }
}

export interface DaemonOptions {
  home: string;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  approval?: ApprovalMode;
  port?: number;
  /** Подмена частей харнесса (тесты). */
  harness?: Partial<HarnessOptions>;
}

export interface Daemon {
  info: DaemonInfo;
  harness: Harness;
  server: RpcServer;
  stop(): Promise<void>;
}

/** Тот же расчёт — в apps/desktop/src/main/daemon.ts: общий код запрещает правило слоёв. */
function cliBuild(cli = process.argv[1]): { build?: string } {
  try {
    return {
      build: createHash("sha256")
        .update(readFileSync(cli ?? ""))
        .digest("hex")
        .slice(0, 16),
    };
  } catch {
    return {};
  }
}

/**
 * harnessd: один процесс на машину, к нему подключаются UI, CLI и будущие клиенты.
 * После kill -9 следующий запуск восстанавливает осиротевшие ходы (runner.start → recover).
 */
export async function startDaemon(opts: DaemonOptions): Promise<Daemon> {
  mkdirSync(opts.home, { recursive: true, mode: 0o700 });
  const existing = readDaemonInfo(opts.home);
  if (existing && existing.pid !== process.pid) {
    throw new Error(`Демон уже запущен (pid ${existing.pid}, ${existing.url})`);
  }
  const approvals = new ApprovalBroker();
  const questions = new QuestionBroker();
  const browser = new BrowserBroker();
  const memory = loadMemoryOptions(opts.home);
  const ticket = randomBytes(24).toString("base64url");
  const journal = new Journal({
    dir: join(opts.home, "logs"),
    server: opts.baseUrl,
    secrets: [ticket, ...(opts.apiKey ? [opts.apiKey] : []), ...envSecrets(process.env)],
  });
  const harness = await openHarness({
    baseUrl: opts.baseUrl,
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    waitForModel: true,
    dbPath: join(opts.home, "state.db"),
    approval: opts.approval ?? "ask-bash",
    requestApproval: approvals.request,
    askUser: questions.request,
    subagents: true,
    memory,
    sessionSearch: memory !== false,
    skills: withBuiltinSkills(loadSkillsOptions(opts.home)),
    nudges: loadNudgeOptions(opts.home),
    learn: loadLearnOptions(opts.home),
    web: { browser, ...loadWebOptions(opts.home) },
    journal,
    maxSteps: APP_MAX_STEPS,
    ...opts.harness,
  }).catch((e: unknown) => {
    journal.failure(e, { where: "app" });
    throw e;
  });
  const server = new RpcServer(harness, approvals, questions, browser);
  const { turns: recovered } = harness.runner.start();
  journal.write({
    kind: "start",
    ...(harness.model ? { model: harness.model } : {}),
    server: journal.server,
    protocol: PROTOCOL_VERSION,
    recovered,
  });
  // процесс всё равно упадёт: здесь только запись о причине
  const crash = (e: unknown) => journal.failure(e, { where: "app" });
  process.on("uncaughtExceptionMonitor", crash);
  const ws = await listenWebSocket(server, {
    ticket,
    ...(opts.port !== undefined ? { port: opts.port } : {}),
  });
  const info: DaemonInfo = {
    pid: process.pid,
    port: ws.port,
    url: ws.url,
    ticket,
    protocol: PROTOCOL_VERSION,
    ...cliBuild(),
    model: harness.model,
    startedAt: new Date().toISOString(),
  };
  server.schedules.start();
  server.startLearning();
  const file = daemonInfoPath(opts.home);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
  let stopped = false;
  return {
    info: { ...info },
    harness,
    server,
    async stop() {
      if (stopped) return;
      stopped = true;
      process.off("uncaughtExceptionMonitor", crash);
      server.close();
      await ws.close();
      await harness.close();
      const current = readDaemonInfo(opts.home);
      if (!current || current.pid === process.pid) rmSync(file, { force: true });
    },
  };
}
