import {
  type AgentMode,
  type ApprovalDecision,
  type ClientParams,
  connectWebSocket,
  type DurableEvent,
  type LearnState,
  type ModelState,
  type ReasoningEffort,
  RpcClient,
  type Schedule,
  type ScheduleNotice,
  type ScheduleTask,
  type Thread,
  type ThreadInfo,
  type TurnMode,
} from "@harness/protocol";
import type { FilesBridge } from "./attachments.js";
import type { BrowserBridge } from "./browser.js";
import type { DocsBridge } from "./documents.js";
import { ipcErrorMessage } from "./errors.js";
import { titleFrom } from "./format.js";
import { type LogBridge, type WindowError, windowError } from "./log.js";
import {
  type ApprovalRequest,
  applyAsks,
  applyDelta,
  applyEvent,
  emptyView,
  type PendingAsk,
  type QuestionRequest,
  removeApproval,
  removeQuestion,
  type ThreadView,
} from "./state.js";
import type { TermBridge } from "./terminal.js";
import type { VoiceBridge } from "./voice.js";

type Answer = { answer?: string; skipped?: boolean };

export interface ConnInfo {
  url: string;
  ticket: string;
}

/** Мост из preload Electron. В браузере его нет — параметры берутся из URL (?ws=…&ticket=…). */
export interface Bridge {
  connection(): Promise<ConnInfo>;
  pickFolder(): Promise<string | null>;
  /** Терминал (P2-10): shell в main-процессе Electron, не через демон. */
  terminal?: TermBridge;
  /** Вложения и превью (P4-07). */
  files?: FilesBridge;
  /** Панель «Браузер» (P5-06). */
  browser?: BrowserBridge;
  /** Документы вкладками (U-04). */
  docs?: DocsBridge;
  /** Журнал в файл (U-06). */
  log?: LogBridge;
  /** Чат, который просит открыть системное уведомление (P6-02). */
  notices?: NoticesBridge;
  /** Диктовка (U-02). */
  voice?: VoiceBridge;
}

export interface NoticesBridge {
  /** Что открыть после нажатия на уведомление: чат или «schedule»; null — нажатия не было. */
  take(): Promise<string | null>;
  onOpen(cb: () => void): () => void;
  /** Чат открыт: уведомление о нём больше не нужно. */
  seen(threadId: string): void;
}

declare global {
  interface Window {
    harness?: Bridge;
  }
}

/** Модель ядра и её режимы рассуждений (D-087). */
export type ModelInfo = NonNullable<ModelState["current"]>;

export type Status = "connecting" | "online" | "reconnecting" | "error";

export interface Snapshot {
  status: Status;
  error: string | null;
  model: ModelInfo | null;
  /** Скачанные модели, идёт ли переключение и почему модели нет (D-090); null — ещё не знаем. */
  models: ModelState | null;
  threads: Thread[];
  /** Что сейчас с каждым тредом: статус, подпись, заполнение контекста. */
  info: Record<string, ThreadInfo>;
  currentId: string | null;
  views: Record<string, ThreadView>;
  /** Текст для поля ввода (после отката к сообщению — его текст). */
  draft: string | null;
  /** Вложения того же сообщения (P4-07). */
  draftFiles: string[];
  /** Растёт при правках памяти из UI: карточки «Запомнил» перечитывают свою отметку (P3-07). */
  memoryRev: number;
  /** Задачи по расписанию (P6-02); null — ещё не знаем. */
  schedules: Schedule[] | null;
  /** Разбор законченных чатов (P6-05); null — ещё не знаем или он выключен. */
  learn: LearnState | null;
}

function infoFromUrl(): ConnInfo | null {
  const q = new URLSearchParams(window.location.search);
  const url = q.get("ws");
  const ticket = q.get("ticket");
  return url && ticket ? { url, ticket } : null;
}

/**
 * Состояние приложения вне React: соединение с harnessd, список тредов, модели чатов.
 * Обрыв связи → переподключение с паузой → thread/resume + thread/events {after: lastSeq}.
 */
