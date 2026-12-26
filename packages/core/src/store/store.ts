import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import {
  type AgentMode,
  type ApprovalDecision,
  DurableEvent,
  type Item,
  type ReasoningEffort,
  type ScheduleTask,
  type Thread,
  type TokenUsage,
  type Turn,
  type TurnMode,
  type TurnStatus,
  type Worktree,
} from "@harness/protocol";
import { newId } from "../ids.js";
import { migrate } from "./migrations.js";

/** Событие без seq/threadId/at — их проставляет журнал. */
type EventBody = DurableEvent extends infer E
  ? E extends DurableEvent
    ? Omit<E, "seq" | "threadId" | "at">
    : never
  : never;

export type DurableListener = (event: DurableEvent) => void;

export interface StoreOptions {
  /** Путь к state.db или ":memory:". */
  path: string;
  now?: () => Date;
}

export interface HistoryEntry {
  item: Item;
  /** Номер шага модели внутри хода: группирует ответ ассистента и его вызовы инструментов. */
  step: number;
  done: boolean;
}

export interface InboxMessage {
  id: number;
  text: string;
  attachments?: string[];
}

export interface EnqueueResult {
  turnId: string;
  /** steer-сообщение присоединилось к уже идущему ходу. */
  joined: boolean;
}

export interface RecoveryReport {
  turns: number;
  toolCalls: number;
}

/** Текст, который увидит модель вместо результата вызова, оборванного падением процесса. */
export const RECOVERY_RUNNING =
  "Процесс харнесса упал во время выполнения этого вызова. Вызов НЕ повторялся, побочные эффекты могли частично произойти. Проверь состояние, прежде чем повторять.";
export const RECOVERY_PENDING = "Процесс харнесса упал до выполнения этого вызова. Вызов не выполнялся.";
export const RECOVERY_TURN_ERROR = "Харнесс был перезапущен посреди хода";

/** Запись журнала памяти (P3-03): что было, что стало и откуда. */
export interface MemoryChange {
  path: string;
  /**
   * edit — ручная правка в UI; external — файл правили не через харнесс; revert — откат; undo — отмена одной
   * правки; archive — навык давно не нужен (P6-06).
   */
  action: "add" | "replace" | "remove" | "edit" | "external" | "revert" | "undo" | "archive";
  source: "agent" | "user" | "external";
  /** Файл целиком до и после; null — файла нет. */
  before: string | null;
  after: string | null;
  entryBefore?: string;
  entryAfter?: string;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  /** Слова человека, на которых держится запись; есть только у разбора чатов (P6-05). */
  quote?: string;
  /** Почему правку сделала уборка (P6-06). */
  why?: string;
  /** revert — к состоянию после какой записи; undo — какую запись отменили. */
  revertTo?: number;
}

export interface MemoryLedgerEntry extends MemoryChange {
  id: number;
  at: string;
}

/** Ход прошлой сессии, найденный поиском (P3-04). */
export interface SearchTurn {
  threadId: string;
  turnId: string;
  title: string;
  cwd: string;
  /** Когда был найденный элемент. */
  at: string;
  question?: string;
  /** Последнее сообщение агента в ходе. */
  answer?: string;
  /** Самое похожее место хода. */
  hit: { itemId: string; type: Item["type"]; text: string; tool?: string };
}

interface TurnRow {
  id: string;
  thread_id: string;
  status: TurnStatus;
  mode: TurnMode;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  error: string | null;
}

interface ThreadRow {
  id: string;
  title: string;
  cwd: string;
  model: string;
  created_at: string;
  updated_at: string;
  archived: number;
  forked_from: string | null;
  mode: string | null;
  web: number;
  effort: string | null;
  parent: string | null;
  worktree: string | null;
  schedule: string | null;
  unseen: number;
}

/** Задача расписания (P6-02), как её задал человек. */
export interface ScheduleRecord extends ScheduleTask {
  id: string;
  enabled: boolean;
  /** Запуски до этого момента уже были или не нужны. */
  since: string;
  createdAt: string;
}

interface ScheduleRow {
  id: string;
  title: string;
  text: string;
  cwd: string;
  web: number;
  effort: string | null;
  time: string;
  days: string;
  enabled: number;
  since: string;
  created_at: string;
}

/** Первый ход чата, который начала задача расписания. */
export interface ScheduledTurn {
  threadId: string;
  turnId: string;
  at: string;
  status: TurnStatus;
  error?: string;
  limit?: number;
  unseen: boolean;
}

/**
 * Хранилище сессий на node:sqlite (D-015).
 * Каждое изменение — одна транзакция: проекции (threads/turns/items/inbox) + событие в журнал.
 * Подписчики получают события только после COMMIT.
 */
export class SessionStore {
  readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly cache = new Map<string, StatementSync>();
  private readonly listeners = new Set<DurableListener>();
  private pending: DurableEvent[] = [];
  private depth = 0;

  constructor(opts: StoreOptions) {
    if (opts.path !== ":memory:") mkdirSync(dirname(opts.path), { recursive: true });
    this.db = new DatabaseSync(opts.path);
    this.now = opts.now ?? (() => new Date());
    this.db.exec("PRAGMA journal_mode = WAL");
    // FULL: запись вызова «running» должна пережить не только kill -9, но и потерю питания.
    this.db.exec("PRAGMA synchronous = FULL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA busy_timeout = 5000");
    migrate(this.db);
  }

  close(): void {
    this.cache.clear();
    this.db.close();
  }

