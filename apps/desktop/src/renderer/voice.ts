import { addFiles } from "./attachments.js";
import { draftOf, drafts } from "./drafts.js";
import { ipcErrorMessage } from "./errors.js";
import { type OpenMic, RATE } from "./mic.js";

/**
 * Диктовка (U-02, D-102): запись в окне, распознавание у демона, текст — в поле ввода, а не сразу агенту.
 * Запись одна на всё окно. Человек ушёл в другой чат — она закончена, и текст ляжет в черновик того чата.
 */
export interface VoiceProblem {
  problem?: string | undefined;
  /** `permission` — macOS не пускает к микрофону. */
  need?: "permission" | "audio" | undefined;
}

export interface VoiceBridge {
  /** Доступ к микрофону и модель речи: она загрузится, пока человек говорит. */
  start(): Promise<VoiceProblem>;
  /** Не выгружать модель: запись ещё идёт. */
  keep(): void;
  /** `chat` и `draft` — откуда узнать названия, которые могли прозвучать. */
  text(wav: ArrayBuffer, chat: string | null, draft: string): Promise<{ text: string } | VoiceProblem>;
  /** Сохранить запись файлом, чтобы вложить. */
  file(wav: ArrayBuffer): Promise<string>;
  /** Настройки macOS, раздел «Микрофон». */
  settings(): void;
}

/** Дольше — сначала спрашиваем: текстом или файлом. */
export const LONG_S = 120;
/** Дольше записи не бывает: час — 115 МБ. */
export const LIMIT_S = 3600;
const KEEP_MS = 30_000;
/** Сколько последних уровней показываем полоской. */
export const LEVELS = 48;

export type VoiceState =
  | { step: "idle" }
  | { step: "starting"; key: string }
  | { step: "recording"; key: string; seconds: number; levels: number[] }
  | { step: "asking"; key: string; seconds: number; problem?: string }
  | { step: "working"; key: string; seconds: number };

/** Поле ввода чата, пока оно на экране. */
export interface VoiceTarget {
  text(said: string): void;
  file(path: string): void;
}

export interface VoiceDeps {
  bridge: VoiceBridge;
  mic: OpenMic;
  info(text: string): void;
  /** `need` — чего не хватает: по нему окно предложит, что сделать. */
  error(text: string, need?: VoiceProblem["need"]): void;
  now?: () => number;
}

const IDLE: VoiceState = { step: "idle" };

export class Voice {
  private readonly d: VoiceDeps;
  private state: VoiceState = IDLE;
  private readonly listeners = new Set<() => void>();
  private readonly targets = new Map<string, VoiceTarget>();
  private mic: { stop(): void } | undefined;
  private chunks: Int16Array[] = [];
  private samples = 0;
  private peak = 0;
  private kept = 0;
  /** Растёт с каждой записью и отменой: опоздавший ответ узнаёт, что его уже не ждут. */
  private run = 0;

  constructor(d: VoiceDeps) {
    this.d = d;
  }

  readonly subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  readonly get = (): VoiceState => this.state;
  /** Что с записью у этого поля. */
  readonly step = (key: string): VoiceState["step"] =>
    this.state.step !== "idle" && this.state.key === key ? this.state.step : "idle";

  /** Поле появилось на экране; вернёт, что вызвать, когда оно пропадёт. */
  attach(key: string, target: VoiceTarget): () => void {
    this.targets.set(key, target);
    return () => {
      if (this.targets.get(key) === target) this.targets.delete(key);
      if (this.step(key) === "starting") this.drop();
      if (this.step(key) === "recording") this.finish();
    };
  }

  async start(key: string): Promise<void> {
    if (this.state.step !== "idle") {
      this.d.info("Сначала закончи запись в другом чате");
      return;
    }
    const run = ++this.run;
    this.chunks = [];
    this.samples = 0;
    this.peak = 0;
    this.kept = this.now();
    this.set({ step: "starting", key });
    try {
      const { problem, need } = await this.d.bridge.start();
      if (run !== this.run) return;
      if (problem) {
        this.drop();
        this.d.error(problem, need);
        return;
      }
      const mic = await this.d.mic({
        chunk: (pcm) => run === this.run && this.chunk(pcm),
        end: () => run === this.run && this.finish(),
      });
      if (run !== this.run) return void mic.stop();
      this.mic = mic;
      this.set({ step: "recording", key, seconds: 0, levels: [] });
    } catch (e) {
      if (run !== this.run) return;
      this.drop();
      this.d.error(ipcErrorMessage(e));
    }
  }

