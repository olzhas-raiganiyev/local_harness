import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { copyFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { modelFiles, whisperModel } from "./audio.js";
import { documentsProject, envPython, shellQuote } from "./documents.js";
import { commandEnv } from "./exec.js";
import type { Sandbox } from "./sandbox.js";
import { type AgentTemp, agentTemp } from "./temp.js";

/**
 * Диктовка (U-02, D-102). В отличие от расшифровки файлов, Whisper здесь ждёт в памяти: окно просит его
 * приготовиться, когда человек нажал на микрофон, и к концу фразы модель уже загружена. Минуту никто не
 * просит — процесс кончается, и память свободна. Работает в песочнице без сети, запись остаётся на Mac.
 */
export type Dictated = { text: string } | DictationProblem;
export interface DictationProblem {
  problem: string;
  /** Чего не хватает. */
  need?: "audio";
}

const IDLE_MS = 60_000;
/** Час речи — меньше минуты; окно ждёт ответа 150 с. */
const ANSWER_MS = 140_000;
/** Час записи 16 кГц — 115 МБ. */
const MAX_FILE = 130 * 1024 * 1024;

export interface DictationOptions {
  sandbox: Sandbox;
  documentsEnv?: string;
  /** Сколько держать модель без дела. */
  idleMs?: number;
}

interface Answer {
  id?: number;
  text?: string;
  error?: string;
}

/** Процесс с моделью и вопросы, на которые он ещё не ответил. */
interface Live {
  child: ChildProcess;
  temp: AgentTemp;
  waiting: Map<number, (a: Answer) => void>;
  /** Последнее, что он написал об ошибке. */
  words: string;
}

export class Dictation {
  private readonly o: DictationOptions;
  private live: Live | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private busy = 0;
  private n = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(o: DictationOptions) {
    this.o = o;
  }

  /** Модель сейчас в памяти. */
  get loaded(): boolean {
    return this.live !== undefined;
  }

  /** Загрузить модель заранее; пока идёт запись, окно повторяет просьбу, чтобы её не выгрузили. */
  prepare(): DictationProblem | Record<string, never> {
    const live = this.start();
    if ("problem" in live) return live;
    this.rest();
    return {};
  }

  /** Что сказано в записи. Пустой текст — речи не слышно. `hint` — названия, которые могли прозвучать. */
  text(path: string, hint = ""): Promise<Dictated> {
    const job = this.queue.then(() => this.recognize(path, hint));
    this.queue = job.catch(() => {});
    return job;
  }

  close(): void {
    clearTimeout(this.idle);
    if (this.live) kill(this.live.child);
  }

  private async recognize(path: string, hint: string): Promise<Dictated> {
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) return { problem: "Запись не сохранилась." };
    if (st.size > MAX_FILE) return { problem: "Запись длиннее часа. Вложи её файлом." };
    const live = this.start();
    if ("problem" in live) return live;
    this.busy++;
    clearTimeout(this.idle);
    const id = ++this.n;
    const audio = join(live.temp.temp, `${id}.wav`);
    try {
      // процесс видит только свою папку
      await copyFile(path, audio);
      const a = await this.ask(live, id, { id, audio, hint });
      if (a.text !== undefined) return { text: a.text.trim() };
      return { problem: a.error ?? "Распознавание не ответило." };
    } catch (e) {
      return { problem: `Не удалось распознать запись: ${(e as Error).message}` };
    } finally {
      await rm(audio, { force: true }).catch(() => {});
      this.busy--;
      this.rest();
    }
  }

  private ask(live: Live, id: number, body: object): Promise<Answer> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve({ error: "Распознавание идёт слишком долго. Вложи запись файлом." });
        kill(live.child);
      }, ANSWER_MS);
      live.waiting.set(id, (a) => {
        clearTimeout(timer);
        live.waiting.delete(id);
        resolve(a);
      });
      if (this.live !== live) return void live.waiting.get(id)?.({ error: gone(live) });
      live.child.stdin?.write(`${JSON.stringify(body)}\n`);
    });
  }

  /** Отсчёт до выгрузки — с последней просьбы. */
  private rest(): void {
    clearTimeout(this.idle);
    if (this.busy || !this.live) return;
    const { child } = this.live;
    this.idle = setTimeout(() => kill(child), this.o.idleMs ?? IDLE_MS);
    this.idle.unref();
  }

  private start(): Live | DictationProblem {
    if (this.live) return this.live;
    const env = this.o.documentsEnv;
    const model = env && existsSync(envPython(env)) ? whisperModel(env) : null;
    if (!env || !model)
      return {
        problem: "Распознавание речи не установлено. Выполни в терминале: harness docs install --audio",
        need: "audio",
      };
    const temp = agentTemp(`dictation:${randomUUID()}`);
    const script = join(documentsProject(), "dictate.py");
    const { file, args } = this.o.sandbox.wrap(
      `exec ${[envPython(env), "-I", "-B", script, model].map(shellQuote).join(" ")}`,
      temp.temp,
      temp,
      [env, documentsProject(), ...modelFiles(model)],
    );
    const child = spawn(file, args, {
      cwd: temp.temp,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: commandEnv(temp),
    });
    const live: Live = { child, temp, waiting: new Map(), words: "" };
    this.live = live;
    let rest = "";
    child.stdout?.setEncoding("utf8").on("data", (s: string) => {
      const lines = (rest + s).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) this.hear(live, line);
    });
    child.stderr?.setEncoding("utf8").on("data", (s: string) => {
      live.words = (live.words + s).slice(-2000);
    });
    // процесс мог кончиться раньше, чем мы дописали вопрос: об этом скажет close
    child.stdin?.on("error", () => {});
    const end = () => {
      if (this.live === live) this.live = undefined;
      for (const done of [...live.waiting.values()]) done({ error: gone(live) });
      for (const d of [temp.temp, temp.cache]) rmSync(d, { recursive: true, force: true });
    };
    child.once("error", (e) => {
      live.words = e.message;
      end();
    });
    child.once("close", end);
    return live;
  }

  private hear(live: Live, line: string): void {
    let a: Answer;
    try {
      a = JSON.parse(line) as Answer;
    } catch {
      return;
    }
    if (a.id !== undefined) live.waiting.get(a.id)?.(a);
  }
}

const gone = (live: Live): string => {
  const why = live.words.trim().split("\n").pop()?.slice(0, 300);
  return `Распознавание остановилось${why ? `: ${why}` : ""}.`;
};

/** Вместе со всей группой: песочница и Python — разные процессы. */
function kill(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // уже завершился
  }
}