  subscribe(listener: DurableListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ───────────────────────── треды ─────────────────────────

  createThread(p: {
    cwd: string;
    model: string;
    title?: string;
    mode?: AgentMode;
    web?: boolean;
    effort?: ReasoningEffort;
    parent?: { threadId: string; itemId: string };
    worktree?: Worktree;
    /** Задача расписания: чат считается непрочитанным, пока его не откроют. */
    schedule?: string;
  }): Thread {
    const at = this.iso();
    const thread: Thread = {
      id: newId("thr"),
      title: p.title ?? "Новый тред",
      cwd: p.cwd,
      model: p.model,
      createdAt: at,
      updatedAt: at,
      archived: false,
      ...(p.mode === "plan" ? { mode: "plan" as const } : {}),
      ...(p.web ? { web: true } : {}),
      ...(p.effort ? { effort: p.effort } : {}),
      ...(p.parent ? { parent: p.parent } : {}),
      ...(p.worktree ? { worktree: p.worktree } : {}),
      ...(p.schedule ? { schedule: p.schedule } : {}),
    };
    this.tx(() => {
      this.run(
        "INSERT INTO threads (id, title, cwd, model, created_at, updated_at, mode, web, effort, parent, worktree, schedule, unseen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        thread.id,
        thread.title,
        thread.cwd,
        thread.model,
        at,
        at,
        p.mode ?? "build",
        p.web ? 1 : 0,
        p.effort ?? null,
        p.parent ? JSON.stringify(p.parent) : null,
        p.worktree ? JSON.stringify(p.worktree) : null,
        p.schedule ?? null,
        p.schedule ? 1 : 0,
      );
      this.append(thread.id, { type: "thread/started", thread });
    });
    return thread;
  }

  /** Несколько изменений вместе: либо все, либо ни одного. */
  atomic<T>(fn: () => T): T {
    return this.tx(fn);
  }

  // ───────────────────────── расписание (P6-02) ─────────────────────────

  listSchedules(): ScheduleRecord[] {
    const rows = this.stmt("SELECT * FROM schedules ORDER BY created_at, rowid").all();
    return (rows as unknown as ScheduleRow[]).map(toSchedule);
  }

  getSchedule(id: string): ScheduleRecord | undefined {
    const row = this.stmt("SELECT * FROM schedules WHERE id = ?").get(id) as ScheduleRow | undefined;
    return row && toSchedule(row);
  }

  /** Новая задача или правка прежней. Поменялись дни или время — пропущенное по старым не догоняем. */
  saveSchedule(p: ScheduleTask, id?: string): ScheduleRecord {
    const was = id === undefined ? undefined : this.getSchedule(id);
    if (id !== undefined && !was) throw new Error("Такой задачи уже нет");
    const at = this.iso();
    const days = JSON.stringify([...new Set(p.days)].sort((a, b) => a - b));
    const same = was && was.time === p.time && JSON.stringify(was.days) === days;
    const key = was?.id ?? newId("sch");
    this.run(
      `INSERT INTO schedules (id, title, text, cwd, web, effort, time, days, since, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, text = excluded.text, cwd = excluded.cwd,
         web = excluded.web, effort = excluded.effort, time = excluded.time, days = excluded.days,
         since = excluded.since`,
      key,
      p.title,
      p.text,
      p.cwd,
      p.web ? 1 : 0,
      p.effort ?? null,
      p.time,
      days,
      same ? was.since : at,
      at,
    );
    return this.getSchedule(key) as ScheduleRecord;
  }

  setScheduleEnabled(id: string, on: boolean): ScheduleRecord {
    this.run("UPDATE schedules SET enabled = ?, since = ? WHERE id = ?", on ? 1 : 0, this.iso(), id);
    const s = this.getSchedule(id);
    if (!s) throw new Error("Такой задачи уже нет");
    return s;
  }

  /** Запуски до этого момента больше не нужны. */
  touchSchedule(id: string): void {
    this.run("UPDATE schedules SET since = ? WHERE id = ?", this.iso(), id);
  }

  /** Чаты запусков остаются. */
  removeSchedule(id: string): void {
    this.run("DELETE FROM schedules WHERE id = ?", id);
  }

  /** Последние запуски задачи, новые первыми. Чаты из архива не показываются. */
  scheduledTurns(id: string, limit = 10): ScheduledTurn[] {
    const rows = this.stmt(
      `SELECT t.id AS thread, t.unseen, u.id AS turn, u.status, u.error, u.created_at AS at,
         (SELECT json_extract(e.data, '$.limit') FROM events e WHERE e.thread_id = t.id
            AND e.type = 'turn/completed' AND json_extract(e.data, '$.turnId') = u.id LIMIT 1) AS steps
       FROM threads t JOIN turns u ON u.rowid = (SELECT MIN(rowid) FROM turns WHERE thread_id = t.id)
       WHERE t.schedule = ? AND t.archived = 0 ORDER BY t.created_at DESC, t.rowid DESC LIMIT ?`,
    ).all(id, limit) as unknown as Array<{
      thread: string;
      unseen: number;
      turn: string;
      status: TurnStatus;
      error: string | null;
      at: string;
      steps: number | null;
    }>;
    return rows.map((r) => ({
      threadId: r.thread,
      turnId: r.turn,
      at: r.at,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
      ...(r.steps ? { limit: r.steps } : {}),
      unseen: r.unseen === 1,
    }));
  }

  firstTurn(threadId: string): string | undefined {
    const row = this.stmt("SELECT id FROM turns WHERE thread_id = ? ORDER BY rowid LIMIT 1").get(threadId);
    return (row as { id: string } | undefined)?.id;
  }

  /** Чат запуска ещё не открывали. */
  isUnseen(threadId: string): boolean {
    return Boolean(this.stmt("SELECT 1 FROM threads WHERE id = ? AND unseen = 1").get(threadId));
  }

  setSeen(threadId: string): void {
    this.run("UPDATE threads SET unseen = 0 WHERE id = ?", threadId);
  }

  /** Чаты, где ход идёт или ждёт очереди. Субагенты не в счёт: работает их родитель. */
  busyThreads(): string[] {
    const rows = this.stmt(
      `SELECT DISTINCT u.thread_id AS id FROM turns u JOIN threads t ON t.id = u.thread_id
       WHERE u.status IN ('queued', 'running') AND t.parent IS NULL`,
    ).all() as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  // ───────────────────────── разбор чатов (P6-05) ─────────────────────────

  /** Затихшие чаты, у которых есть ходы новее разобранных; давно законченные первыми. */
  unlearned(): Array<{ threadId: string; endedAt: string; archived: boolean }> {
    const rows = this.stmt(
      `SELECT t.id, t.archived, MAX(COALESCE(u.ended_at, u.created_at)) AS ended
       FROM threads t JOIN turns u ON u.thread_id = t.id WHERE t.parent IS NULL
       GROUP BY t.id HAVING SUM(u.status IN ('queued', 'running')) = 0 AND ended > COALESCE(t.learned, '')
       ORDER BY ended, t.rowid`,
    ).all() as Array<{ id: string; archived: number; ended: string }>;
    return rows.map((r) => ({ threadId: r.id, endedAt: r.ended, archived: r.archived === 1 }));
  }

  learnedUntil(threadId: string): string | undefined {
    const row = this.stmt("SELECT learned FROM threads WHERE id = ?").get(threadId) as
      | { learned: string | null }
      | undefined;
    return row?.learned ?? undefined;
  }

  setLearned(threadId: string, until: string): void {
    this.run("UPDATE threads SET learned = ? WHERE id = ?", until, threadId);
  }

  // ───────────────────────── уборка (P6-06) ─────────────────────────

  /** Заметка приложения о себе: когда была уборка и чем кончилась. */
  note(name: string): string | undefined {
    const row = this.stmt("SELECT value FROM notes WHERE name = ?").get(name);
    return (row as { value: string } | undefined)?.value;
  }

  setNote(name: string, value: string): void {
    this.run(
      "INSERT INTO notes (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
      name,
      value,
    );
  }

  /**
   * Что человек писал в чатах, по порядку. Поручения помощнику пишет агент, а первое сообщение задачи по
   * расписанию отправляет приложение: их здесь нет.
   */
  humanMessages(): Array<Extract<Item, { type: "userMessage" }>> {
    const rows = this.stmt(
      `SELECT i.data FROM items i JOIN threads t ON t.id = i.thread_id
       WHERE i.type = 'userMessage' AND i.done = 1 AND t.parent IS NULL AND (t.schedule IS NULL OR
         i.turn_id <> (SELECT id FROM turns WHERE thread_id = t.id ORDER BY rowid LIMIT 1))`,
    ).all() as Array<{ data: string }>;
    return rows
      .map((r) => JSON.parse(r.data) as Extract<Item, { type: "userMessage" }>)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  /** Когда каждый навык последний раз открывали или подсказывали. */
  skillUses(): Map<string, string> {
    const rows = this.stmt(
      `SELECT data FROM items WHERE (type = 'toolCall' AND data LIKE '%"skill_view"%')
         OR (type = 'nudge' AND data LIKE '%"skillHint"%')`,
    ).all() as Array<{ data: string }>;
    const out = new Map<string, string>();
    for (const r of rows) {
      const item = JSON.parse(r.data) as Item;
      const name =
        item.type === "toolCall" && item.tool === "skill_view" && item.status === "completed"
          ? /"name"\s*:\s*"([^"]+)"/.exec(item.arguments)?.[1]
          : item.type === "nudge" && item.kind === "skillHint"
            ? /из навыка ([a-z0-9-]+)/.exec(item.text)?.[1]
            : undefined;
      if (name && item.createdAt > (out.get(name) ?? "")) out.set(name, item.createdAt);
    }
    return out;
  }

  /** Имена картинок и сохранённых выводов, на которые ссылаются чаты, где что-то было после `since`. */
  filesInUse(since: string): Set<string> {
    const rows = this.stmt(
      `SELECT i.data FROM items i JOIN threads t ON t.id = i.thread_id
       WHERE i.type = 'toolCall' AND t.updated_at >= ?
         AND (i.data LIKE '%/images/%' OR i.data LIKE '%/tool-output/%')`,
    ).all(since) as Array<{ data: string }>;
    return new Set(
      rows.flatMap((r) =>
        [...r.data.matchAll(/\/(?:images|tool-output)\/([\w.-]+\.(?:jpg|txt))/g)].map((m) => m[1] as string),
      ),
    );
  }

  archiveThread(threadId: string): void {
    this.requireThread(threadId);
    this.tx(() => {
      this.run("UPDATE threads SET archived = 1, updated_at = ? WHERE id = ?", this.iso(), threadId);
      this.append(threadId, { type: "thread/archived" });
    });
  }

  /**
   * Новое состояние worktree треда (P2-09). Не active (слит, удалён, оставлен) — тред уходит
   * в архив: его папки больше нет или она больше не его.
   */
  setThreadWorktree(threadId: string, worktree: Worktree): Thread {
    this.requireThread(threadId);
    this.tx(() => {
      const at = this.iso();
      this.run(
        "UPDATE threads SET worktree = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(worktree),
        at,
        threadId,
      );
      this.append(threadId, { type: "thread/worktreeChanged", worktree });
      if (worktree.state !== "active") {
        this.run("UPDATE threads SET archived = 1 WHERE id = ?", threadId);
        this.append(threadId, { type: "thread/archived" });
      }
    });
    return this.requireThread(threadId);
  }

  /** Режим агента треда (P2-07): действует со следующего хода. */
  setThreadMode(threadId: string, mode: AgentMode): Thread {
    this.requireThread(threadId);
    this.tx(() => {
      this.run("UPDATE threads SET mode = ?, updated_at = ? WHERE id = ?", mode, this.iso(), threadId);
      this.append(threadId, { type: "thread/modeChanged", mode });
    });
    return this.requireThread(threadId);
  }

  /** «Интернет» в треде (P5-03): действует со следующего хода. */
  setThreadWeb(threadId: string, on: boolean): Thread {
    this.requireThread(threadId);
    this.tx(() => {
      this.run("UPDATE threads SET web = ?, updated_at = ? WHERE id = ?", on ? 1 : 0, this.iso(), threadId);
      this.append(threadId, { type: "thread/webChanged", on });
    });
    return this.requireThread(threadId);
  }

  /** Режим рассуждений треда (D-087): действует со следующего хода. */
  setThreadEffort(threadId: string, effort: ReasoningEffort): Thread {
    this.requireThread(threadId);
    this.tx(() => {
      this.run("UPDATE threads SET effort = ?, updated_at = ? WHERE id = ?", effort, this.iso(), threadId);
      this.append(threadId, { type: "thread/effortChanged", effort });
    });
    return this.requireThread(threadId);
  }

  /** Тред продолжает другая модель (D-090). */
  setThreadModel(threadId: string, model: string): Thread {
    this.requireThread(threadId);
    this.tx(() => {
      this.run("UPDATE threads SET model = ?, updated_at = ? WHERE id = ?", model, this.iso(), threadId);
      this.append(threadId, { type: "thread/modelChanged", model });
    });
    return this.requireThread(threadId);
  }

  getThread(threadId: string): Thread | undefined {
    const row = this.stmt("SELECT * FROM threads WHERE id = ?").get(threadId) as ThreadRow | undefined;
    return row && toThread(row);
  }

  listThreads(includeArchived = false): Thread[] {
    // треды субагентов (P2-08) в общий список не попадают: их видно в карточке task родителя
    const sql = includeArchived
      ? "SELECT * FROM threads WHERE parent IS NULL ORDER BY updated_at DESC"
      : "SELECT * FROM threads WHERE archived = 0 AND parent IS NULL ORDER BY updated_at DESC";
    return (this.stmt(sql).all() as unknown as ThreadRow[]).map(toThread);
  }

  /** Начало первого сообщения пользователя — подпись треда в списке. */
  firstMessage(threadId: string, max = 120): string | undefined {
    const row = this.stmt("SELECT text FROM inbox WHERE thread_id = ? ORDER BY id LIMIT 1").get(threadId) as
      | { text: string }
      | undefined;
    const line = row?.text.trim().split("\n")[0]?.trim();
    return line ? line.slice(0, max) : undefined;
  }

  lastSeq(threadId: string): number {
    const row = this.stmt("SELECT last_seq FROM threads WHERE id = ?").get(threadId) as
      | { last_seq: number }
      | undefined;
    if (!row) throw new Error(`Тред ${threadId} не найден`);
    return row.last_seq;
  }

  /** Replay: события треда с seq > after, по возрастанию. */
  eventsAfter(threadId: string, after: number, limit = 10_000): DurableEvent[] {
    const rows = this.stmt(
      "SELECT data FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?",
    ).all(threadId, after, limit) as Array<{ data: string }>;
    return rows.map((r) => JSON.parse(r.data) as DurableEvent);
  }

  // ───────────────────────── ходы и inbox ─────────────────────────

  /**
   * Записывает промпт в durable inbox. queue — новый ход в очередь;
   * steer при идущем ходе — сообщение вольётся в этот ход на ближайшей границе шага.
   */
  enqueue(threadId: string, p: { text: string; mode: TurnMode; attachments?: string[] }): EnqueueResult {
    const thread = this.requireThread(threadId);
    if (thread.archived) throw new Error(`Тред ${threadId} в архиве`);
    return this.tx(() => {
      const at = this.iso();
      const running = p.mode === "steer" ? this.activeTurn(threadId) : undefined;
      const turnId = running?.id ?? newId("turn");
      if (!running) {
        this.run(
          "INSERT INTO turns (id, thread_id, status, mode, created_at) VALUES (?, ?, 'queued', ?, ?)",
          turnId,
          threadId,
          p.mode,
          at,
        );
      }
      this.run(
        "INSERT INTO inbox (thread_id, turn_id, mode, text, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        threadId,
        turnId,
        p.mode,
        p.text,
        p.attachments ? JSON.stringify(p.attachments) : null,
        at,
      );
      this.append(threadId, { type: "turn/queued", turnId, mode: p.mode, text: p.text });
      return { turnId, joined: Boolean(running) };
    });
  }

  getTurn(turnId: string): Turn | undefined {
    const row = this.stmt("SELECT * FROM turns WHERE id = ?").get(turnId) as TurnRow | undefined;
    return row && toTurn(row);
  }

  listTurns(threadId: string): Turn[] {
    return (
      this.stmt("SELECT * FROM turns WHERE thread_id = ? ORDER BY created_at, rowid").all(
        threadId,
      ) as unknown as TurnRow[]
    ).map(toTurn);
  }

  activeTurn(threadId: string): Turn | undefined {
    const row = this.stmt("SELECT * FROM turns WHERE thread_id = ? AND status = 'running' LIMIT 1").get(
      threadId,
    ) as TurnRow | undefined;
    return row && toTurn(row);
  }

  nextQueuedTurn(threadId: string): Turn | undefined {
    const row = this.stmt(
      "SELECT * FROM turns WHERE thread_id = ? AND status = 'queued' ORDER BY created_at, rowid LIMIT 1",
    ).get(threadId) as TurnRow | undefined;
    return row && toTurn(row);
  }

  /** Треды, где есть ходы в очереди (для запуска после рестарта). */
  threadsWithQueuedTurns(): string[] {
    return (
      this.stmt("SELECT DISTINCT thread_id FROM turns WHERE status = 'queued'").all() as Array<{
        thread_id: string;
      }>
    ).map((r) => r.thread_id);
  }

  startTurn(turnId: string): void {
    const turn = this.requireTurn(turnId);
    if (turn.status !== "queued") throw new Error(`Ход ${turnId} уже ${turn.status}`);
    this.tx(() => {
      this.run("UPDATE turns SET status = 'running', started_at = ? WHERE id = ?", this.iso(), turnId);
      this.append(turn.threadId, { type: "turn/started", turnId });
    });
  }

  hasPendingInbox(turnId: string): boolean {
    return Boolean(
      this.stmt("SELECT 1 FROM inbox WHERE turn_id = ? AND consumed_at IS NULL LIMIT 1").get(turnId),
    );
  }

  /**
   * Забирает непрочитанные сообщения хода и превращает их в userMessage-элементы.
   * Одна транзакция: после падения сообщение не потеряется и не задвоится.
   */
  consumeInbox(turnId: string, step: number): Item[] {
    const turn = this.requireTurn(turnId);
    return this.tx(() => {
      const rows = this.stmt(
        "SELECT id, text, attachments FROM inbox WHERE turn_id = ? AND consumed_at IS NULL ORDER BY id",
      ).all(turnId) as Array<{ id: number; text: string; attachments: string | null }>;
      const at = this.iso();
      const items: Item[] = [];
      for (const r of rows) {
        this.run("UPDATE inbox SET consumed_at = ? WHERE id = ?", at, r.id);
        const item: Item = {
          id: newId("itm"),
          threadId: turn.threadId,
          turnId,
          createdAt: at,
          type: "userMessage",
          text: r.text,
          ...(r.attachments ? { attachments: JSON.parse(r.attachments) as string[] } : {}),
        };
        this.recordItem(item, step);
        items.push(item);
      }
      return items;
    });
  }

  /**
   * Завершает ход. Для completed: если в inbox успели прийти steer-сообщения — не завершает
   * и возвращает false (раннер сделает ещё шаг). Для interrupted/failed непрочитанные
   * сообщения переезжают в новый ход в очереди. `limit` — ход остановил лимит шагов (P6-01).
   */
  finishTurn(
    turnId: string,
    status: "completed" | "interrupted" | "failed",
    error?: string,
    usage?: TokenUsage,
    limit?: number,
  ): boolean {
    const turn = this.requireTurn(turnId);
    return this.tx(() => {
      if (status === "completed" && this.hasPendingInbox(turnId)) return false;
      this.closeTurn(turn, status, error, usage, limit);
      return true;
    });
  }

  /**
   * Лимит шагов, на котором остановился последний законченный ход перед этим; undefined — он
   * закончил сам (P6-01). Оборванные ходы между ними не считаются: после ошибки модели
   * продолжать всё ещё надо с того же места.
   */
  limitBefore(turnId: string): number | undefined {
    const { threadId } = this.requireTurn(turnId);
    const turns = this.listTurns(threadId);
    const at = turns.findIndex((t) => t.id === turnId);
    const prev = turns.slice(0, Math.max(0, at)).findLast((t) => t.status === "completed");
    if (!prev) return undefined;
    const row = this.stmt(
      `SELECT json_extract(data, '$.limit') AS n FROM events
       WHERE thread_id = ? AND type = 'turn/completed' AND json_extract(data, '$.turnId') = ?
       ORDER BY seq DESC LIMIT 1`,
    ).get(threadId, prev.id) as { n: number | null } | undefined;
    return row?.n ?? undefined;
  }

  /** Отмена хода, который ещё стоит в очереди. */
  cancelQueuedTurn(turnId: string): boolean {
    const turn = this.requireTurn(turnId);
    if (turn.status !== "queued") return false;
    this.tx(() => {
      this.run(
        "UPDATE inbox SET consumed_at = ? WHERE turn_id = ? AND consumed_at IS NULL",
        this.iso(),
        turnId,
      );
      this.closeTurn(turn, "interrupted");
    });
    return true;
  }

  // ───────────────────────── элементы ─────────────────────────

  startItem(item: Item, step: number): void {
    this.tx(() => {
      this.insertItem(item, step, false);
      this.append(item.threadId, { type: "item/started", item });
    });
  }

  /** Несколько элементов одной транзакцией (все вызовы инструментов одного шага). */
  startItems(items: Item[], step: number): void {
    this.tx(() => {
      for (const item of items) this.startItem(item, step);
    });
  }

  /** Готовый элемент целиком: item/started + item/completed одной транзакцией. */
  recordItem(item: Item, step: number): void {
    this.tx(() => {
      this.insertItem(item, step, true);
      this.append(item.threadId, { type: "item/started", item });
      this.append(item.threadId, { type: "item/completed", item });
    });
  }

  completeItem(item: Item): void {
    this.tx(() => {
      const changed = this.run(
        "UPDATE items SET data = ?, done = 1 WHERE id = ?",
        JSON.stringify(item),
        item.id,
      );
      if (changed === 0) throw new Error(`Элемент ${item.id} не был начат`);
      this.append(item.threadId, { type: "item/completed", item });
    });
  }

  /**
   * Тихое обновление проекции без события (например, toolCall pending → running).
   * Это и есть persist-before-execute: статус на диске до побочных эффектов.
   */
  updateItem(item: Item): void {
    const changed = this.run(
      "UPDATE items SET data = ? WHERE id = ? AND done = 0",
      JSON.stringify(item),
      item.id,
    );
    if (changed === 0) throw new Error(`Элемент ${item.id} не найден или уже завершён`);
  }

  resolveApproval(item: Item, decision: ApprovalDecision): Item {
    if (item.type !== "approvalRequest") throw new Error(`${item.id} — не запрос одобрения`);
    const resolved: Item = { ...item, decision };
    this.tx(() => {
      this.append(item.threadId, { type: "approval/resolved", requestId: item.requestId, decision });
      this.completeItem(resolved);
    });
    return resolved;
  }

  getItem(itemId: string): HistoryEntry | undefined {
    const row = this.stmt("SELECT data, step, done FROM items WHERE id = ?").get(itemId) as
      | { data: string; step: number; done: number }
      | undefined;
    return row && { item: JSON.parse(row.data) as Item, step: row.step, done: row.done === 1 };
  }

  /** История треда в порядке появления элементов. */
  history(threadId: string): HistoryEntry[] {
    const rows = this.stmt("SELECT data, step, done FROM items WHERE thread_id = ? ORDER BY ord, rowid").all(
      threadId,
    ) as Array<{ data: string; step: number; done: number }>;
    return rows.map((r) => ({ item: JSON.parse(r.data) as Item, step: r.step, done: r.done === 1 }));
  }

  // ───────────────────────── журнал памяти (P3-03) ─────────────────────────

  /** BEGIN IMMEDIATE: заодно не даёт другому процессу с этой базой писать память одновременно. */
  transaction<T>(fn: () => T): T {
    return this.tx(fn);
  }

  addMemoryChange(c: MemoryChange): number {
    const r = this.stmt(
      "INSERT INTO memory_ledger (at, path, action, source, before, after, entry_before, entry_after, thread_id, turn_id, item_id, revert_to, quote, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      this.iso(),
      c.path,
      c.action,
      c.source,
      c.before,
      c.after,
      c.entryBefore ?? null,
      c.entryAfter ?? null,
      c.threadId ?? null,
      c.turnId ?? null,
      c.itemId ?? null,
      c.revertTo ?? null,
      c.quote ?? null,
      c.why ?? null,
    );
    return Number(r.lastInsertRowid);
  }

  getMemoryChange(id: number): MemoryLedgerEntry | undefined {
    const r = this.stmt("SELECT * FROM memory_ledger WHERE id = ?").get(id);
    return r ? toMemoryEntry(r as unknown as MemoryRow) : undefined;
  }

  /** Последняя запись о файле с id не больше `upTo`. */
  lastMemoryChange(path: string, upTo = Number.MAX_SAFE_INTEGER): MemoryLedgerEntry | undefined {
    const r = this.stmt(
      "SELECT * FROM memory_ledger WHERE path = ? AND id <= ? ORDER BY id DESC LIMIT 1",
    ).get(path, upTo);
    return r ? toMemoryEntry(r as unknown as MemoryRow) : undefined;
  }

  firstMemoryChangeAfter(path: string, id: number): MemoryLedgerEntry | undefined {
    const r = this.stmt("SELECT * FROM memory_ledger WHERE path = ? AND id > ? ORDER BY id LIMIT 1").get(
      path,
      id,
    );
    return r ? toMemoryEntry(r as unknown as MemoryRow) : undefined;
  }

  /** Журнал всего, что лежит в папках `dirs`, в том числе уже удалённых файлов; новые сверху. */
  memoryLogIn(dirs: string[], limit = 100): MemoryLedgerEntry[] {
    if (!dirs.length) return [];
    const where = dirs.map(() => "substr(path, 1, length(?) + 1) = ? || '/'").join(" OR ");
    const rows = this.db
      .prepare(`SELECT * FROM memory_ledger WHERE ${where} ORDER BY id DESC LIMIT ?`)
      .all(...dirs.flatMap((d) => [d, d]), limit);
    return (rows as unknown as MemoryRow[]).map(toMemoryEntry);
  }

  /** Правку отменили, и отмена в силе: более поздний откат к состоянию до отмены её снимает. */
  isMemoryChangeUndone(id: number): boolean {
    return Boolean(
      this.stmt(`SELECT 1 FROM memory_ledger u WHERE u.action = 'undo' AND u.revert_to = ? AND NOT EXISTS (
        SELECT 1 FROM memory_ledger r WHERE r.action = 'revert' AND r.path = u.path AND r.id > u.id
          AND r.revert_to < u.id) LIMIT 1`).get(id),
    );
  }

  /** Журнал файлов папки, новые сверху. */
  memoryLog(paths: string[], limit = 50): MemoryLedgerEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_ledger WHERE path IN (${paths.map(() => "?").join(", ")}) ORDER BY id DESC LIMIT ?`,
      )
      .all(...paths, limit);
    return (rows as unknown as MemoryRow[]).map(toMemoryEntry);
  }

  // ───────────────────────── поиск по сессиям (P3-04) ─────────────────────────

  /**
   * Ходы других тредов, где есть хотя бы одно из слов (подстрока от трёх символов), похожие — первыми.
   * Субагентов в индексе нет; архив — только по флагу.
   */
  searchTurns(
    terms: string[],
    opts: { exceptThread?: string; archived?: boolean; limit?: number } = {},
  ): SearchTurn[] {
    if (!terms.length) return [];
    const match = terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(" OR ");
    const rows = this.stmt(
      `SELECT d.item_id, d.turn_id FROM search_fts
         JOIN search_docs d ON d.id = search_fts.rowid
         JOIN threads t ON t.id = d.thread_id
       WHERE search_fts MATCH ? AND d.thread_id <> ? AND (t.archived = 0 OR ?)
       ORDER BY bm25(search_fts), d.id DESC LIMIT 200`,
    ).all(match, opts.exceptThread ?? "", opts.archived ? 1 : 0) as Array<{
      item_id: string;
      turn_id: string;
    }>;
    const best = new Map<string, string>();
    for (const r of rows) if (!best.has(r.turn_id)) best.set(r.turn_id, r.item_id);
    return [...best].slice(0, opts.limit ?? 5).flatMap(([turnId, itemId]) => {
      const item = this.getItem(itemId)?.item;
      const thread = item && this.getThread(item.threadId);
      if (!item || !thread) return [];
      const text = (type: string, order: "ASC" | "DESC") => {
        const r = this.stmt(
          `SELECT data FROM items WHERE thread_id = ? AND turn_id = ? AND type = ? AND done = 1 ORDER BY ord ${order} LIMIT 1`,
        ).get(thread.id, turnId, type) as { data: string } | undefined;
        return r && (JSON.parse(r.data) as { text: string }).text;
      };
      const question = text("userMessage", "ASC");
      const answer = text("agentMessage", "DESC");
      const hit =
        item.type === "toolCall"
          ? { itemId, type: item.type, text: item.content ?? "", tool: item.tool }
          : { itemId, type: item.type, text: "text" in item ? item.text : "" };
      return [
        {
          threadId: thread.id,
          turnId,
          title: thread.title,
          cwd: thread.cwd,
          at: item.createdAt,
          ...(question ? { question } : {}),
          ...(answer ? { answer } : {}),
          hit,
        },
      ];
    });
  }

  // ───────────────────────── Rewind и fork (P2-05) ─────────────────────────

  /**
   * Убрать из истории элемент и всё после него (проекции), записать `thread/rewound` в журнал.
   * Журнал событий не переписывается: replay видит и старые элементы, и событие обрезки.
   * Нельзя во время хода и при ходах в очереди — их сообщения относятся к обрезанной истории.
   */
  rewindThread(threadId: string, itemId: string, tree?: string): { removed: number; text?: string } {
    this.requireThread(threadId);
    const row = this.stmt("SELECT ord, data FROM items WHERE id = ? AND thread_id = ?").get(
      itemId,
      threadId,
    ) as { ord: number; data: string } | undefined;
    if (!row) throw new Error(`Элемент ${itemId} не найден в треде ${threadId}`);
    const busy = this.stmt(
      "SELECT 1 FROM turns WHERE thread_id = ? AND status IN ('running', 'queued') LIMIT 1",
    ).get(threadId);
    if (busy) throw new Error("Откат невозможен, пока идёт ход или есть ходы в очереди: прерви их");
    const item = JSON.parse(row.data) as Item;
    return this.tx(() => {
      const turnIds = (
        this.stmt("SELECT DISTINCT turn_id FROM items WHERE thread_id = ? AND ord >= ?").all(
          threadId,
          row.ord,
        ) as Array<{
          turn_id: string;
        }>
      ).map((r) => r.turn_id);
      const removed = this.run("DELETE FROM items WHERE thread_id = ? AND ord >= ?", threadId, row.ord);
      for (const t of turnIds) {
        const left = this.stmt("SELECT 1 FROM items WHERE turn_id = ? LIMIT 1").get(t);
        if (left) continue;
        this.run("DELETE FROM inbox WHERE turn_id = ?", t);
        this.run("DELETE FROM turns WHERE id = ?", t);
      }
      this.append(threadId, { type: "thread/rewound", itemId, ...(tree ? { tree } : {}) });
      return { removed, ...(item.type === "userMessage" ? { text: item.text } : {}) };
    });
  }

  /**
   * Новый тред в той же папке с копией истории до `fromItemId` (не включая); без него — всей.
   * Копии получают новые id; ссылки между элементами (компакция, снимки) пересчитываются.
   * Исходный тред не меняется. Незавершённые ходы не копируются.
   */
  forkThread(threadId: string, fromItemId?: string): Thread {
    const src = this.requireThread(threadId);
    let entries = this.history(threadId);
    if (fromItemId !== undefined) {
      const i = entries.findIndex((e) => e.item.id === fromItemId);
      if (i < 0) throw new Error(`Элемент ${fromItemId} не найден в треде ${threadId}`);
      entries = entries.slice(0, i);
    }
    const turns = new Map(this.listTurns(threadId).map((t) => [t.id, t]));
    // ход, от которого ветка взяла только часть, токены и лимит не наследует: они про весь ход
    const cutTurn = fromItemId === undefined ? undefined : this.getItem(fromItemId)?.item.turnId;
    const ends = new Map<string, { usage?: TokenUsage; limit?: number }>();
    for (const e of this.eventsAfter(threadId, 0, Number.MAX_SAFE_INTEGER))
      if (e.type === "turn/completed" && e.turnId !== cutTurn)
        ends.set(e.turnId, {
          ...(e.usage ? { usage: e.usage } : {}),
          ...(e.limit ? { limit: e.limit } : {}),
        });
    entries = entries.filter((e) => {
      const st = turns.get(e.item.turnId)?.status;
      return st === "completed" || st === "interrupted" || st === "failed";
    });
    const at = this.iso();
    const thread: Thread = {
      id: newId("thr"),
      title: `${src.title} · ветка`,
      cwd: src.cwd,
      model: src.model,
      createdAt: at,
      updatedAt: at,
      archived: false,
      forkedFrom: { threadId, ...(fromItemId !== undefined ? { itemId: fromItemId } : {}) },
      ...(src.mode === "plan" ? { mode: "plan" as const } : {}),
      ...(src.web ? { web: true } : {}),
      ...(src.effort ? { effort: src.effort } : {}),
    };
    const ids = new Map<string, string>();
    for (const e of entries) ids.set(e.item.id, newId("itm"));
    const turnIds = new Map<string, string>();
    const mapId = (id: string) => ids.get(id) ?? id;
    this.tx(() => {
      this.run(
        "INSERT INTO threads (id, title, cwd, model, created_at, updated_at, forked_from, mode, web, effort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        thread.id,
        thread.title,
        thread.cwd,
        thread.model,
        at,
        at,
        JSON.stringify(thread.forkedFrom),
        thread.mode ?? "build",
        thread.web ? 1 : 0,
        thread.effort ?? null,
      );
      // ходы ветки — копии: разобранное в исходном чате второй раз не нужно
      this.run(
        "UPDATE threads SET learned = (SELECT learned FROM threads WHERE id = ?) WHERE id = ?",
        threadId,
        thread.id,
      );
      this.append(thread.id, { type: "thread/started", thread });
      let openTurn: { old: string; status: Turn["status"] } | undefined;
      const closeOpen = () => {
        if (!openTurn) return;
        const st = openTurn.status as "completed" | "interrupted" | "failed";
        this.append(thread.id, {
          type: "turn/completed",
          turnId: turnIds.get(openTurn.old) as string,
          status: st,
          ...ends.get(openTurn.old),
        });
        openTurn = undefined;
      };
      for (const e of entries) {
        const old = e.item.turnId;
        if (!turnIds.has(old)) {
          closeOpen();
          const src_ = turns.get(old) as Turn;
          const nt = newId("turn");
          turnIds.set(old, nt);
          this.run(
            "INSERT INTO turns (id, thread_id, status, mode, created_at, started_at, ended_at, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            nt,
            thread.id,
            src_.status,
            src_.mode,
            src_.createdAt,
            src_.startedAt ?? null,
            src_.endedAt ?? null,
            src_.error ?? null,
          );
          this.append(thread.id, { type: "turn/started", turnId: nt });
          openTurn = { old, status: src_.status };
        }
        const copy = remapItem(e.item, {
          id: mapId(e.item.id),
          threadId: thread.id,
          turnId: turnIds.get(old) as string,
          mapId,
        });
        this.insertItem(copy, e.step, e.done);
        this.append(thread.id, { type: "item/started", item: copy });
        if (e.done) this.append(thread.id, { type: "item/completed", item: copy });
      }
      closeOpen();
    });
    return thread;
  }

  // ───────────────────────── восстановление ─────────────────────────

  /**
   * Вызывается при старте демона. Ходы «running» осиротели: незавершённые вызовы → failed
   * (без повторного выполнения), прочие незавершённые элементы закрываются как есть, ход → failed.
   */
  recover(): RecoveryReport {
    const report: RecoveryReport = { turns: 0, toolCalls: 0 };
    const orphans = this.stmt("SELECT * FROM turns WHERE status = 'running'").all() as unknown as TurnRow[];
    for (const row of orphans) {
      const turn = toTurn(row);
      this.tx(() => {
        const open = this.stmt(
          "SELECT data FROM items WHERE turn_id = ? AND done = 0 ORDER BY ord, rowid",
        ).all(turn.id) as Array<{ data: string }>;
        for (const { data } of open) {
          const item = JSON.parse(data) as Item;
          if (item.type === "toolCall") {
            report.toolCalls++;
            this.completeItem({
              ...item,
              status: "failed",
              content: item.status === "running" ? RECOVERY_RUNNING : RECOVERY_PENDING,
            });
          } else if (item.type === "approvalRequest") {
            this.resolveApproval(item, "cancel");
          } else {
            this.completeItem(item);
          }
        }
        this.closeTurn(turn, "failed", RECOVERY_TURN_ERROR);
      });
      report.turns++;
    }
    return report;
  }

  // ───────────────────────── внутреннее ─────────────────────────

  private closeTurn(
    turn: Turn,
    status: "completed" | "interrupted" | "failed",
    error?: string,
    usage?: TokenUsage,
    limit?: number,
  ): void {
    const at = this.iso();
    this.run(
      "UPDATE turns SET status = ?, ended_at = ?, error = ? WHERE id = ?",
      status,
      at,
      error ?? null,
      turn.id,
    );
    this.append(turn.threadId, {
      type: "turn/completed",
      turnId: turn.id,
      status,
      ...(error !== undefined ? { error } : {}),
      ...(usage ? { usage } : {}),
      ...(limit ? { limit } : {}),
    });
    // steer-сообщения, не успевшие попасть в ход, переезжают в новый ход.
    const leftovers = this.stmt(
      "SELECT id, text FROM inbox WHERE turn_id = ? AND consumed_at IS NULL ORDER BY id",
    ).all(turn.id) as Array<{ id: number; text: string }>;
    if (leftovers.length === 0) return;
    const nextId = newId("turn");
    this.run(
      "INSERT INTO turns (id, thread_id, status, mode, created_at) VALUES (?, ?, 'queued', 'queue', ?)",
      nextId,
      turn.threadId,
      at,
    );
    for (const l of leftovers) {
      this.run("UPDATE inbox SET turn_id = ?, mode = 'queue' WHERE id = ?", nextId, l.id);
      this.append(turn.threadId, { type: "turn/queued", turnId: nextId, mode: "queue", text: l.text });
    }
  }

  private insertItem(item: Item, step: number, done: boolean): void {
    const seq = this.lastSeq(item.threadId) + 1;
    this.run(
      "INSERT INTO items (id, thread_id, turn_id, step, ord, type, done, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      item.id,
      item.threadId,
      item.turnId,
      step,
      seq,
      item.type,
      done ? 1 : 0,
      JSON.stringify(item),
    );
  }

  /** Добавляет событие в журнал. Только внутри tx(). */
  private append(threadId: string, body: EventBody): DurableEvent {
    if (this.depth === 0) throw new Error("append вне транзакции");
    const seq = this.lastSeq(threadId) + 1;
    const at = this.iso();
    const event = DurableEvent.parse({ ...body, seq, threadId, at });
    this.run("UPDATE threads SET last_seq = ?, updated_at = ? WHERE id = ?", seq, at, threadId);
    this.run(
      "INSERT INTO events (thread_id, seq, type, at, data) VALUES (?, ?, ?, ?, ?)",
      threadId,
      seq,
      event.type,
      at,
      JSON.stringify(event),
    );
    this.pending.push(event);
    return event;
  }

  /** Вложенные вызовы сливаются во внешнюю транзакцию; события рассылаются после COMMIT. */
  private tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    let result: T;
    try {
      result = fn();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      this.pending = [];
      throw e;
    } finally {
      this.depth = 0;
    }
    const events = this.pending;
    this.pending = [];
    for (const ev of events) {
      for (const l of this.listeners) {
        try {
          l(ev);
        } catch {
          // подписчик не должен ломать запись журнала
        }
      }
    }
    return result;
  }

  private requireThread(threadId: string): Thread {
    const t = this.getThread(threadId);
    if (!t) throw new Error(`Тред ${threadId} не найден`);
    return t;
  }

  private requireTurn(turnId: string): Turn {
    const t = this.getTurn(turnId);
    if (!t) throw new Error(`Ход ${turnId} не найден`);
    return t;
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  private run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.stmt(sql).run(...params).changes);
  }

  private iso(): string {
    return this.now().toISOString();
  }
}

interface MemoryRow {
  id: number;
  at: string;
  path: string;
  action: MemoryChange["action"];
  source: MemoryChange["source"];
  before: string | null;
  after: string | null;
  entry_before: string | null;
  entry_after: string | null;
  thread_id: string | null;
  turn_id: string | null;
  item_id: string | null;
  revert_to: number | null;
  quote: string | null;
  why: string | null;
}

function toMemoryEntry(r: MemoryRow): MemoryLedgerEntry {
  return {
    id: r.id,
    at: r.at,
    path: r.path,
    action: r.action,
    source: r.source,
    before: r.before,
    after: r.after,
    ...(r.entry_before !== null ? { entryBefore: r.entry_before } : {}),
    ...(r.entry_after !== null ? { entryAfter: r.entry_after } : {}),
    ...(r.thread_id !== null ? { threadId: r.thread_id } : {}),
    ...(r.turn_id !== null ? { turnId: r.turn_id } : {}),
    ...(r.item_id !== null ? { itemId: r.item_id } : {}),
    ...(r.revert_to !== null ? { revertTo: r.revert_to } : {}),
    ...(r.quote !== null ? { quote: r.quote } : {}),
    ...(r.why !== null ? { why: r.why } : {}),
  };
}

/** Копия элемента для fork: новые id треда/хода/элемента, ссылки на другие элементы — через mapId. */
function remapItem(
  item: Item,
  m: { id: string; threadId: string; turnId: string; mapId: (id: string) => string },
): Item {
  const base = { ...item, id: m.id, threadId: m.threadId, turnId: m.turnId } as Item;
  if (base.type === "compaction") {
    return {
      ...base,
      ...(base.keepFrom !== undefined ? { keepFrom: m.mapId(base.keepFrom) } : {}),
      ...(base.pruned ? { pruned: base.pruned.map(m.mapId) } : {}),
      ...(base.prunedArgs ? { prunedArgs: base.prunedArgs.map(m.mapId) } : {}),
    };
  }
  if (base.type === "snapshot") return { ...base, beforeItemId: m.mapId(base.beforeItemId) };
  return base;
}

function toThread(r: ThreadRow): Thread {
  return {
    id: r.id,
    title: r.title,
    cwd: r.cwd,
    model: r.model,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    archived: r.archived === 1,
    ...(r.forked_from ? { forkedFrom: JSON.parse(r.forked_from) as NonNullable<Thread["forkedFrom"]> } : {}),
    ...(r.mode === "plan" ? { mode: "plan" as const } : {}),
    ...(r.web ? { web: true } : {}),
    ...(r.effort ? { effort: r.effort as ReasoningEffort } : {}),
    ...(r.parent ? { parent: JSON.parse(r.parent) as NonNullable<Thread["parent"]> } : {}),
    ...(r.worktree ? { worktree: JSON.parse(r.worktree) as Worktree } : {}),
    ...(r.schedule ? { schedule: r.schedule } : {}),
  };
}

function toSchedule(r: ScheduleRow): ScheduleRecord {
  return {
    id: r.id,
    title: r.title,
    text: r.text,
    cwd: r.cwd,
    web: r.web === 1,
    ...(r.effort ? { effort: r.effort as ReasoningEffort } : {}),
    time: r.time,
    days: JSON.parse(r.days) as number[],
    enabled: r.enabled === 1,
    since: r.since,
    createdAt: r.created_at,
  };
}

function toTurn(r: TurnRow): Turn {
  return {
    id: r.id,
    threadId: r.thread_id,
    status: r.status,
    mode: r.mode,
    createdAt: r.created_at,
    ...(r.started_at ? { startedAt: r.started_at } : {}),
    ...(r.ended_at ? { endedAt: r.ended_at } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}