  /** Готово: короткую запись распознаём сразу, о длинной спрашиваем. */
  finish(): void {
    if (this.state.step !== "recording") return;
    const { key } = this.state;
    const seconds = this.samples / RATE;
    this.stopMic();
    if (!this.peak) {
      this.drop();
      // без доступа macOS отдаёт не ошибку, а ровно ноль
      this.d.error(
        "Микрофон не дал звука. Проверь доступ к нему и вход в настройках звука macOS.",
        "permission",
      );
      return;
    }
    if (seconds > LONG_S) this.set({ step: "asking", key, seconds });
    else void this.recognize();
  }

  /** Esc: короткая запись пропадает, о длинной сначала спросим. */
  cancel(): void {
    if (this.state.step === "recording" && this.samples / RATE > LONG_S) this.finish();
    else if (this.state.step !== "asking") this.drop();
  }

  /** Удалить запись. */
  drop(): void {
    this.run++;
    this.stopMic();
    this.chunks = [];
    this.set(IDLE);
  }

  /** «Текстом». Не вышло — запись остаётся: можно повторить или вложить файлом. */
  async recognize(): Promise<void> {
    if (this.state.step !== "recording" && this.state.step !== "asking") return;
    const { key, seconds } = this.state;
    const run = this.run;
    this.set({ step: "working", key, seconds });
    let r: { text: string } | VoiceProblem;
    try {
      const chat = key === "new" ? null : key;
      r = await this.d.bridge.text(wav(this.chunks), chat, draftOf(key).text);
    } catch (e) {
      r = { problem: ipcErrorMessage(e) };
    }
    if (run !== this.run) return;
    if (!("text" in r)) {
      this.set({ step: "asking", key, seconds, problem: r.problem ?? "Распознать не вышло." });
      return;
    }
    this.drop();
    if (!r.text) this.d.info("Речи не слышно");
    else this.put(key, r.text);
  }

  /** «Файлом»: агент послушает запись сам. */
  async attachFile(): Promise<void> {
    if (this.state.step !== "asking") return;
    const { key } = this.state;
    const run = this.run;
    try {
      const path = await this.d.bridge.file(wav(this.chunks));
      if (run !== this.run) return;
      this.drop();
      const target = this.targets.get(key);
      if (target) return void target.file(path);
      const d = draftOf(key);
      drafts.set(key, { ...d, files: addFiles(d.files, [path]).files });
    } catch (e) {
      this.d.error(ipcErrorMessage(e));
    }
  }

  private put(key: string, said: string): void {
    const target = this.targets.get(key);
    if (target) return void target.text(said);
    const d = draftOf(key);
    drafts.set(key, { ...d, text: insertSaid(d.text, d.text.length, d.text.length, said).text });
  }

  private chunk(pcm: Int16Array): void {
    this.chunks.push(pcm);
    this.samples += pcm.length;
    let sum = 0;
    for (const x of pcm) sum += x * x;
    const rms = Math.sqrt(sum / pcm.length) / 32768;
    this.peak = Math.max(this.peak, rms);
    if (this.state.step !== "recording") return;
    const seconds = this.samples / RATE;
    this.set({ ...this.state, seconds, levels: [...this.state.levels, loudness(rms)].slice(-LEVELS) });
    if (this.now() - this.kept > KEEP_MS) {
      this.kept = this.now();
      this.d.bridge.keep();
    }
    if (seconds >= LIMIT_S) this.finish();
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }
  private stopMic(): void {
    this.mic?.stop();
    this.mic = undefined;
  }
  private set(s: VoiceState): void {
    this.state = s;
    for (const l of this.listeners) l();
  }
}

/** Громкость для полоски, 0–1: тихая комната около нуля, обычная речь — выше половины. */
export const loudness = (rms: number): number =>
  Math.min(1, Math.max(0, (20 * Math.log10(rms + 1e-9) + 55) / 45));

/** Куски → WAV: 16 бит, один канал. */
export function wav(chunks: Int16Array[], rate = RATE): ArrayBuffer {
  const bytes = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new ArrayBuffer(44 + bytes);
  const v = new DataView(out);
  const tag = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  tag(0, "RIFF");
  v.setUint32(4, 36 + bytes, true);
  tag(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, "data");
  v.setUint32(40, bytes, true);
  let at = 44;
  for (const c of chunks) {
    new Int16Array(out, at, c.length).set(c);
    at += c.byteLength;
  }
  return out;
}

/** Сказанное — вместо выделенного или туда, где курсор; пробелы вокруг добавляются сами. */
export function insertSaid(
  text: string,
  from: number,
  to: number,
  said: string,
): { text: string; caret: number } {
  const before = text.slice(0, from);
  const after = text.slice(to);
  const left = before && !/\s$/.test(before) ? " " : "";
  const right = after && !/^[\s.,!?…:;)»]/.test(after) ? " " : "";
  return { text: before + left + said + right + after, caret: before.length + left.length + said.length };
}

/** 0:07, 2:34, 1:00:00. */
export function recordTime(seconds: number): string {
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, "0");
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
    : `${Math.floor(s / 60)}:${two(s % 60)}`;
}
