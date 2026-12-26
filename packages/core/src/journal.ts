import { createHash } from "node:crypto";
import {
  closeSync,
  createWriteStream,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { type ChatMessage, type ChatRequest, type ChatResult, ModelError } from "@harness/model";
import {
  APP_NAME,
  type Item,
  inGroup,
  type LogActionName,
  LogBody,
  LogEntry,
  type LogFilter,
  type LogMessage,
  logText,
  PROTOCOL_VERSION,
} from "@harness/protocol";
import { Redactor } from "./redact.js";

/**
 * Журнал (U-06, D-094): по файлу на день, строка JSON на запись. Запросы к модели почти повторяют друг
 * друга, поэтому сообщения и описания инструментов лежат отдельными строками `part`, а запрос ссылается
 * на них местом в файле: каждое сообщение записано за день один раз. Место в файле — и номер записи.
 *
 * Пишется сразу и целиком: после падения журнал цел. Не записалось — работа идёт дальше, а при первой
 * удаче появится пометка о пропуске.
 */

/** О каком чате и шаге запись. */
export interface LogWho {
  threadId?: string;
  helper?: boolean;
  turnId?: string;
  step?: number;
}

type Loose<E> = E extends LogEntry ? Omit<E, "id" | "at" | "threadTitle"> : never;
export type LogDraft = Loose<LogEntry>;

export interface JournalOptions {
  dir: string;
  /** Адрес сервера модели — для записей о запросах. */
  server: string;
  /** Секреты, известные дословно. */
  secrets?: string[];
  keepDays?: number;
  /** Больше этого за день не пишем: в цикле ошибок журнал не должен съесть диск. */
  maxBytes?: number;
  now?: () => Date;
}

export const KEEP_DAYS = 30;
const MAX_BYTES = 256 * 1024 * 1024;
/** Начало текста в списке. */
const PREVIEW = 300;
const CHUNK = 1024 * 1024;
/** Столько читаем за один запрос списка: дальше окно попросит само, а чат не ждёт. */
const SCAN_BYTES = 48 * 1024 * 1024;
/** Списки скольких дней держать в памяти. */
const INDEXES = 3;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const PART = '{"part":';

export function dayOf(d: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

interface Line {
  at: number;
  end: number;
  text: string;
}
interface Index {
  end: number;
  entries: LogEntry[];
}

type LogPurpose = Extract<LogEntry, { kind: "request" }>["purpose"];

/** Один запрос к модели: чем он кончился. */
export interface LogAsk {
  retry(e: ModelError, attempt: number): void;
  answer(r: ChatResult): void;
  /** Ошибка или остановка; `partial` — что модель успела написать. */
  failed(e: unknown, partial?: { text: string; reasoning: string }): void;
}

export class Journal {
  readonly dir: string;
  readonly server: string;
  private readonly keepDays: number;
  private readonly maxBytes: number;
  private readonly now: () => Date;
  private readonly redactor: Redactor;

  private day = "";
  /** Сколько байт в файле дня, если всё в нём записали мы. */
  private size = -1;
  /** Хеш сообщения → где оно лежит в файле дня. */
  private readonly parts = new Map<string, number>();
  /** Сообщения последнего запроса чата: чтобы отличить новые от прежних. */
  private readonly last = new Map<string, string[]>();
  private missed = 0;
  private why = "";
  private full = false;
  private readonly told = new WeakSet<object>();

  private readonly indexes = new Map<string, Index>();
  private reading: Promise<unknown> = Promise.resolve();

  constructor(o: JournalOptions) {
    this.dir = o.dir;
    this.redactor = new Redactor(o.secrets);
    this.server = this.redactor.text(o.server);
    this.keepDays = o.keepDays ?? KEEP_DAYS;
    this.maxBytes = o.maxBytes ?? MAX_BYTES;
    this.now = o.now ?? (() => new Date());
    try {
      rmSync(this.exports, { recursive: true, force: true });
      this.sweep(dayOf(this.now()));
    } catch {
      // нечего убирать или нельзя: журнал не повод не запуститься
    }
  }

  private get exports(): string {
    return join(this.dir, "export");
  }

  private path(day: string): string {
    return join(this.dir, `${day}.jsonl`);
  }

  // ───────────────────────── запись ─────────────────────────

  /** Ошибок не бросает. Номер записи; undefined — не записалась. */
  write(draft: LogDraft, body: LogBody = {}): string | undefined {
    return this.append(draft, body);
  }

  action(
    action: LogActionName,
    p: LogWho & { value?: string; text?: string; refused?: string },
    body?: LogBody,
  ) {
    this.write({ kind: "action", action, ...p }, body);
  }

  tool(who: LogWho, item: Extract<Item, { type: "toolCall" }>, ms: number): void {
    this.write(
      {
        ...who,
        kind: "tool",
        tool: item.tool,
        ok: item.status === "completed",
        ms: Math.round(ms),
        text: brief(item.arguments),
      },
      { arguments: item.arguments, ...(item.content ? { output: item.content } : {}) },
    );
  }

  /** Сбой: ошибка модели или ядра. Об одной и той же ошибке пишем один раз, где бы её ни поймали. */
  failure(
    e: unknown,
    p: LogWho & { model?: string; request?: string; retry?: number; where?: "core" | "app" } = {},
    partial?: LogBody,
  ): void {
    if (e && typeof e === "object") {
      if (this.told.has(e)) return;
      this.told.add(e);
    }
    const { model, request, retry, where = "core", ...who } = p;
    const text = e instanceof Error ? e.message : String(e);
    const code = problemCode(e);
    if (!code) {
      this.write(
        { ...who, kind: "error", where, text },
        { text, ...(e instanceof Error && e.stack ? { stack: e.stack } : {}) },
      );
      return;
    }
    this.write(
      {
        ...who,
        kind: "problem",
        code,
        text,
        server: this.server,
        ...(model ? { model } : {}),
        ...(request ? { request } : {}),
        ...(retry !== undefined ? { retry } : {}),
        ...(e instanceof ModelError && e.status !== undefined ? { status: e.status } : {}),
      },
      { ...partial, text: partial?.text ? `${text}\n\nУспела написать:\n${partial.text}` : text },
    );
  }

  /** Журнал не должен ронять ход: что бы в нём ни сломалось, запись просто пропускается. */
  private safely<T>(write: () => T): T | undefined {
    try {
      return write();
    } catch (e) {
      this.missed++;
      this.why = (e as Error).message;
      return undefined;
    }
  }

  /** Запрос ушёл к модели. `chat` — чей это разговор: у помощника он свой. */
  ask(who: LogWho, chat: string, req: ChatRequest, purpose: LogPurpose): LogAsk {
    const log = this.safely(() => this.begin(who, chat, req, purpose));
    return {
      retry: (e, attempt) => void this.safely(() => log?.retry(e, attempt)),
      answer: (r) => void this.safely(() => log?.answer(r)),
      failed: (e, partial) => void this.safely(() => log?.failed(e, partial)),
    };
  }

  private begin(who: LogWho, chat: string, req: ChatRequest, purpose: LogPurpose): LogAsk {
    const messages = req.messages.map((m) => JSON.stringify(m));
    const hashes = messages.map(hash);
    const before = this.last.get(chat);
    let fresh = before ? hashes.length - same(before, hashes) : tail(req.messages);
    // запрос повторили слово в слово: новое в нём — последнее сообщение
    if (!fresh) fresh = 1;
    if (purpose === "step") this.last.set(chat, hashes);
    const newest = req.messages.at(-1);
    const id = this.append(
      {
        ...who,
        kind: "request",
        purpose,
        model: req.model,
        server: this.server,
        ...(req.reasoningEffort ? { effort: req.reasoningEffort } : {}),
        ...(req.maxTokens !== undefined ? { maxTokens: req.maxTokens } : {}),
        messages: messages.length,
        fresh,
        tools: req.tools?.length ?? 0,
        chars:
          messages.reduce((n, m) => n + m.length, 0) + (req.tools ? JSON.stringify(req.tools).length : 0),
        ...(purpose === "step" && newest ? { text: toMessage(newest).text } : {}),
      },
      {},
      { hashes, messages: req.messages, ...(req.tools?.length ? { tools: req.tools } : {}) },
    );
    const from = performance.now();
    const about = { ...who, model: req.model, ...(id ? { request: id } : {}) };
    return {
      retry: (e, attempt) => this.failure(e, { ...about, retry: attempt }),
      answer: (r) => this.answer(about, r),
      failed: (e, partial) => {
        if (!isStop(e))
          return this.failure(e, about, partial?.reasoning ? partial : partial && { text: partial.text });
        this.answer(about, {
          content: partial?.text ?? "",
          reasoning: partial?.reasoning ?? "",
          toolCalls: [],
          finishReason: "stopped",
          usage: null,
          timings: { ttftMs: null, totalMs: performance.now() - from },
        });
      },
    };
  }

  private answer(about: LogWho & { model: string; request?: string }, r: ChatResult): void {
    const u = r.usage;
    const calls = r.toolCalls.map(({ name, arguments: args }) => ({ name, arguments: args }));
    this.write(
      {
        ...about,
        kind: "answer",
        ...(r.finishReason ? { finish: r.finishReason } : {}),
        ...(u ? { read: u.promptTokens, written: u.completionTokens } : {}),
        ...(u?.reasoningTokens !== undefined ? { thought: u.reasoningTokens } : {}),
        ...(u?.cachedTokens !== undefined ? { cached: u.cachedTokens } : {}),
        ...(r.timings.ttftMs !== null ? { firstMs: Math.round(r.timings.ttftMs) } : {}),
        totalMs: Math.round(r.timings.totalMs),
        calls: calls.map((c) => c.name),
        text: r.content || r.reasoning,
      },
      {
        ...(r.content ? { text: r.content } : {}),
        ...(r.reasoning ? { reasoning: r.reasoning } : {}),
        ...(calls.length ? { calls } : {}),
      },
    );
  }

  private append(
    draft: LogDraft,
    body: LogBody,
    shared?: { hashes: string[]; messages: ChatMessage[]; tools?: ChatRequest["tools"] },
  ): string | undefined {
    try {
      const now = this.now();
      const day = dayOf(now);
      if (day !== this.day) this.turnDay(day);
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const fd = openSync(this.path(day), "a+", 0o600);
      try {
        const size = fstatSync(fd).size;
        // файл удалили или в нём кто-то ещё: прежним местам верить нельзя
        if (size !== this.size) this.parts.clear();
        const out: string[] = [];
        let at = size;
        const line = (value: string) => {
          const from = at;
          out.push(value, "\n");
          at += Buffer.byteLength(value) + 1;
          return from;
        };
        // прошлая запись оборвалась на полуслове
        if (size && size !== this.size && lastByte(fd, size) !== 10) line("");
        if (size > this.maxBytes) return this.overflow(fd, now, line, out);
        if (this.missed)
          line(record({ kind: "gap", missed: this.missed, text: this.redactor.text(this.why) }, now, {}));
        const added: [string, number][] = [];
        const part = (key: string, value: unknown) => {
          const known = this.parts.get(key) ?? added.find(([k]) => k === key)?.[1];
          if (known !== undefined) return known;
          const from = line(`${PART}${JSON.stringify(this.redactor.deep(value))}}`);
          added.push([key, from]);
          return from;
        };
        const refs = shared && {
          messages: shared.messages.map((m, i) => part(shared.hashes[i] as string, toMessage(m))),
          ...(shared.tools ? { tools: part(hash(JSON.stringify(shared.tools)), shared.tools) } : {}),
        };
        const from = line(record(this.preview(draft), now, refs ?? this.redactor.deep(body)));
        const bytes = Buffer.from(out.join(""));
        const done = writeSync(fd, bytes);
        if (done !== bytes.length) throw new Error("диск полон");
        this.size = at;
        this.missed = 0;
        for (const [k, v] of added) this.parts.set(k, v);
        return `${day}:${from}`;
      } finally {
        closeSync(fd);
      }
    } catch (e) {
      this.missed++;
      this.why = (e as Error).message;
      this.size = -1;
      return undefined;
    }
  }

  private overflow(fd: number, now: Date, line: (v: string) => number, out: string[]): undefined {
    if (this.full) return undefined;
    this.full = true;
    const mb = Math.round(this.maxBytes / 1024 / 1024);
    line(
      record(
        { kind: "gap", missed: 0, text: `За день набралось ${mb} МБ. Запись продолжится завтра.` },
        now,
        {},
      ),
    );
    writeSync(fd, out.join(""));
    this.size = -1;
    return undefined;
  }

  /** Сначала прячем секреты, потом режем: половину ключа по виду уже не узнать. */
  private preview(draft: LogDraft): LogDraft {
    const d = this.redactor.deep(draft);
    if (d.text && d.text.length > PREVIEW) d.text = `${d.text.slice(0, PREVIEW)}…`;
    return d;
  }

  private turnDay(day: string): void {
    this.day = day;
    this.size = -1;
    this.full = false;
    this.parts.clear();
    this.sweep(day);
  }

  /** Старше срока — удалить. Трогаем только свои файлы. */
  private sweep(today: string): void {
    const edge = new Date(`${today}T12:00:00`);
    edge.setDate(edge.getDate() - this.keepDays);
    const oldest = dayOf(edge);
    for (const day of this.days()) if (day < oldest) rmSync(this.path(day), { force: true });
  }

  /** Дни, за которые есть записи, от нового к старому. */
  private days(): string[] {
    try {
      return readdirSync(this.dir)
        .flatMap((f) => DAY_FILE.exec(f)?.[1] ?? [])
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  // ───────────────────────── чтение ─────────────────────────

  /** Новые записи первыми. `next` — откуда продолжать поиск вглубь. */
  list(
    f: LogFilter & { before?: string | undefined; after?: string | undefined; limit: number },
  ): Promise<{ entries: LogEntry[]; next?: string }> {
    return this.alone(async () => {
      const before = f.before ? place(f.before) : undefined;
      const after = f.after ? place(f.after) : undefined;
      const days = this.days().filter((d) => (!before || d <= before.day) && (!after || d >= after.day));
      const entries: LogEntry[] = [];
      let scanned = 0;
      for (const [i, day] of days.entries()) {
        const found = await this.pick(day, f, {
          from: after?.day === day ? after.at + 1 : 0,
          to: before?.day === day ? before.at : Number.POSITIVE_INFINITY,
        });
        for (const e of found.reverse()) {
          if (entries.length === f.limit) return { entries, next: (entries.at(-1) as LogEntry).id };
          entries.push(e);
        }
        scanned += this.sizeOf(day);
        if (scanned > SCAN_BYTES && i + 1 < days.length) return { entries, next: `${day}:0` };
      }
      return { entries };
    });
  }

  async read(id: string): Promise<{ entry: LogEntry; body: LogBody }> {
    const { day, at } = place(id);
    const fh = await open(this.path(day), "r").catch(() => undefined);
    if (!fh) throw new Error("Записи уже нет в журнале");
    try {
      const raw = await lineAt(fh, at);
      const entry = raw && toEntry(day, at, raw);
      if (!entry) throw new Error("Записи уже нет в журнале");
      return { entry, body: await this.body(fh, raw) };
    } finally {
      await fh.close();
    }
  }

  /** Записи по порядку, целиком и словами, в отдельный файл. */
  export(
    f: LogFilter,
    title: (threadId: string) => string | undefined,
  ): Promise<{ file: string; records: number }> {
    return this.alone(async () => {
      mkdirSync(this.exports, { recursive: true, mode: 0o700 });
      const now = this.now();
      const file = join(this.exports, `${now.getTime()}.txt`);
      const out = createWriteStream(file, { mode: 0o600 });
      const put = (s: string) => out.write(`${s}\n\n`) || new Promise((r) => out.once("drain", r));
      out.write(
        `Журнал ${APP_NAME}\nСохранён: ${now.toLocaleString("ru")}\nПротокол ${PROTOCOL_VERSION}, Darwin ${release()}, модели: ${this.server}\nКлючи и пароли, которые удалось узнать, заменены на •••\n\n`,
      );
      let records = 0;
      for (const day of this.days().reverse()) {
        const fh = await open(this.path(day), "r");
        try {
          const shown = new Set<number>();
          for (const e of await this.pick(day, f, { from: 0, to: Number.POSITIVE_INFINITY })) {
            const raw = await lineAt(fh, place(e.id).at);
            const refs = raw ? messageRefs(raw) : [];
            let known = 0;
            while (known < refs.length && shown.has(refs[known] as number)) known++;
            for (const r of refs) shown.add(r);
            const name = e.threadId && title(e.threadId);
            const { tools: _, ...body } = raw ? await this.body(fh, raw) : {};
            await put(logText(name ? { ...e, threadTitle: name } : e, body, known));
            records++;
          }
        } finally {
          await fh.close();
        }
      }
      out.end();
      await finished(out);
      return { file, records };
    });
  }

  /** Чтения идут по одному: они делят списки дней. */
  private alone<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.reading.then(fn);
    this.reading = run.catch(() => {});
    return run;
  }

  private sizeOf(day: string): number {
    try {
      return statSync(this.path(day)).size;
    } catch {
      return 0;
    }
  }

  private async pick(day: string, f: LogFilter, range: { from: number; to: number }): Promise<LogEntry[]> {
    const wanted = (e: LogEntry) =>
      inGroup(e, f.group) && (f.threadId === undefined || e.threadId === f.threadId);
    const query = f.query?.trim().toLowerCase();
    if (!query)
      return (await this.index(day)).filter((e) => {
        const { at } = place(e.id);
        return at >= range.from && at < range.to && wanted(e);
      });
    // запрос находится по тому, что в нём нового: иначе одно слово нашло бы весь чат
    const raw = JSON.stringify(query).slice(1, -1);
    const found: LogEntry[] = [];
    let fresh = false;
    for await (const l of this.lines(day, range.from)) {
      if (l.at >= range.to) break;
      const maybe = l.text.toLowerCase().includes(raw);
      if (l.text.startsWith(PART)) {
        fresh ||= maybe && holds(parse(l.text), query);
        continue;
      }
      const hit = fresh || (maybe && holds(parse(l.text), query));
      fresh = false;
      const e = hit && toEntry(day, l.at, l.text);
      if (e && wanted(e)) found.push(e);
    }
    return found;
  }

  /** Список записей дня; при следующем обращении дочитывается только новое. */
  private async index(day: string): Promise<LogEntry[]> {
    let index = this.indexes.get(day);
    if (!index || index.end > this.sizeOf(day)) index = { end: 0, entries: [] };
    this.indexes.delete(day);
    this.indexes.set(day, index);
    for (const old of [...this.indexes.keys()].slice(0, -INDEXES)) this.indexes.delete(old);
    for await (const l of this.lines(day, index.end)) {
      const e = l.text.startsWith(PART) ? undefined : toEntry(day, l.at, l.text);
      if (e) index.entries.push(e);
      index.end = l.end;
    }
    return index.entries;
  }

  /** Целые строки файла; недописанная последняя не в счёт. */
  private async *lines(day: string, from: number): AsyncGenerator<Line> {
    const fh = await open(this.path(day), "r").catch(() => undefined);
    if (!fh) return;
    try {
      let rest: Buffer = Buffer.alloc(0);
      let at = from;
      for (let pos = from; ; ) {
        const { bytesRead, buffer } = await fh.read(Buffer.allocUnsafe(CHUNK), 0, CHUNK, pos);
        if (!bytesRead) return;
        pos += bytesRead;
        const fresh = buffer.subarray(0, bytesRead);
        rest = rest.length ? Buffer.concat([rest, fresh]) : fresh;
        let start = 0;
        for (let nl = rest.indexOf(10); nl >= 0; nl = rest.indexOf(10, start)) {
          const end = at + nl - start + 1;
          if (nl > start) yield { at, end, text: rest.toString("utf8", start, nl) };
          at = end;
          start = nl + 1;
        }
        rest = rest.subarray(start);
      }
    } finally {
      await fh.close();
    }
  }

  private async body(fh: FileHandle, raw: string): Promise<LogBody> {
    const { body, kind } = JSON.parse(raw) as { body?: Record<string, unknown>; kind: string };
    if (kind !== "request") return LogBody.parse(body ?? {});
    const part = async (at: unknown) =>
      (JSON.parse((await lineAt(fh, Number(at))) ?? "{}") as { part?: unknown }).part;
    const messages = [];
    for (const at of messageRefs(raw)) messages.push(await part(at));
    return LogBody.parse({
      messages: messages.filter(Boolean),
      ...(body?.tools !== undefined ? { tools: await part(body.tools) } : {}),
    });
  }
}

const hash = (s: string) => createHash("sha1").update(s).digest("base64");

const record = (draft: object, at: Date, body: object) =>
  JSON.stringify({ at: at.toISOString(), ...draft, ...(Object.keys(body).length ? { body } : {}) });

function parse(line: string): unknown {
  try {
    const { at: _a, kind: _k, ...rest } = JSON.parse(line) as Record<string, unknown>;
    return rest;
  } catch {
    return undefined;
  }
}

function toEntry(day: string, at: number, line: string): LogEntry | undefined {
  try {
    const { body: _, ...rest } = JSON.parse(line) as Record<string, unknown>;
    return LogEntry.safeParse({ ...rest, id: `${day}:${at}` }).data;
  } catch {
    return undefined;
  }
}

function messageRefs(line: string): number[] {
  const { kind, body } = JSON.parse(line) as { kind: string; body?: { messages?: number[] } };
  return kind === "request" ? (body?.messages ?? []) : [];
}

function holds(v: unknown, query: string): boolean {
  if (typeof v === "string") return v.toLowerCase().includes(query);
  return typeof v === "object" && v !== null && Object.values(v).some((x) => holds(x, query));
}

function place(id: string): { day: string; at: number } {
  return { day: id.slice(0, 10), at: Number(id.slice(11)) };
}

function lastByte(fd: number, size: number): number {
  const b = Buffer.alloc(1);
  readSync(fd, b, 0, 1, size - 1);
  return b[0] ?? 10;
}

async function lineAt(fh: FileHandle, at: number): Promise<string | undefined> {
  const parts: Buffer[] = [];
  for (let pos = at, size = 16 * 1024; ; size = CHUNK) {
    const { bytesRead, buffer } = await fh.read(Buffer.allocUnsafe(size), 0, size, pos);
    if (!bytesRead) return undefined;
    const got = buffer.subarray(0, bytesRead);
    const nl = got.indexOf(10);
    parts.push(nl < 0 ? got : got.subarray(0, nl));
    if (nl >= 0) return Buffer.concat(parts).toString("utf8");
    pos += bytesRead;
  }
}

/** Сколько сообщений с начала совпадает. */
function same(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** Прежнего запроса не помним (новый чат или перезапуск): новое — всё после последнего ответа модели. */
function tail(messages: ChatMessage[]): number {
  return messages.length - 1 - messages.findLastIndex((m) => m.role === "assistant");
}

function toMessage(m: ChatMessage): LogMessage {
  const calls = m.role === "assistant" ? m.toolCalls : undefined;
  const files: string[] = [];
  let text = "";
  if (typeof m.content === "string") text = m.content;
  else
    for (const p of m.content ?? []) {
      if (p.type === "text") text += p.text;
      else files.push(p.type === "image_file" ? p.file : p.image_url.url.slice(0, 200));
    }
  return {
    role: m.role,
    text,
    ...(calls?.length ? { calls: calls.map((c) => ({ name: c.name, arguments: c.arguments })) } : {}),
    ...(files.length ? { files } : {}),
  };
}

/** Самое важное из аргументов вызова: команда, путь, запрос. */
function brief(raw: string): string {
  try {
    const args = JSON.parse(raw) as Record<string, unknown>;
    const main = ["command", "path", "file_path", "url", "query", "pattern", "description", "name"].find(
      (k) => typeof args[k] === "string",
    );
    return main ? String(args[main]) : raw;
  } catch {
    return raw;
  }
}

const isStop = (e: unknown) =>
  (e instanceof ModelError && e.kind === "aborted") || (e as Error | null)?.name === "AbortError";

/** undefined — модель ни при чём: ошибка в самом приложении. */
function problemCode(e: unknown): string | undefined {
  if (e instanceof ModelError) return e.kind;
  const name = e instanceof Error ? e.name : "";
  return { ModelNotLoadedError: "not_loaded", ContextOverflowError: "context_overflow" }[name];
}
