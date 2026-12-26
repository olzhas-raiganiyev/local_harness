import { stat } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import {
  type ApprovalDecision,
  type ClientMethod,
  type DurableEvent,
  ErrorCode,
  type ItemDelta,
  isClientMethod,
  type LogEntry,
  type MemoryFileView,
  type MemoryLogEntry,
  type ModelState,
  parseClientParams,
  type ServerParams,
  ServerRequests,
  type ThreadInfo,
  type Worktree,
} from "@harness/protocol";
import { AttachmentError } from "../attachments.js";
import { dictationHint } from "../dictation-hint.js";
import type { Harness } from "../harness.js";
import type { Journal } from "../journal.js";
import type { MemoryFile, MemoryStore } from "../memory.js";
import type { QuestionAnswer, QuestionRequest } from "../modes.js";
import { Scheduler } from "../schedule.js";
import type { MemoryLedgerEntry } from "../store/store.js";
import { staleSkills } from "../tidy.js";
import type { ApprovalRequest } from "../tool-host.js";
import { actionOf } from "./actions.js";
import { BrowserBroker, type BrowserPeer } from "./browser-broker.js";

function stripUndefined(a: { answer?: string | undefined; skipped?: boolean | undefined }): QuestionAnswer {
  return {
    ...(a.answer !== undefined ? { answer: a.answer } : {}),
    ...(a.skipped !== undefined ? { skipped: a.skipped } : {}),
  };
}