export class HarnessStore {
  private snap: Snapshot = {
    status: "connecting",
    error: null,
    model: null,
    models: null,
    threads: [],
    info: {},
    currentId: null,
    views: {},
    draft: null,
    draftFiles: [],
    memoryRev: 0,
    schedules: null,
    learn: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(n: ScheduleNotice) => void>();
  private client: RpcClient | null = null;
  private readonly resolvers = new Map<string, (d: ApprovalDecision) => void>();
  private readonly answers = new Map<string, (a: Answer) => void>();
  private readonly early = new Map<string, PendingAsk[]>();
  private attempt = 0;
  private stopped = false;
  /** Ошибки окна, о которых демон ещё не знает. */
  private unsent: WindowError[] = [];

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getSnapshot = (): Snapshot => this.snap;

  private set(patch: Partial<Snapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l();
  }

  private setView(id: string, fn: (v: ThreadView) => ThreadView): void {
    const v = this.snap.views[id];
    if (!v) return;
    const next = fn(v);
    if (next !== v) this.set({ views: { ...this.snap.views, [id]: next } });
  }

  async start(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.connectOnce();
        this.attempt = 0;
        return;
      } catch (e) {
        this.attempt++;
        this.set({ status: this.attempt > 1 ? "reconnecting" : "connecting", error: ipcErrorMessage(e) });
        await new Promise((r) => setTimeout(r, Math.min(5000, 500 * 2 ** this.attempt)));
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.client?.close();
  }

  private async connectOnce(): Promise<void> {
    const info = window.harness ? await window.harness.connection() : infoFromUrl();
    if (!info) throw new Error("Нет адреса демона: запусти через Electron или открой с ?ws=…&ticket=…");
    const sep = info.url.includes("?") ? "&" : "?";
    const client = new RpcClient(
      await connectWebSocket(`${info.url}${sep}ticket=${encodeURIComponent(info.ticket)}`),
    );
    client.onNotification("thread/event", (e) => this.onEvent(e));
    client.onNotification("item/delta", (d) => this.setView(d.threadId, (v) => applyDelta(v, d)));
    client.onNotification("thread/info", ({ threadId, info }) => {
      const was = this.snap.info[threadId]?.status;
      this.set({ info: { ...this.snap.info, [threadId]: info } });
      // чужой тред ожил или закончил — меняется порядок списка
      if (was !== info.status) void this.refreshThreads();
    });
    client.onNotification("model/changed", (m) => this.setModels(m));
    client.onNotification("schedule/changed", ({ schedules }) => this.set({ schedules }));
    client.onNotification("learn/changed", (learn) =>
      // разбор закончился — открытая страница памяти перечитает записи
      this.set({ learn, ...(learn.now || learn.tidying ? {} : { memoryRev: this.snap.memoryRev + 1 }) }),
    );
    client.onNotification("schedule/notice", (n) => {
      for (const l of this.noticeListeners) l(n);
    });
    client.onServerRequest("approval/request", (req) => this.onApproval(req));
    client.onServerRequest("question/ask", (req) => this.onQuestion(req));
    client.onClose(() => {
      if (this.client !== client || this.stopped) return;
      this.client = null;
      this.resolvers.clear();
      this.answers.clear();
      this.early.clear();
      this.set({ status: "reconnecting", error: "Связь с демоном потеряна" });
      void this.start();
    });
    this.client = client;
    const list = await client.request("thread/list", {});
    this.set({ status: "online", error: null, threads: list.threads, info: list.info ?? {} });
    this.sendErrors();
    // не ждём: сервер модели может долго молчать, а чаты читать уже можно
    void this.refreshModels();
    void client.request("schedule/list", {}).then(
      ({ schedules }) => this.set({ schedules }),
      () => {}, // оставлен работать демон прежней версии: расписания у него нет
    );
    // догоняем открытые треды по replay
    for (const id of Object.keys(this.snap.views)) await this.sync(id);
  }

  private setModels(models: ModelState): void {
    this.set({ models, model: models.current });
  }

  /** Что загружено сейчас: модель могли сменить в самом LM Studio. */
  refreshModels = async (): Promise<void> => {
    const models = await this.client?.request("model/list", {}).catch(() => null);
    if (models) this.setModels(models);
  };

  /** Работать с этой моделью (D-090); не загружена — ядро выгрузит нынешнюю и загрузит её. */
  async switchModel(key: string): Promise<void> {
    this.setModels(await this.need().request("model/use", { key }));
  }

  private onEvent(e: DurableEvent): void {
    this.setView(e.threadId, (v) => applyEvent(v, e));
    if (e.type === "thread/started" || e.type === "thread/archived" || e.type === "turn/completed")
      void this.refreshThreads();
  }

  /** Запрос во время догонки ждёт её конца: вида треда ещё нет или replay его сотрёт (BUG-032). */
  private asked(threadId: string, ask: PendingAsk): void {
    const early = this.early.get(threadId);
    if (early) early.push(ask);
    else this.setView(threadId, (v) => applyAsks(v, [ask], []));
  }

  private onApproval(req: ApprovalRequest): Promise<{ decision: ApprovalDecision }> {
    this.asked(req.threadId, { approval: req });
    return new Promise((resolve) => {
      this.resolvers.set(req.requestId, (decision) => resolve({ decision }));
    });
  }

  private onQuestion(req: QuestionRequest): Promise<Answer> {
    this.asked(req.threadId, { question: req });
    return new Promise((resolve) => {
      this.answers.set(req.requestId, resolve);
    });
  }

  /** Ответ на вопрос агента (ask_user, P2-07); skipped — не отвечать, агент решит сам. */
  answerQuestion(threadId: string, requestId: string, a: Answer): void {
    const r = this.answers.get(requestId);
    this.answers.delete(requestId);
    this.setView(threadId, (v) => removeQuestion(v, requestId));
    r?.(a);
  }

  /** worktree треда (P2-09): status / merge / remove / keep. */
  async worktree(action: "status" | "merge" | "remove" | "keep") {
    const id = this.snap.currentId;
    if (!id) throw new Error("Тред не выбран");
    const r = await this.need().request("thread/worktree", { threadId: id, action });
    await this.refreshThreads();
    return r;
  }

  /** Режим агента треда (P2-07): действует со следующего хода. */
  async setMode(mode: AgentMode): Promise<void> {
    const id = this.snap.currentId;
    if (!id) return;
    await this.need().request("thread/setMode", { threadId: id, mode });
  }

  /** «Интернет» в треде (P5-03): действует со следующего хода. */
  async setWeb(on: boolean): Promise<void> {
    const id = this.snap.currentId;
    if (!id) return;
    await this.need().request("thread/setWeb", { threadId: id, on });
  }

  /** Режим рассуждений в треде (D-087): действует со следующего хода. */
  async setEffort(effort: ReasoningEffort): Promise<void> {
    const id = this.snap.currentId;
    if (!id) return;
    await this.need().request("thread/setEffort", { threadId: id, effort });
  }

  answerApproval(threadId: string, requestId: string, decision: ApprovalDecision): void {
    const r = this.resolvers.get(requestId);
    this.resolvers.delete(requestId);
    this.setView(threadId, (v) => removeApproval(v, requestId));
    r?.(decision);
  }

  private async refreshThreads(): Promise<void> {
    if (!this.client) return;
    const { threads, info } = await this.client.request("thread/list", {});
    this.set({ threads, info: info ?? {} });
  }

  /** Подписка + replay пропущенного с последнего известного seq. */
  private async sync(id: string): Promise<void> {
    const c = this.client;
    if (!c) return;
    // висящие запросы сервер шлёт раньше ответа на thread/resume
    const early = this.early.get(id) ?? [];
    this.early.set(id, early);
    try {
      const { thread } = await c.request("thread/resume", { threadId: id });
      if (!this.snap.views[id]) this.set({ views: { ...this.snap.views, [id]: emptyView(thread) } });
      const after = this.snap.views[id]?.lastSeq ?? 0;
      const { events } = await c.request("thread/events", { threadId: id, after });
      this.setView(id, (v) => applyAsks(events.reduce(applyEvent, v), early.splice(0), events));
    } finally {
      if (this.early.get(id) === early) this.early.delete(id);
    }
  }

  async open(id: string): Promise<void> {
    this.set({ currentId: id });
    await this.sync(id);
  }

  /** Новый тред сразу с первым сообщением: пустые треды в списке не копятся, заголовок — из текста. */
  async startThread(p: {
    cwd: string;
    text: string;
    files: string[];
    worktree: boolean;
    mode: AgentMode;
    web: boolean;
    effort?: ReasoningEffort | undefined;
  }): Promise<void> {
    const { thread } = await this.need().request("thread/start", {
      cwd: p.cwd,
      title: titleFrom(p.text),
      ...(p.worktree ? { worktree: true } : {}),
      ...(p.web ? { web: true } : {}),
      ...(p.effort ? { effort: p.effort } : {}),
    });
    this.set({ views: { ...this.snap.views, [thread.id]: emptyView(thread) }, currentId: thread.id });
    try {
      await this.sync(thread.id);
      if (p.mode === "plan") await this.setMode("plan");
      await this.send(p.text, "queue", p.files);
    } catch (e) {
      this.set({ draft: p.text, draftFiles: p.files }); // тред уже открыт: текст вернётся в его поле
      throw e;
    } finally {
      await this.refreshThreads();
    }
  }

  async send(text: string, mode: TurnMode, attachments: string[] = []): Promise<void> {
    const id = this.snap.currentId;
    if (id) await this.startTurn(id, text, mode, attachments);
  }

  private async startTurn(id: string, text: string, mode: TurnMode, attachments: string[]): Promise<void> {
    await this.need().request("turn/start", {
      threadId: id,
      text,
      mode,
      ...(attachments.length ? { attachments } : {}),
    });
  }

  /** Rewind (P2-05): файлы и история — к состоянию до элемента; текст сообщения — в поле ввода. */
  async rewind(itemId: string): Promise<string | undefined> {
    const id = this.snap.currentId;
    if (!id) return;
    // после отката элемента в модели чата уже нет
    const item = this.snap.views[id]?.items[itemId]?.item;
    const r = await this.need().request("thread/rewind", { threadId: id, itemId });
    if (r.text !== undefined)
      this.set({
        draft: r.text,
        draftFiles: item?.type === "userMessage" ? (item.attachments ?? []) : [],
      });
    return r.warning;
  }

  /**
   * «Изменить» (U-03): сообщение и всё после него уходят из переписки, вместо него отправляется новый текст
   * с теми же вложениями. Файлы папки возвращаются, только если попросили. Не отправилось — текст в поле ввода.
   */
  async resend(itemId: string, text: string, files: boolean): Promise<string | undefined> {
    const id = this.snap.currentId;
    const item = id ? this.snap.views[id]?.items[itemId]?.item : undefined;
    if (!id || item?.type !== "userMessage") throw new Error("Сообщения уже нет в переписке");
    const attachments = item.attachments ?? [];
    const { warning } = await this.need().request("thread/rewind", { threadId: id, itemId, files });
    try {
      await this.startTurn(id, text, "queue", attachments);
    } catch (e) {
      this.set({ draft: text, draftFiles: attachments });
      throw e;
    }
    return warning;
  }

  /** Fork (P2-05): ветка с историей до элемента (без него) — открывается сразу. */
  async fork(itemId?: string): Promise<void> {
    const id = this.snap.currentId;
    if (!id) return;
    const { thread } = await this.need().request("thread/fork", {
      threadId: id,
      ...(itemId ? { fromItemId: itemId } : {}),
    });
    this.set({ views: { ...this.snap.views, [thread.id]: emptyView(thread) }, currentId: thread.id });
    await this.sync(thread.id);
    await this.refreshThreads();
  }

  /** Review (P2-06): изменения файлов за ход. */
  review(turnId: string) {
    const id = this.snap.currentId;
    if (!id) throw new Error("Тред не выбран");
    return this.need().request("review/turn", { threadId: id, turnId });
  }

  /** Откатить файлы хода (без paths — весь ход) к состоянию до хода. */
  revert(turnId: string, paths?: string[]) {
    const id = this.snap.currentId;
    if (!id) throw new Error("Тред не выбран");
    return this.need().request("review/revert", { threadId: id, turnId, ...(paths ? { paths } : {}) });
  }

  // ───── память и навыки (P3-07) ─────

  /** Всё для вкладки одним вызовом; навыки проекта — из папки открытого треда. */
  async memoryState() {
    const c = this.need();
    const cwd = this.snap.currentId ? this.snap.views[this.snap.currentId]?.thread.cwd : undefined;
    const [memory, log, skills] = await Promise.all([
      c.request("memory/read", {}),
      c.request("memory/log", {}),
      c.request("skills/list", cwd ? { cwd } : {}),
    ]);
    this.set({ learn: memory.learn ?? null });
    return { memory, log: log.entries, skills };
  }

  async memoryChange(id: number) {
    return (await this.need().request("memory/log", { id })).entries[0];
  }

  async saveMemory(target: "user" | "memory", text: string, base: string): Promise<void> {
    await this.need().request("memory/write", { target, text, base });
  }

  /** Свой навык целиком; пустой текст — удалить. */
  async saveSkill(name: string, text: string, base: string): Promise<void> {
    await this.need().request("skills/write", { name, text, base });
  }

  async undoMemory(id: number): Promise<void> {
    await this.need().request("memory/undo", { id });
    this.set({ memoryRev: this.snap.memoryRev + 1 });
  }

  async revertMemory(id: number): Promise<void> {
    await this.need().request("memory/revert", { id });
    this.set({ memoryRev: this.snap.memoryRev + 1 });
  }

  // ───── расписание (P6-02) ─────

  onNotice = (l: (n: ScheduleNotice) => void): (() => void) => {
    this.noticeListeners.add(l);
    return () => this.noticeListeners.delete(l);
  };

  async saveSchedule(task: ScheduleTask, id?: string): Promise<void> {
    await this.need().request("schedule/save", { ...task, ...(id ? { id } : {}) });
  }

  async setScheduleEnabled(id: string, on: boolean): Promise<void> {
    await this.need().request("schedule/setEnabled", { id, on });
  }

  async removeSchedule(id: string): Promise<void> {
    await this.need().request("schedule/remove", { id });
  }

  async runSchedule(id: string): Promise<void> {
    await this.need().request("schedule/run", { id });
    await this.refreshThreads();
  }

  /** Чат запуска открыт перед человеком. */
  async seen(threadId: string): Promise<void> {
    window.harness?.notices?.seen(threadId);
    await this.need().request("thread/seen", { threadId });
  }

  // ───── журнал (U-06) ─────

  async log(p: ClientParams<"log/list">) {
    return await this.need().request("log/list", p);
  }

  async logRecord(id: string) {
    return await this.need().request("log/read", { id });
  }

  /** Ошибка окна — в журнал. Связи нет — уйдёт, когда появится. */
  report(e: unknown): void {
    const error = windowError(e);
    if (!error) return;
    this.unsent = [...this.unsent, error].slice(-20);
    this.sendErrors();
  }

  private sendErrors(): void {
    if (!this.client) return;
    for (const e of this.unsent.splice(0)) this.client.request("log/report", e).catch(() => {});
  }

  takeDraft(): { text: string; files: string[] } | null {
    const { draft, draftFiles } = this.snap;
    if (draft === null) return null;
    this.set({ draft: null, draftFiles: [] });
    return { text: draft, files: draftFiles };
  }

  async interrupt(): Promise<void> {
    const id = this.snap.currentId;
    if (id) await this.need().request("turn/interrupt", { threadId: id });
  }

  private need(): RpcClient {
    if (!this.client) throw new Error("Нет связи с демоном");
    return this.client;
  }
}