/** Канал текстовых сообщений к одному клиенту (WebSocket, память в тестах). */
export interface ServerTransport {
  send(text: string): void;
  onMessage(cb: (text: string) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Эти запросы пишет в журнал сам dispatch: раньше запроса к модели или с тем, чего нет в ответе. */
const SELF_LOGGED = new Set<ClientMethod>(["turn/start", "schedule/run", "schedule/remove"]);

interface PendingApproval {
  req: ApprovalRequest;
  resolve: (d: ApprovalDecision) => void;
}

/**
 * Посредник одобрений: runner ждёт решения, сервер рассылает approval/request всем клиентам треда.
 * Первый ответ побеждает. Клиент, подключившийся позже, получает висящие запросы при подписке.
 */
export class ApprovalBroker {
  private readonly pending = new Map<string, PendingApproval>();
  private listener: ((req: ApprovalRequest) => void) | undefined;
  private changed: ((threadId: string) => void) | undefined;

  readonly request = (req: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision> =>
    new Promise((resolve) => {
      const done = (d: ApprovalDecision) => {
        if (!this.pending.delete(req.requestId)) return;
        resolve(d);
        this.changed?.(req.threadId);
      };
      this.pending.set(req.requestId, { req, resolve: done });
      signal.addEventListener("abort", () => done("cancel"), { once: true });
      this.listener?.(req);
      this.changed?.(req.threadId);
    });

  /** Запрос появился или на него ответили. */
  onChange(listener: ((threadId: string) => void) | undefined): void {
    this.changed = listener;
  }

  onRequest(listener: (req: ApprovalRequest) => void): void {
    this.listener = listener;
  }

  resolve(requestId: string, decision: ApprovalDecision): boolean {
    const p = this.pending.get(requestId);
    if (!p) return false;
    p.resolve(decision);
    return true;
  }

  find(requestId: string): ApprovalRequest | undefined {
    return this.pending.get(requestId)?.req;
  }

  pendingFor(threadId: string): ApprovalRequest[] {
    return [...this.pending.values()].filter((p) => p.req.threadId === threadId).map((p) => p.req);
  }
}

/**
 * Посредник вопросов ask_user (P2-07): как одобрения — запрос всем клиентам треда, первый ответ
 * побеждает, переподключившийся клиент получает висящий вопрос. Прерывание хода — skipped.
 */
export class QuestionBroker {
  private readonly pending = new Map<
    string,
    { req: QuestionRequest; resolve: (a: QuestionAnswer) => void }
  >();
  private listener: ((req: QuestionRequest) => void) | undefined;
  private changed: ((threadId: string) => void) | undefined;

  readonly request = (req: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer> =>
    new Promise((resolve) => {
      const done = (a: QuestionAnswer) => {
        if (!this.pending.delete(req.requestId)) return;
        resolve(a);
        this.changed?.(req.threadId);
      };
      this.pending.set(req.requestId, { req, resolve: done });
      signal.addEventListener("abort", () => done({ skipped: true }), { once: true });
      this.listener?.(req);
      this.changed?.(req.threadId);
    });

  /** Запрос появился или на него ответили. */
  onChange(listener: ((threadId: string) => void) | undefined): void {
    this.changed = listener;
  }

  onRequest(listener: (req: QuestionRequest) => void): void {
    this.listener = listener;
  }

  resolve(requestId: string, answer: QuestionAnswer): boolean {
    const p = this.pending.get(requestId);
    if (!p) return false;
    p.resolve(answer);
    return true;
  }

  find(requestId: string): QuestionRequest | undefined {
    return this.pending.get(requestId)?.req;
  }

  pendingFor(threadId: string): QuestionRequest[] {
    return [...this.pending.values()].filter((p) => p.req.threadId === threadId).map((p) => p.req);
  }
}

class Connection implements BrowserPeer {
  readonly threads = new Set<string>();
  readonly transport: ServerTransport;
  private readonly server: RpcServer;
  private nextId = 1;

  constructor(transport: ServerTransport, server: RpcServer) {
    this.transport = transport;
    this.server = server;
  }

  send(msg: object): void {
    try {
      this.transport.send(JSON.stringify({ jsonrpc: "2.0", ...msg }));
    } catch {
      // клиент ушёл — его уберёт onClose
    }
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params });
  }

  /** Запрос сервер → клиент; ответ придёт в handleResponse. */
  askApproval(req: ApprovalRequest): void {
    const params: ServerParams<"approval/request"> = {
      threadId: req.threadId,
      turnId: req.turnId,
      itemId: req.itemId,
      requestId: req.requestId,
      action: req.action,
    };
    this.send({ id: `srv-${this.nextId++}:${req.requestId}`, method: "approval/request", params });
  }

  askQuestion(req: QuestionRequest): void {
    const params: ServerParams<"question/ask"> = {
      threadId: req.threadId,
      turnId: req.turnId,
      itemId: req.itemId,
      requestId: req.requestId,
      question: req.question,
      ...(req.options ? { options: req.options } : {}),
    };
    this.send({ id: `srv-${this.nextId++}:${req.requestId}`, method: "question/ask", params });
  }

  /** Команда браузеру агента: только тому клиенту, у которого живут страницы. */
  askBrowser(requestId: string, method: string, params: object): void {
    this.send({ id: `srv-${this.nextId++}:${requestId}`, method, params });
  }

  handleResponse(id: string, result: unknown, error?: unknown): void {
    const requestId = id.split(":").slice(1).join(":");
    if (!requestId) return;
    if (requestId.startsWith("brw_")) {
      this.server.browser.settle(this, requestId, result, error);
      return;
    }
    if (result === undefined) return;
    // вопросы ask_user — requestId с префиксом qst_, одобрения — все остальные
    if (requestId.startsWith("qst_")) {
      const q = ServerRequests["question/ask"].result.safeParse(result);
      const asked = this.server.questions.find(requestId);
      if (q.success && this.server.questions.resolve(requestId, stripUndefined(q.data)) && asked)
        this.server.answered(asked, q.data.skipped ? "skipped" : undefined, q.data.answer);
      return;
    }
    const parsed = ServerRequests["approval/request"].result.safeParse(result);
    const asked = this.server.approvals.find(requestId);
    if (parsed.success && this.server.approvals.resolve(requestId, parsed.data.decision) && asked)
      this.server.answered(asked, parsed.data.decision);
  }
}

function memoryFileView(m: MemoryStore, f: MemoryFile): MemoryFileView {
  const { target, title, path, used, limit } = f;
  return { target, title, path, used, limit, text: m.text(target) };
}

/**
 * JSON-RPC сервер harnessd (ADR-0002): методы клиента → SessionStore/Runner,
 * durable-события и дельты → подписанным на тред клиентам, одобрения — через ApprovalBroker.
 */
export class RpcServer {
  readonly approvals: ApprovalBroker;
  readonly questions: QuestionBroker;
  readonly browser: BrowserBroker;
  /** Расписание (P6-02): задачи пойдут после `start()`, его вызывает демон. */
  readonly schedules: Scheduler;
  private readonly h: Harness;
  private readonly connections = new Set<Connection>();
  private readonly offs: Array<() => void> = [];
  /** О какой беде с моделью уже записано в журнал. */
  private problem: string | undefined;
  /** Когда в чате вернулись к сообщению: новый текст сразу за этим — кнопка «Изменить». */
  private readonly rewound = new Map<string, number>();

  constructor(
    harness: Harness,
    approvals: ApprovalBroker,
    questions: QuestionBroker = new QuestionBroker(),
    browser: BrowserBroker = new BrowserBroker(),
  ) {
    this.h = harness;
    this.browser = browser;
    this.approvals = approvals;
    this.questions = questions;
    questions.onRequest((req) => {
      for (const c of this.connections) if (c.threads.has(req.threadId)) c.askQuestion(req);
    });
    this.offs.push(harness.store.subscribe((e) => this.broadcast(e.threadId, "thread/event", e)));
    this.offs.push(harness.runner.onDelta((d: ItemDelta) => this.broadcast(d.threadId, "item/delta", d)));
    const changed = (threadId: string) => this.infoChanged(threadId);
    this.schedules = new Scheduler({
      store: harness.store,
      runner: harness.runner,
      models: harness.models,
      model: () => harness.model,
      journal: harness.journal,
      appOpen: () => browser.ready,
      waiting: (threadId) => this.waiting(threadId),
    });
    this.offs.push(
      this.schedules.onChange((schedules) => {
        for (const c of this.connections) c.notify("schedule/changed", { schedules });
      }),
      this.schedules.onNotice((n) => {
        for (const c of this.connections) c.notify("schedule/notice", n);
      }),
    );
    const asked = (threadId: string) => {
      changed(threadId);
      this.schedules.runChanged(threadId);
      // человек ответил, и ход пошёл дальше: модель снова нужна чату
      if (!this.waiting(threadId)) harness.learner?.yieldModel();
    };
    const { learner } = harness;
    if (learner)
      this.offs.push(
        learner.onChange(() => {
          for (const c of this.connections) c.notify("learn/changed", learner.state());
        }),
      );
    approvals.onChange(asked);
    questions.onChange(asked);
    this.offs.push(harness.runner.onContext(changed));
    const models = harness.models?.onChange(() => {
      for (const c of this.connections) c.notify("model/changed", this.modelState());
    });
    if (models) this.offs.push(models);
    this.offs.push(
      harness.store.subscribe((e) => {
        if (e.type.startsWith("turn/")) changed(e.threadId);
      }),
    );
    approvals.onRequest((req) => {
      for (const c of this.connections) if (c.threads.has(req.threadId)) c.askApproval(req);
    });
  }

  get clientCount(): number {
    return this.connections.size;
  }

  /** Разбирать законченные чаты, когда модель свободна (P6-05); вызывает демон. */
  startLearning(): void {
    this.h.learner?.start((threadId) => this.waiting(threadId) !== undefined);
  }

  connect(transport: ServerTransport): void {
    const conn = new Connection(transport, this);
    this.connections.add(conn);
    transport.onClose(() => {
      this.connections.delete(conn);
      this.browser.detach(conn);
    });
    transport.onMessage((text) => {
      void this.receive(conn, text);
    });
  }

  close(): void {
    this.schedules.stop();
    for (const off of this.offs) off();
    this.approvals.onChange(undefined);
    this.questions.onChange(undefined);
    for (const c of this.connections) {
      this.browser.detach(c);
      c.transport.close();
    }
    this.connections.clear();
  }

  private broadcast(threadId: string, method: string, params: DurableEvent | ItemDelta): void {
    for (const c of this.connections) if (c.threads.has(threadId)) c.notify(method, params);
  }

  /** Чего чат ждёт от человека. */
  private waiting(threadId: string): string | undefined {
    const [approval] = this.approvals.pendingFor(threadId);
    if (approval) return `Ждёт твоего разрешения: ${approval.action.summary}`;
    const [question] = this.questions.pendingFor(threadId);
    return question && `Спрашивает: ${question.question}`;
  }

  /** Живые сведения о треде для списка: что с ним сейчас, как назвать, сколько занято контекста. */
  private info(threadId: string): ThreadInfo {
    const { store, runner } = this.h;
    const turn = store.activeTurn(threadId);
    const status = this.waiting(threadId)
      ? "waiting"
      : turn
        ? "running"
        : store.nextQueuedTurn(threadId)
          ? "queued"
          : ("idle" as const);
    const preview = store.firstMessage(threadId);
    const context = runner.contextOf(threadId);
    const usage = turn && runner.usageOf(threadId);
    const speed = runner.speedOf(threadId);
    return {
      status,
      ...(turn?.startedAt ? { since: turn.startedAt } : {}),
      ...(preview ? { preview } : {}),
      ...(context ? { context } : {}),
      ...(usage ? { usage } : {}),
      ...(speed ? { speed } : {}),
      ...(status === "idle" && store.isUnseen(threadId) ? { unseen: true } : {}),
    };
  }

  private infoChanged(threadId: string): void {
    // треды субагентов в списке не показываются
    if (this.connections.size === 0 || this.h.store.getThread(threadId)?.parent) return;
    const info = this.info(threadId);
    for (const c of this.connections) c.notify("thread/info", { threadId, info });
  }

  private subscribe(conn: Connection, threadId: string): void {
    const fresh = !conn.threads.has(threadId);
    conn.threads.add(threadId);
    // висящие одобрения доходят и до клиента, подключившегося после запроса (переподключение UI)
    if (fresh) for (const req of this.approvals.pendingFor(threadId)) conn.askApproval(req);
    if (fresh) for (const req of this.questions.pendingFor(threadId)) conn.askQuestion(req);
  }

  private async receive(conn: Connection, text: string): Promise<void> {
    let msg: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      conn.send({ id: null, error: { code: ErrorCode.ParseError, message: "Невалидный JSON" } });
      return;
    }
    const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : undefined;
    // ответ клиента на наш approval/request
    if (msg.method === undefined && typeof id === "string" && id.startsWith("srv-")) {
      conn.handleResponse(id, msg.result, msg.error);
      return;
    }
    if (typeof msg.method !== "string") {
      conn.send({ id: id ?? null, error: { code: ErrorCode.InvalidRequest, message: "Нет поля method" } });
      return;
    }
    if (id === undefined) return; // уведомления от клиента не предусмотрены
    if (!isClientMethod(msg.method)) {
      conn.send({ id, error: { code: ErrorCode.MethodNotFound, message: `Нет метода ${msg.method}` } });
      return;
    }
    try {
      const result = await this.dispatch(conn, msg.method, msg.params);
      if (!SELF_LOGGED.has(msg.method)) this.acted(msg.method, msg.params, result);
      conn.send({ id, result });
    } catch (e) {
      this.refused(msg.method, msg.params, e);
      const code = e instanceof RpcError ? e.code : ErrorCode.Internal;
      conn.send({ id, error: { code, message: (e as Error).message } });
    }
  }

  private params<M extends ClientMethod>(method: M, raw: unknown) {
    const r = parseClientParams(method, raw);
    if (!r.ok) throw new RpcError(ErrorCode.InvalidParams, r.error);
    return r.value;
  }

  private modelState(): ModelState {
    const { models, model: key, efforts, reasoningEffort: effort } = this.h;
    const state = models?.state(effort) ?? { current: { key, efforts, effort }, models: [] };
    if (state.problem && state.problem !== this.problem)
      this.h.journal?.write({
        kind: "problem",
        code: "unavailable",
        text: state.problem,
        server: this.h.journal.server,
      });
    this.problem = state.problem;
    return state;
  }

  // ───── журнал (U-06) ─────

  private acted(method: ClientMethod, raw: unknown, result: unknown): void {
    const a = this.h.journal && actionOf(method, raw, result);
    if (!a) return;
    const { threadId = "" } = a.who;
    // между возвратом и отправкой человек не успел бы ничего нажать
    const edited = a.action === "send" && Date.now() - (this.rewound.get(threadId) ?? 0) < 1000;
    if (a.action === "rewind") this.rewound.set(threadId, Date.now());
    else this.rewound.delete(threadId);
    const { who, body, action, ...rest } = a;
    this.h.journal?.action(edited ? "edit" : action, { ...who, ...rest }, body);
  }

  private refused(method: ClientMethod, raw: unknown, e: unknown): void {
    const { journal } = this.h;
    if (!journal || method.startsWith("log/")) return;
    const why = (e as Error).message;
    const a = actionOf(method, raw);
    if (a) {
      const { who, body, action, ...rest } = a;
      journal.action(action, { ...who, ...rest, refused: why }, body);
    } else
      journal.write(
        { kind: "error", where: "request", text: `${method}: ${why}` },
        { text: why, ...(e instanceof RpcError || !(e as Error).stack ? {} : { stack: (e as Error).stack }) },
      );
  }

  /** Человек ответил на карточку: разрешение или вопрос агента. */
  answered(req: ApprovalRequest | QuestionRequest, value: string | undefined, answer = ""): void {
    const about = "action" in req ? req.action.summary : req.question;
    const detail = "action" in req ? (req.action.detail ?? "") : answer && `Ответ: ${answer}`;
    this.h.journal?.action(
      "action" in req ? "approval" : "answer",
      {
        threadId: this.h.store.getThread(req.threadId)?.parent?.threadId ?? req.threadId,
        turnId: req.turnId,
        ...(value ? { value } : {}),
        text: answer || about,
      },
      { text: [about, detail].filter(Boolean).join("\n\n") },
    );
  }

  private named(e: LogEntry): LogEntry {
    const threadTitle = e.threadId && this.h.store.getThread(e.threadId)?.title;
    return threadTitle ? { ...e, threadTitle } : e;
  }

  private get journal(): Journal {
    const { journal } = this.h;
    if (!journal) throw new RpcError(ErrorCode.InvalidRequest, "Журнал не ведётся");
    return journal;
  }

  private thread(threadId: string) {
    const t = this.h.store.getThread(threadId);
    if (!t) throw new RpcError(ErrorCode.ThreadNotFound, `Тред ${threadId} не найден`);
    return t;
  }

  /** Отказ ядра (конфликт, лимит, уже отменено) — ошибка запроса, а не сервера. */
  private attempt<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
    }
  }

  private logEntry(e: MemoryLedgerEntry): MemoryLogEntry {
    const file = basename(e.path);
    const kind = file === "USER.md" ? "user" : file === "MEMORY.md" ? "memory" : "skill";
    const title = e.threadId ? this.h.store.getThread(e.threadId)?.title : undefined;
    return {
      id: e.id,
      at: e.at,
      kind,
      name: kind === "skill" ? basename(dirname(e.path)) : file,
      action: e.action,
      source: e.source,
      ...(e.entryBefore !== undefined ? { before: e.entryBefore } : {}),
      ...(e.entryAfter !== undefined ? { after: e.entryAfter } : {}),
      ...(e.threadId ? { threadId: e.threadId } : {}),
      ...(title ? { threadTitle: title } : {}),
      ...(e.turnId ? { turnId: e.turnId } : {}),
      ...(e.quote !== undefined ? { quote: e.quote } : {}),
      ...(e.why !== undefined ? { why: e.why } : {}),
      ...(e.revertTo !== undefined ? { target: e.revertTo } : {}),
      undone: this.h.store.isMemoryChangeUndone(e.id),
    };
  }

  private async dispatch(conn: Connection, method: ClientMethod, raw: unknown): Promise<unknown> {
    const { store, runner } = this.h;
    switch (method) {
      case "thread/start": {
        const p = this.params(method, raw);
        const st = isAbsolute(p.cwd) ? await stat(p.cwd).catch(() => null) : null;
        if (!st?.isDirectory()) throw new RpcError(ErrorCode.InvalidParams, `Папка не найдена: ${p.cwd}`);
        let worktree: Worktree | undefined;
        if (p.worktree) {
          try {
            worktree = await this.h.worktrees.create(p.cwd, p.title ?? basename(p.cwd));
          } catch (e) {
            throw new RpcError(ErrorCode.InvalidParams, (e as Error).message);
          }
        }
        const thread = store.createThread({
          cwd: worktree ? this.h.worktrees.cwdOf(worktree) : p.cwd,
          model: p.model ?? this.h.model,
          ...(p.title ? { title: p.title } : {}),
          ...(worktree ? { worktree } : {}),
          ...(p.web ? { web: true } : {}),
          ...(p.effort ? { effort: p.effort } : {}),
        });
        this.subscribe(conn, thread.id);
        return { thread };
      }
      case "thread/resume": {
        const p = this.params(method, raw);
        const thread = this.thread(p.threadId);
        const lastSeq = store.lastSeq(thread.id);
        this.subscribe(conn, thread.id);
        return { thread, lastSeq };
      }
      case "thread/fork": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        try {
          const thread = runner.fork(p.threadId, p.fromItemId);
          this.subscribe(conn, thread.id);
          return { thread };
        } catch (e) {
          throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
        }
      }
      case "thread/rewind": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        try {
          return await runner.rewind(p.threadId, p.itemId, { files: p.files });
        } catch (e) {
          throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
        }
      }
      case "thread/seen": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        this.schedules.seen(p.threadId);
        this.infoChanged(p.threadId);
        return {};
      }
      case "schedule/list":
        return { schedules: this.schedules.list() };
      case "schedule/save": {
        const { id, ...task } = this.params(method, raw);
        return this.attempt(() => ({ schedule: this.schedules.save(task, id) }));
      }
      case "schedule/setEnabled": {
        const p = this.params(method, raw);
        return this.attempt(() => ({ schedule: this.schedules.setEnabled(p.id, p.on) }));
      }
      case "schedule/remove": {
        const p = this.params(method, raw);
        const was = this.schedules.remove(p.id);
        this.acted(method, p, was && { schedule: was });
        return {};
      }
      case "schedule/run": {
        const p = this.params(method, raw);
        try {
          // без подписки: чат ещё не открыт, и карточка разрешения пришла бы в пустоту
          const run = await this.schedules.run(p.id);
          this.acted(method, p, { ...run, schedule: this.h.store.getSchedule(p.id) });
          return { threadId: run.threadId };
        } catch (e) {
          throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
        }
      }
      case "memory/read": {
        const m = runner.memory;
        const learn = this.h.learner?.state();
        return {
          enabled: Boolean(m),
          files: m ? m.readAll().map((f) => memoryFileView(m, f)) : [],
          ...(learn ? { learn } : {}),
        };
      }
      case "memory/write": {
        const p = this.params(method, raw);
        const m = runner.memory;
        if (!m) throw new RpcError(ErrorCode.InvalidRequest, "Память выключена");
        return this.attempt(() => ({ file: memoryFileView(m, m.edit(p.target, p.text, p.base)) }));
      }
      case "memory/log": {
        const p = this.params(method, raw);
        const dirs = [runner.memory?.dir, runner.skills?.dir].filter((d) => d !== undefined);
        if (p.id === undefined)
          return { entries: store.memoryLogIn(dirs, p.limit).map((e) => this.logEntry(e)) };
        const e = store.getMemoryChange(p.id);
        return { entries: e && dirs.some((d) => e.path.startsWith(`${d}/`)) ? [this.logEntry(e)] : [] };
      }
      case "memory/revert": {
        const p = this.params(method, raw);
        const m = runner.memory;
        if (!m) throw new RpcError(ErrorCode.InvalidRequest, "Память выключена");
        return this.attempt(() => ({ changed: m.revertTo(p.id) }));
      }
      case "memory/undo": {
        const p = this.params(method, raw);
        const path = store.getMemoryChange(p.id)?.path;
        const owner = [runner.memory, runner.skills].find((o) => o && path?.startsWith(`${o.dir}/`));
        if (!owner) throw new RpcError(ErrorCode.InvalidRequest, `В журнале нет правки ${p.id}`);
        return this.attempt(() => {
          owner.undo(p.id);
          return {};
        });
      }
      case "skills/list": {
        const p = this.params(method, raw);
        const s = runner.skills;
        if (!s) return { enabled: false, skills: [] };
        const stale = this.h.learner ? staleSkills(store, s, new Date()) : new Map<string, number>();
        // без папки — только свои: ищем проектные там, где их точно нет
        const cwd = p.cwd ?? s.dir;
        const skills = s.list(cwd).map(({ name, description, source, path }) => ({
          name,
          description,
          source,
          path,
          // без строки-заголовка «Навык …»: имя и описание уже отдельно
          body: s.view({ name }, cwd).content.replace(/^.*\n\n/, ""),
          ...(source === "user" ? { text: s.text(name) } : {}),
          ...(source === "user" && stale.has(name) ? { idleDays: stale.get(name) } : {}),
        }));
        const archived = s.archived().map(({ change, name, description, at }) => ({
          change,
          name,
          description,
          at,
        }));
        return { enabled: true, dir: s.dir, skills, archived };
      }
      case "skills/write": {
        const p = this.params(method, raw);
        const s = runner.skills;
        if (!s) throw new RpcError(ErrorCode.InvalidRequest, "Навыки выключены");
        return this.attempt(() => {
          s.edit(p.name, p.text, p.base);
          return {};
        });
      }
      case "review/turn": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        try {
          return await runner.review(p.threadId, p.turnId);
        } catch (e) {
          throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
        }
      }
      case "review/revert": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        try {
          return await runner.revert(p.threadId, p.turnId, p.paths);
        } catch (e) {
          throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
        }
      }
      case "thread/worktree": {
        const p = this.params(method, raw);
        const thread = this.thread(p.threadId);
        const wt = thread.worktree;
        if (!wt) throw new RpcError(ErrorCode.InvalidRequest, "У треда нет своего worktree");
        if (p.action !== "status" && (runner.isBusy(thread.id) || store.activeTurn(thread.id))) {
          throw new RpcError(ErrorCode.InvalidRequest, "Сначала дождись конца хода или прерви его");
        }
        try {
          const wts = this.h.worktrees;
          switch (p.action) {
            case "status": {
              const status = await wts.status(wt);
              return { thread, status, message: `изменений ${status.changed}, коммитов ${status.ahead}` };
            }
            case "merge": {
              const r = await wts.merge(wt, `${thread.title} (local_harness)`);
              const next = store.setThreadWorktree(thread.id, { ...wt, state: "merged" });
              return {
                thread: next,
                message: r.commits
                  ? `Слито в ${r.into}: коммитов ${r.commits}; worktree и ветка удалены`
                  : "Изменений не было; worktree удалён",
              };
            }
            case "remove": {
              await wts.remove(wt);
              return {
                thread: store.setThreadWorktree(thread.id, { ...wt, state: "removed" }),
                message: "Worktree и ветка удалены",
              };
            }
            case "keep":
              return {
                thread: store.setThreadWorktree(thread.id, { ...wt, state: "kept" }),
                message: `Оставлено: ветка ${wt.branch}, папка ${wt.path}`,
              };
          }
        } catch (e) {
          throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
        }
        break;
      }
      case "thread/setMode": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        return { thread: store.setThreadMode(p.threadId, p.mode) };
      }
      case "thread/setWeb": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        const thread = store.setThreadWeb(p.threadId, p.on);
        if (!p.on) runner.closePages(p.threadId);
        return { thread };
      }
      case "thread/setEffort": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        return { thread: store.setThreadEffort(p.threadId, p.effort) };
      }
      case "document/preview": {
        const p = this.params(method, raw);
        return await this.h.previews.get(p.path, p.as);
      }
      case "dictation/prepare":
        return this.h.dictation.prepare();
      case "dictation/text": {
        const p = this.params(method, raw);
        // свои имена человек чаще всего называет вслед за последними сообщениями
        const said = (p.threadId ? store.history(p.threadId) : [])
          .flatMap(({ item }) =>
            item.type === "userMessage" || item.type === "agentMessage" ? [item.text] : [],
          )
          .slice(-12)
          .reverse();
        return await this.h.dictation.text(p.path, dictationHint([p.draft ?? "", ...said]));
      }
      case "model/info":
        return { key: this.h.model, efforts: this.h.efforts, effort: this.h.reasoningEffort };
      case "model/list": {
        // не отвечает или пусто — это не ошибка запроса: причина в `problem`
        if (!this.h.models?.switching) await this.h.models?.resolve().catch(() => {});
        return this.modelState();
      }
      case "model/use": {
        const p = this.params(method, raw);
        if (runner.busy)
          throw new RpcError(
            ErrorCode.InvalidRequest,
            "Агент сейчас работает. Дождись конца хода или останови его, потом меняй модель",
          );
        this.attempt(() => this.h.models?.use(p.key));
        return this.modelState();
      }
      case "thread/archive": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        runner.interrupt(p.threadId);
        store.archiveThread(p.threadId);
        runner.closePages(p.threadId);
        return {};
      }
      case "thread/list": {
        const p = this.params(method, raw);
        const threads = store.listThreads(p.includeArchived ?? false);
        return { threads, info: Object.fromEntries(threads.map((t) => [t.id, this.info(t.id)])) };
      }
      case "thread/events": {
        // replay и подписка в одном синхронном шаге: ни одно событие не потеряется между ними
        const p = this.params(method, raw);
        this.thread(p.threadId);
        const events = store.eventsAfter(p.threadId, p.after);
        const syncSeq = store.lastSeq(p.threadId);
        this.subscribe(conn, p.threadId);
        return { events, syncSeq };
      }
      case "turn/start": {
        const p = this.params(method, raw);
        const thread = this.thread(p.threadId);
        if (thread.archived) throw new RpcError(ErrorCode.InvalidRequest, "Тред в архиве");
        const attachments = p.attachments?.length
          ? await this.h.attachments.take(p.attachments, thread.cwd).catch((e: unknown) => {
              if (e instanceof AttachmentError) throw new RpcError(ErrorCode.InvalidRequest, e.message);
              throw e;
            })
          : undefined;
        this.subscribe(conn, thread.id);
        const turn = runner.submit(thread.id, {
          text: p.text,
          mode: p.mode,
          ...(attachments ? { attachments } : {}),
        });
        this.acted(method, p, turn);
        return turn;
      }
      case "log/list": {
        const { entries, next } = await this.journal.list(this.params(method, raw));
        return { entries: entries.map((e) => this.named(e)), ...(next ? { next } : {}) };
      }
      case "log/read": {
        const { id } = this.params(method, raw);
        try {
          const { entry, body } = await this.journal.read(id);
          return { entry: this.named(entry), body };
        } catch (e) {
          throw new RpcError(ErrorCode.InvalidRequest, (e as Error).message);
        }
      }
      case "log/export":
        return await this.journal.export(this.params(method, raw), (id) => store.getThread(id)?.title);
      case "log/report": {
        const { where, text, stack, threadId } = this.params(method, raw);
        this.h.journal?.write(
          { kind: "error", where, text, ...(threadId ? { threadId } : {}) },
          { text, ...(stack ? { stack } : {}) },
        );
        return {};
      }
      case "browser/attach":
        this.browser.attach(conn);
        this.schedules.poke();
        return {};
      case "browser/event":
        this.browser.event(conn, this.params(method, raw));
        return {};
      case "turn/interrupt": {
        const p = this.params(method, raw);
        this.thread(p.threadId);
        runner.interrupt(p.threadId, p.turnId);
        return {};
      }
    }
  }
}
