import { isAbsolute, resolve } from "node:path";
import {
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  extractTextToolCalls,
  type ModelClient,
  ModelError,
  REPAIR_NUDGE,
  type ReasoningEffort,
  type ToolCall,
  type ToolSchema,
  validateToolArgs,
} from "@harness/model";
import {
  type AgentMode,
  type ApprovalAction,
  type ApprovalDecision,
  fitEffort,
  type Item,
  type ItemDelta,
  modelName,
  type Thread,
  type TokenUsage,
  type Turn,
  type TurnMode,
} from "@harness/protocol";
import { alwaysPattern, DEFAULT_OUTPUT_LIMIT, truncateToFit } from "@harness/tools";
import {
  type CompactionPolicy,
  chooseKeepFrom,
  choosePrune,
  DEFAULT_COMPACTION,
  lastBoundary,
  SUMMARY_INSTRUCTION,
  thresholds,
} from "./compaction.js";
import { buildMessages, PLACEHOLDER_IN_ARGS } from "./history.js";
import { newId } from "./ids.js";
import { fileRefs, type InstructionSource, renderSnapshot, renderUpdate } from "./instructions.js";
import type { Journal, LogWho } from "./journal.js";
import { lostMetadata, lostNotice } from "./lost-files.js";
import {
  knownMemory,
  MEMORY,
  type MemoryFile,
  type MemoryOptions,
  MemoryStore,
  memoryHint,
  memoryRefs,
  memorySchema,
  renderMemoryUpdate,
} from "./memory.js";
import type { ActiveModel, Models } from "./models.js";
import {
  ASK_USER,
  answerText,
  askUserSchema,
  MODE_TEXT,
  MSG_NO_USER,
  MSG_PLAN_BLOCKED,
  MSG_PLAN_BROWSER,
  PLAN_HIDDEN_TOOLS,
  type QuestionHandler,
} from "./modes.js";
import {
  FLUSH_TOOLS,
  memoryNudgeDue,
  NUDGE_TEXT,
  type NudgeKind,
  type NudgeOptions,
  skillHint,
  skillNudgeDue,
} from "./nudges.js";
import { SESSION_SEARCH, SESSION_SEARCH_HINT, sessionSearch, sessionSearchSchema } from "./session-search.js";
import {
  knownSkills,
  renderSkills,
  renderSkillsUpdate,
  SKILL_MANAGE,
  SKILL_VIEW,
  SKILLS_HINT,
  type Skill,
  SkillStore,
  type SkillsOptions,
  skillManageSchema,
  skillRefs,
  skillViewSchema,
} from "./skills.js";
import { type FileDiff, type LostFile, MUTATING_TOOLS, type Snapshots } from "./snapshots.js";
import type { RecoveryReport, SessionStore } from "./store/store.js";
import {
  EXPLORE_MAX_STEPS,
  EXPLORE_TOOLS,
  exploreSystemPrompt,
  REPORT_LIMIT,
  SUBAGENT_HINT,
  TASK,
  TRACE_LIMIT,
  taskSchema,
  traceLine,
} from "./subagents.js";
import type {
  ApprovalHandler,
  FileChange,
  PermissionCheck,
  ToolContext,
  ToolHost,
  ToolInvocation,
} from "./tool-host.js";
import {
  BROWSER,
  BROWSER_HINT,
  type BrowseOutcome,
  browserSchema,
  MSG_WEB_OFF,
  type Plan,
  WEB_HINT,
  WEB_TEXT,
  WEB_TOOLS,
  Web,
  type WebOptions,
  webFetchSchema,
  webSearchSchema,
} from "./web.js";
import { hasWebText, lastingRequest, markForeign, NOTE_UNSEEN } from "./web-guard.js";

type ToolCallItem = Extract<Item, { type: "toolCall" }>;
type TextItem = Extract<Item, { type: "agentMessage" | "reasoning" }>;

/** Запас на запись памяти и одного навыка. */
const FLUSH_MAX_TOKENS = 2_000;

export const FINAL_STEP_NOTE =
  "Лимит шагов на это сообщение исчерпан, инструменты сейчас недоступны. Кратко подведи итог: что сделано, что не успел, что делать дальше. Работу можно продолжить здесь же следующим сообщением, сделанное сохранится: начинать заново или в новом чате не предлагай.";
/** Прошлый ход остановил лимит: в истории модель могла написать, что инструментов больше нет (P6-01). */
export const STEPS_BACK_NOTE =
  "Прошлый ответ остановил лимит шагов. Теперь шаги и инструменты снова доступны. Если нужно продолжить, начни с того, что не успел: сделанное видно выше, заново его не делай.";
export const MSG_INTERRUPTED_BEFORE = "Не выполнялся: ход прерван пользователем.";
export const MSG_INTERRUPTED_DURING = "Прервано пользователем во время выполнения.";
const SITE_STOP =
  "Не повторяй и не ищи обход: ни через другие страницы, ни через поиск и команды. Заверши то, что от этого не зависит, и прямо скажи пользователю, что не сделано: он отказал.";
/** На сайте «другой путь» — это почти всегда то же действие в обход отказа (P5-05). */
export const MSG_SITE_DECLINED = `Пользователь отказал, действие на сайте не выполнено. ${SITE_STOP}`;
/** Запуск по расписанию: из-за каждой догадки работа вставала бы посреди ночи (D-096). */
export const MSG_UNSEEN_ALONE =
  "Адрес не открыт: его не было ни в задаче, ни в поиске, ни на прочитанных страницах, ты составил его сам. Такой адрес открывается только с разрешения пользователя, а задача идёт по расписанию, и его может не быть рядом. Возьми ссылку со страницы (меню и подвал покажет full: true) или из поиска, а если нужное уже прочитано — обойдись им. Без этого адреса никак — вызови ещё раз: работа остановится и подождёт разрешения.";
export const MSG_SITE_REFUSED = `Пользователь уже отказал в этом же действии, второй раз его не спрашиваем. ${SITE_STOP}`;

export const MSG_DECLINED =
  "Пользователь отказал в выполнении. Предложи другой путь или спроси пользователя.";
export const MSG_CANCELLED = "Пользователь отменил ход.";
export const MSG_PLACEHOLDER_ARGS =
  "Не выполнено: в аргументах пометка сжатой истории («[сокращено из N симв.]» / «[сжато: …]») — это сокращённая запись старого вызова, а не команда. Пришли вызов с полными аргументами.";

export type DeltaListener = (delta: ItemDelta) => void;

/**
 * Промпт не помещается в окно контекста (P2-02). Как у настоящего сервера с меньшим окном:
 * ход падает. `harness eval --context N` эмулирует малое окно на сервере с большим.
 */
export class ContextOverflowError extends Error {
  override name = "ContextOverflowError";
  readonly tokens: number;
  readonly window: number;
  constructor(tokens: number, window: number) {
    super(`context_overflow: промпт ${tokens} токенов > окно ${window}`);
    this.tokens = tokens;
    this.window = window;
  }
}

/** Размер запроса в символах (сообщения + схемы инструментов). */
export function promptChars(req: Pick<ChatRequest, "messages" | "tools">): number {
  return JSON.stringify(req.messages).length + (req.tools ? JSON.stringify(req.tools).length : 0);
}

/** Токены картинок в запросе — своя оценка (P4-03). */
export function promptImageTokens(messages: ChatMessage[]): number {
  let n = 0;
  for (const m of messages) {
    if (typeof m.content === "string" || !m.content) continue;
    for (const p of m.content) if (p.type === "image_file") n += p.tokens;
  }
  return n;
}

/** Грубая оценка токенов запроса, когда сервер не вернул usage: ~3 символа на токен. */
export function estimatePromptTokens(req: Pick<ChatRequest, "messages" | "tools">): number {
  return Math.ceil(promptChars(req) / 3) + promptImageTokens(req.messages);
}

/**
 * Настоящий размер промпта. LM Studio картинки в usage не считает; другие серверы считают —
 * отличаем по ожидаемому размеру текста, чтобы не прибавить их дважды.
 */
export function withImageTokens(reported: number, textEstimate: number, images: number): number {
  return reported >= textEstimate + images / 2 ? reported : reported + images;
}

/** Как часто окно узнаёт о токенах, пока модель пишет. */
const USAGE_EVERY_MS = 1000;

const addUsage = (a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined =>
  a && b
    ? {
        read: a.read + b.read,
        written: a.written + b.written,
        sent: a.sent + b.sent,
        ...(a.writeMs || b.writeMs ? { writeMs: (a.writeMs ?? 0) + (b.writeMs ?? 0) } : {}),
      }
    : (a ?? b);

/** Сколько модель писала ответ. Доли секунды скорость не показывают, только шумят. */
function writingMs(t: ChatResult["timings"]): number | undefined {
  const ms = t.ttftMs === null ? 0 : Math.round(t.totalMs - t.ttftMs);
  return ms >= 50 ? ms : undefined;
}

/**
 * Запас на рассуждения сверх длины ответа (D-087): они входят в тот же лимит, и без запаса модель
 * обрывалась бы на полуслове, не дойдя до ответа. Не больше четверти окна.
 */
const THINKING_TOKENS: Record<ReasoningEffort, number> = {
  none: 0,
  minimal: 2_048,
  low: 4_096,
  medium: 8_192,
  high: 16_384,
  xhigh: 16_384,
};
export const THINKING_CUT_NUDGE =
  "Размышление заняло весь ответ и оборвано. Больше не рассуждай: сразу ответь или вызови инструмент.";

export interface RunnerOptions {
  store: SessionStore;
  model: ModelClient;
  /** Какая модель загружена сейчас (D-090). Без него модель, окно и лимит ответа не меняются. */
  models?: Pick<Models, "resolve">;
  tools: ToolHost;
  /** Замороженный префикс: одинаковый на всех шагах, чтобы работал кэш prefill. */
  systemPrompt: string | ((thread: Thread) => string);
  /** Лимит шагов модели на ход; на последнем инструменты выключаются (по умолчанию 25). */
  maxSteps?: number;
  reasoningEffort?: ReasoningEffort;
  maxTokens?: number;
  temperature?: number;
  /** Лимит символов результата инструмента для модели. */
  outputLimit?: number;
  /** Восстанавливать вызовы, напечатанные текстом (по умолчанию да). */
  repair?: boolean;
  /** Мост к клиенту для approval/request. Без него запросы одобрения отклоняются. */
  requestApproval?: ApprovalHandler;
  onError?: (error: unknown) => void;
  /** Журнал (U-06): запросы к модели, ответы, инструменты и сбои. */
  journal?: Journal;
  /** Итог каждого шага модели: токены, время, число вызовов (метрики evals и UI). */
  onStep?: (info: StepInfo) => void;
  /**
   * Источник инструкций проекта и окружения (D-044). Читается в начале каждого хода:
   * первый раз — снимок в префикс, дальше — только изменения отдельным сообщением.
   */
  instructions?: (thread: Thread) => InstructionSource | Promise<InstructionSource>;
  /**
   * Окно контекста в токенах. Если промпт шага больше (по usage сервера, иначе по оценке),
   * ход завершается ошибкой ContextOverflowError. Без значения — не проверяется.
   */
  contextWindow?: number;
  /**
   * Двухфазная компакция (P2-03) при наличии contextWindow: true — политика по умолчанию
   * (порог ~60% окна). По умолчанию выключена; openHarness включает её сам.
   */
  compaction?: boolean | Partial<CompactionPolicy>;
  /**
   * Теневые снимки папки (P2-05): до каждого хода и перед изменяющим вызовом. Без них Rewind
   * обрезает только историю.
   */
  snapshots?: Snapshots;
  /** Вопросы пользователю (инструмент ask_user, P2-07). Без обработчика инструмента у модели нет. */
  askUser?: QuestionHandler;
  /** Инструмент task и субагент explore (P2-08). По умолчанию выключен. */
  subagents?: boolean;
  /** Память между сессиями: снимок в префиксе и инструмент memory (P3-02). По умолчанию выключена. */
  memory?: MemoryOptions;
  /** Инструмент session_search: поиск по прошлым тредам (P3-04). По умолчанию выключен. */
  sessionSearch?: boolean;
  /** Навыки SKILL.md: список в префиксе, skill_view и skill_manage (P3-05). По умолчанию выключены. */
  skills?: SkillsOptions;
  /** Пинки «есть ли что запомнить?» (P3-06). По умолчанию выключены. */
  nudges?: NudgeOptions;
  /** web_search и web_fetch в тредах с «Интернетом» (P5-03). Без браузера их нет ни в одном. */
  web?: WebOptions;
}

export interface RewindResult {
  filesRestored: boolean;
  tree?: string;
  backup?: string;
  text?: string;
  warning?: string;
}

export interface StepInfo {
  threadId: string;
  turnId: string;
  step: number;
  promptTokens: number | null;
  completionTokens: number | null;
  ttftMs: number | null;
  totalMs: number;
  toolCalls: number;
  finishReason: string | null;
}

interface TurnRun {
  thread: Thread;
  turnId: string;
  ac: AbortController;
  nudges: number;
  nudge: string | undefined;
  maxSteps: number;
  /** Режим агента на этот ход (P2-07). */
  mode: AgentMode;
  /** Включён ли «Интернет» на этот ход (P5-03). */
  web: boolean;
  /** Калибровка оценки токенов по последнему ответу сервера: символов и токенов промпта. */
  calib?: { chars: number; tokens: number } | undefined;
  /** Снимок начала хода и пропавшие с тех пор файлы (BUG-033). */
  startTree?: string | undefined;
  lost: LostFile[];
  /** Токены хода (U-01) и оценка идущего шага: точное число сервер сообщает только в конце. */
  usage?: TokenUsage | undefined;
  partial?: TokenUsage | undefined;
  usageShownAt: number;
  /** Режим рассуждений на этот ход; нет — сервер решает сам. */
  effort: ReasoningEffort | undefined;
  /** Окно контекста и лимит ответа модели, на которой идёт ход. */
  window: number | undefined;
  maxTokens: number | undefined;
  /** Сколько ход ждал ответов человека, мс. */
  waited: number;
  /** Рассуждение съело весь ответ: следующий шаг — без него. */
  hurry?: boolean;
}

/**
 * Durable step runner (идея OpenCode V2, упрощённо).
 * - промпт приходит через inbox и пересобирается из базы перед каждым шагом;
 * - вызов инструмента пишется как running ДО выполнения;
 * - после рестарта осиротевшие вызовы → failed без повтора (SessionStore.recover);
 * - лимит шагов, прерывание, steer/queue; один активный ход на тред.
 */
export class Runner {
  private readonly store: SessionStore;
  private readonly model: ModelClient;
  private readonly tools: ToolHost;
  private readonly opts: RunnerOptions;
  private readonly maxSteps: number;
  /** Память и навыки: их же читает и правит вкладка UI (P3-07). */
  private readonly web: Web | undefined;
  readonly memory: MemoryStore | undefined;
  readonly skills: SkillStore | undefined;
  private readonly workers = new Map<string, Promise<void>>();
  private readonly active = new Map<string, TurnRun>();
  private readonly speed = new Map<string, number>();
  /** Токенов в одном событии стрима: сервер шлёт часть токенов парами. */
  private perEvent = 1;
  private readonly sessionAllowed = new Map<string, Set<string>>();
  private readonly deltaListeners = new Set<DeltaListener>();
  private readonly turnLimits = new Map<string, number>();
  /** Калибровка оценки токенов по треду (переживает ходы). */
  private readonly calib = new Map<string, { chars: number; tokens: number }>();
  private readonly context = new Map<string, { used: number; window: number }>();
  private readonly contextListeners = new Set<(threadId: string) => void>();
  /** Сколько токенов разговора треда модель уже видела: они в кэше сервера. */
  private readonly seen = new Map<string, number>();
  /** Сообщает ли сервер токены; если нет, оценки не показываем. */
  private countsTokens: boolean | undefined;
  private stopping = false;

  constructor(opts: RunnerOptions) {
    this.opts = opts;
    this.store = opts.store;
    this.model = opts.model;
    this.tools = opts.tools;
    this.memory = opts.memory ? new MemoryStore(opts.memory, opts.store) : undefined;
    this.skills = opts.skills ? new SkillStore(opts.skills, opts.store) : undefined;
    this.web = opts.web ? new Web(opts.web) : undefined;
    this.maxSteps = Math.max(1, opts.maxSteps ?? 25);
  }

  /** Восстановление после падения и запуск ходов, оставшихся в очереди. */
  start(): RecoveryReport {
    this.stopping = false;
    const report = this.store.recover();
    for (const threadId of this.store.threadsWithQueuedTurns()) this.schedule(threadId);
    return report;
  }

  /** turn/start: запись в inbox и немедленный ответ, ход идёт в фоне. */
  submit(
    threadId: string,
    p: { text: string; mode?: TurnMode; attachments?: string[]; maxSteps?: number },
  ): { turnId: string } {
    const r = this.store.enqueue(threadId, {
      text: p.text,
      mode: p.mode ?? "queue",
      ...(p.attachments ? { attachments: p.attachments } : {}),
    });
    // лимит шагов на ход (evals: max_steps задачи); живёт в памяти, после рестарта — общий
    if (p.maxSteps && !r.joined) this.turnLimits.set(r.turnId, Math.max(1, p.maxSteps));
    if (!r.joined) this.schedule(threadId);
    return { turnId: r.turnId };
  }

  /** turn/interrupt: прерывает идущий ход или снимает ход из очереди. */
  interrupt(threadId: string, turnId?: string): boolean {
    const run = this.active.get(threadId);
    if (run && (!turnId || run.turnId === turnId)) {
      run.ac.abort();
      return true;
    }
    return turnId ? this.store.cancelQueuedTurn(turnId) : false;
  }

  onDelta(listener: DeltaListener): () => void {
    this.deltaListeners.add(listener);
    return () => this.deltaListeners.delete(listener);
  }

  /** Заполнение контекста после последнего шага треда; undefined — шагов в этом процессе ещё не было. */
  contextOf(threadId: string): { used: number; window: number } | undefined {
    return this.context.get(threadId);
  }

  onContext(listener: (threadId: string) => void): () => void {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  /** Токены идущего хода вместе с тем, что модель пишет прямо сейчас (U-01). */
  usageOf(threadId: string): TokenUsage | undefined {
    const run = this.active.get(threadId);
    if (!run) return undefined;
    let sum = addUsage(run.usage, run.partial);
    // субагент ещё пишет: законченные шаги уже прибавлены, осталась его живая часть
    for (const r of this.active.values())
      if (r.thread.parent?.threadId === threadId) sum = addUsage(sum, r.partial);
    return sum;
  }

  /** Скорость последнего шага треда, токенов в секунду; пока модель пишет — оценка (D-087). */
  speedOf(threadId: string): number | undefined {
    return this.speed.get(threadId);
  }

  private setSpeed(run: TurnRun, tokens: number, ms: number): void {
    if (tokens < 10 || ms < 300) return;
    const speed = Math.round((tokens / ms) * 10_000) / 10;
    this.speed.set(run.thread.id, speed);
    if (run.thread.parent) this.speed.set(run.thread.parent.threadId, speed);
  }

  /** Лимит ответа вместе с запасом на рассуждения. */
  private answerTokens(run: TurnRun, max: number): number {
    const spare = run.effort && !run.hurry ? THINKING_TOKENS[run.effort] : 0;
    const { window } = run;
    return max + (window ? Math.min(spare, Math.floor(window / 4)) : spare);
  }

  private usageChanged(run: TurnRun): void {
    run.usageShownAt = Date.now();
    const id = run.thread.parent?.threadId ?? run.thread.id;
    for (const l of this.contextListeners) l(id);
  }

  /** Токены ответа модели — ходу и ходу-родителю, если это субагент. */
  private spend(run: TurnRun, add: TokenUsage | undefined): void {
    run.partial = undefined;
    if (!add) return;
    run.usage = addUsage(run.usage, add);
    const parent = run.thread.parent && this.active.get(run.thread.parent.threadId);
    if (parent) parent.usage = addUsage(parent.usage, add);
    this.usageChanged(run);
  }

  /** Токены законченного запроса. `sent` — размер промпта, если картинки пришлось досчитать самим. */
  private count(
    run: TurnRun,
    { usage, timings }: Pick<ChatResult, "usage" | "timings">,
    sent = usage?.promptTokens ?? 0,
  ): void {
    this.countsTokens = usage !== null;
    if (!usage) {
      run.partial = undefined;
      return;
    }
    const known = usage.cachedTokens ?? this.seen.get(run.thread.id) ?? 0;
    // рассуждения в следующий промпт не идут, и кэш обрывается сразу после старого промпта
    this.seen.set(run.thread.id, sent + (usage.reasoningTokens ? 0 : usage.completionTokens));
    const writeMs = writingMs(timings);
    if (writeMs) this.setSpeed(run, usage.completionTokens, writeMs);
    this.spend(run, {
      read: Math.max(0, sent - known),
      written: usage.completionTokens,
      sent,
      ...(writeMs ? { writeMs } : {}),
    });
  }

  private setContext({ thread, window }: TurnRun, used: number): void {
    if (!window) return;
    this.context.set(thread.id, { used, window });
    for (const l of this.contextListeners) l(thread.id);
  }

  /** Работает ли хоть один тред. */
  get busy(): boolean {
    return this.workers.size > 0;
  }

  isBusy(threadId: string): boolean {
    return this.workers.has(threadId);
  }

  /** Ждёт, пока не останется работы (для тестов и CLI). */
  async idle(): Promise<void> {
    while (this.workers.size > 0) await Promise.allSettled([...this.workers.values()]);
  }

  /** Прерывает всё и дожидается остановки. */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const run of this.active.values()) run.ac.abort();
    await this.idle();
    await this.web?.dispose();
  }

  // ───────────────────────── планировщик ─────────────────────────

  private schedule(threadId: string): void {
    if (this.stopping || this.workers.has(threadId)) return;
    const loop = async (): Promise<void> => {
      for (;;) {
        const turn = this.stopping ? undefined : this.store.nextQueuedTurn(threadId);
        if (!turn) {
          // удаление в том же тике, что и проверка: новый submit не потеряется
          this.workers.delete(threadId);
          return;
        }
        await this.runTurn(turn);
      }
    };
    // проверка очереди — в микрозадаче, уже после регистрации воркера
    const worker = Promise.resolve()
      .then(loop)
      .catch((e: unknown) => {
        this.workers.delete(threadId);
        this.opts.onError?.(e);
      });
    this.workers.set(threadId, worker);
  }

  // ───────────────────────── ход ─────────────────────────

  private async runTurn(turn: Turn): Promise<void> {
    const thread = this.store.getThread(turn.threadId);
    if (!thread) throw new Error(`Тред ${turn.threadId} не найден`);
    this.store.startTurn(turn.id);
    const maxSteps = this.turnLimits.get(turn.id) ?? this.maxSteps;
    this.turnLimits.delete(turn.id);
    const run: TurnRun = {
      thread,
      turnId: turn.id,
      ac: new AbortController(),
      nudges: 0,
      nudge: undefined,
      maxSteps,
      mode: thread.mode ?? "build",
      web: Boolean(this.web && thread.web && !thread.parent),
      calib: this.calib.get(thread.id),
      lost: [],
      usageShownAt: 0,
      waited: 0,
      effort: thread.effort ?? this.opts.reasoningEffort,
      window: this.opts.contextWindow,
      maxTokens: this.opts.maxTokens,
    };
    this.active.set(thread.id, run);
    try {
      await this.syncInstructions(thread, turn.id);
      this.syncMode(run);
      this.syncWeb(run);
      if (thread.schedule && this.store.firstTurn(thread.id) === turn.id) this.nudge(run, "schedule", 0);
      const nudges = thread.parent ? undefined : this.opts.nudges;
      if (nudges && this.memory && memoryNudgeDue(this.store.history(thread.id), nudges.memoryTurns))
        this.nudge(run, "memory", 0);
      if (this.store.limitBefore(turn.id)) run.nudge = STEPS_BACK_NOTE;
      for (let step = 1; ; step++) {
        const consumed = this.store.consumeInbox(turn.id, step);
        // после inbox: если работать не с чем, сообщение человека всё равно останется в чате
        if (step === 1) await this.syncModel(run);
        const first = consumed.find((i) => i.type === "userMessage");
        // субагент только читает — снимки ему не нужны
        if (step === 1 && first && !thread.parent)
          run.startTree = await this.snapshot(run, step, first.id, "turn");
        if (step === 1 && nudges && this.skills && first?.type === "userMessage") {
          const text = skillHint(first.text, this.skills, this.store.history(thread.id));
          if (text) this.nudge(run, "skillHint", step, text);
        }
        // на последнем шаге инструментов уже нет
        if (nudges && this.skills && step > 1 && step < run.maxSteps) {
          if (skillNudgeDue(this.store.history(thread.id), nudges.skillCalls)) this.nudge(run, "skill", step);
        }
        const outcome = await this.modelStep(run, step);
        if (run.ac.signal.aborted) {
          this.store.finishTurn(turn.id, "interrupted", undefined, run.usage);
          return;
        }
        if (outcome === "continue") continue;
        // Если пока шёл шаг пришло steer-сообщение, ход не закрывается — нужен ещё шаг.
        const limit = step >= run.maxSteps ? run.maxSteps : undefined;
        if (this.store.finishTurn(turn.id, "completed", undefined, run.usage, limit)) return;
      }
    } catch (e) {
      // оборванный шаг сервер не посчитал: берём оценку
      this.spend(run, run.partial);
      if (run.ac.signal.aborted || isAbort(e))
        this.store.finishTurn(turn.id, "interrupted", undefined, run.usage);
      else {
        this.opts.journal?.failure(e, { ...this.who(run), model: run.thread.model });
        this.store.finishTurn(turn.id, "failed", describeError(e), run.usage);
      }
    } finally {
      this.active.delete(thread.id);
      const now = this.store.getThread(thread.id);
      if (run.web && now?.web && !now.archived) this.web?.end(thread.id).catch((e) => this.opts.onError?.(e));
      else if (run.web) this.closePages(thread.id);
    }
  }

  /**
   * С какой моделью идёт ход: та, что загружена сейчас, а не та, с которой чат начинали (BUG-048).
   * Сервер не ответил — решит сам запрос: он повторяется и перед каждой попыткой проверяет модель.
   */
  private async syncModel(run: TurnRun): Promise<void> {
    if (!this.opts.models) return;
    const { id, model } = run.thread;
    let now: ActiveModel;
    try {
      now = await raceAbort(this.opts.models.resolve(model), run.ac.signal);
    } catch (e) {
      if (e instanceof ModelError && e.retryable) return;
      throw e;
    }
    if (now.key !== model) {
      this.opts.journal?.write({
        ...this.who(run),
        kind: "problem",
        code: "other_model",
        model: now.key,
        text: `Раньше в этом чате отвечала ${modelName(model)}, сейчас загружена ${modelName(now.key)}: дальше отвечает она.`,
      });
      run.thread = this.store.setThreadModel(id, now.key);
      // у другой модели свои токены и свой кэш
      run.calib = undefined;
      this.calib.delete(id);
      this.seen.delete(id);
    }
    run.window = now.window ?? undefined;
    run.maxTokens = now.maxTokens;
    if (run.effort) run.effort = fitEffort(run.effort, now.efforts);
  }

  /** Интернет в чате выключили или чат ушёл в архив: страницы закрыть. Идущий ход закроет их сам. */
  closePages(threadId: string): void {
    if (!this.active.has(threadId)) this.web?.close(threadId).catch((e) => this.opts.onError?.(e));
  }

  /**
   * Снимок инструкций — один раз на тред; потом сравнение по SHA-256 с последним записанным
   * состоянием. Ошибка чтения не валит ход: агент работает с тем, что уже в истории.
   */
  private async syncInstructions(thread: Thread, turnId: string): Promise<void> {
    let src: InstructionSource | undefined;
    let mem: MemoryFile[] | undefined;
    let skills: Skill[] | undefined;
    try {
      src = await this.opts.instructions?.(thread);
      // субагент ищет по коду: память о пользователе ему не нужна
      if (this.memory && !thread.parent) mem = this.memory.readAll();
      if (this.skills && !thread.parent) skills = this.skills.list(thread.cwd);
    } catch (e) {
      this.opts.onError?.(e);
      return;
    }
    if (!src && !mem && !skills) return;
    const history = this.store.history(thread.id);
    let last: Extract<Item, { type: "instructions" }> | undefined;
    for (const { item } of history) if (item.type === "instructions") last = item;
    const files = src ? fileRefs(src.files) : (last?.files ?? []);
    const base = {
      id: newId("itm"),
      threadId: thread.id,
      turnId,
      createdAt: new Date().toISOString(),
      type: "instructions" as const,
      files,
      ...(mem ? { memory: memoryRefs(mem) } : {}),
      ...(skills ? { skills: skillRefs(skills) } : {}),
    };
    if (!last) {
      const text = renderSnapshot(src ?? { files: [], environment: "" }, mem, skills && renderSkills(skills));
      this.store.recordItem({ ...base, kind: "snapshot", text }, 0);
      return;
    }
    const text = [
      src ? renderUpdate(last.files, src.files) : null,
      mem ? renderMemoryUpdate(knownMemory(history), mem) : null,
      skills ? renderSkillsUpdate(knownSkills(history), skills) : null,
    ]
      .filter(Boolean)
      .join("\n\n");
    if (text) this.store.recordItem({ ...base, kind: "update", text }, 0);
  }

  private nudge(run: TurnRun, kind: NudgeKind, step: number, text: string = NUDGE_TEXT[kind]): void {
    this.store.recordItem(
      {
        id: newId("itm"),
        threadId: run.thread.id,
        turnId: run.turnId,
        createdAt: new Date().toISOString(),
        type: "nudge",
        kind,
        text,
      },
      step,
    );
  }

  /**
   * Перед резюме (P3-06): отдельный запрос «сохрани важное» с тем же префиксом. Исполняются только
   * memory и skill_manage; нечего сохранять — в истории не остаётся ничего. Ошибка ход не валит.
   */
  private async flushMemory(
    run: TurnRun,
    step: number,
    schemas: ToolSchema[],
    messages: ChatMessage[],
  ): Promise<void> {
    const { thread, turnId } = run;
    if (!this.opts.nudges?.beforeCompaction || thread.parent) return;
    if (!schemas.some((s) => FLUSH_TOOLS.has(s.name))) return;
    let calls: ToolCall[] = [];
    try {
      const res = await this.ask(run, step, "memory", {
        model: thread.model,
        messages: [...messages, { role: "user", content: NUDGE_TEXT.compaction }],
        tools: schemas,
        toolChoice: "auto",
        // режим тот же, что у хода: другой меняет начало промпта, и модель перечитала бы весь чат
        ...(run.effort ? { reasoningEffort: run.effort } : {}),
        maxTokens: this.answerTokens(run, FLUSH_MAX_TOKENS),
      });
      this.count(run, res);
      calls = res.toolCalls.filter((c) => FLUSH_TOOLS.has(c.name));
    } catch (e) {
      if (run.ac.signal.aborted || isAbort(e)) throw e;
      this.opts.onError?.(e);
      return;
    }
    if (!calls.length) return;
    this.nudge(run, "compaction", step);
    const items = this.toolItems(thread.id, turnId, calls);
    this.store.startItems(items, step);
    for (const item of items) await this.executeCall(run, item, step, schemas);
  }

  private toolItems(threadId: string, turnId: string, calls: ToolCall[], repaired = false): ToolCallItem[] {
    const at = new Date().toISOString();
    return calls.map((c) => ({
      id: newId("itm"),
      threadId,
      turnId,
      createdAt: at,
      type: "toolCall",
      callId: c.id || newId("call"),
      tool: c.name,
      arguments: c.arguments,
      status: "pending",
      ...(repaired ? { repaired: true } : {}),
    }));
  }

  private estimate(run: TurnRun, messages: ChatMessage[], tools: ToolSchema[]): number {
    const chars = promptChars({ messages, ...(tools.length ? { tools } : {}) });
    const text = Math.ceil(run.calib ? (chars * run.calib.tokens) / run.calib.chars : chars / 3);
    return text + promptImageTokens(messages);
  }

  /**
   * Двухфазная компакция перед шагом (D-046, D-047). Фаза 1 — заглушки вместо устаревших и
   * крупных результатов (кроме последнего шага) до pruneTo; если промпт всё ещё велик —
   * фаза 2: модель пишет резюме по шаблону
   * (тот же префикс + инструкция, `toolChoice: none` — кэш prefill работает). Журнал не
   * меняется: пишутся только элементы `compaction`. Ошибка резюме не валит ход.
   */
  private async compact(
    run: TurnRun,
    step: number,
    system: string,
    schemas: ToolSchema[],
    messages: ChatMessage[],
  ): Promise<ChatMessage[]> {
    const { window } = run;
    const cfg = this.opts.compaction;
    if (!window || !cfg) return messages;
    const policy: CompactionPolicy = { ...DEFAULT_COMPACTION, ...(cfg === true ? {} : cfg) };
    const t = thresholds(window, policy);
    const before = this.estimate(run, messages, schemas);
    if (before <= t.threshold) return messages;

    const { thread, turnId } = run;
    const history = this.store.history(thread.id);
    if (history.at(-1)?.item.type === "compaction") return messages; // с прошлого сжатия ничего не добавилось
    const charsPerToken = run.calib ? run.calib.chars / run.calib.tokens : 3;

    const item = (
      kind: "prune" | "summary",
      extra: { summary?: string; keepFrom?: string; pruned?: string[]; prunedArgs?: string[] },
    ): Extract<Item, { type: "compaction" }> => ({
      id: newId("itm"),
      threadId: thread.id,
      turnId,
      createdAt: new Date().toISOString(),
      type: "compaction",
      kind,
      ...(extra.keepFrom !== undefined ? { keepFrom: extra.keepFrom } : {}),
      ...(extra.pruned ? { pruned: extra.pruned } : {}),
      ...(extra.prunedArgs?.length ? { prunedArgs: extra.prunedArgs } : {}),
      summary: extra.summary ?? "",
      tokensBefore: before,
      tokensAfter: 0,
    });
    const measure = (c: Extract<Item, { type: "compaction" }>) =>
      this.estimate(
        run,
        buildMessages(system, [...this.store.history(thread.id), { item: c, step, done: true }]),
        schemas,
      );

    // фаза 1: свернуть устаревшее и крупное до pruneTo; мелкая экономия не стоит сброса кэша
    let current = before;
    const choice = choosePrune(history, (before - t.pruneTo) * charsPerToken);
    if (choice.pruned.length || choice.prunedArgs.length) {
      const prune = item("prune", choice);
      const afterPrune = measure(prune);
      if (before - afterPrune >= before * policy.minPruneGain) {
        this.store.recordItem({ ...prune, tokensAfter: afterPrune }, step);
        this.seen.delete(thread.id); // история переписана — кэш сервера больше не подходит
        messages = buildMessages(system, this.store.history(thread.id));
        current = afterPrune;
      }
    }
    if (current <= t.summaryAbove) return messages;

    // фаза 2: резюме всего до хвоста
    const now = this.store.history(thread.id);
    const keepFrom = chooseKeepFrom(now, t.tail * charsPerToken, lastBoundary(now));
    if (!keepFrom) return messages;
    // граница выбрана до этого шага: последние результаты, которых модель ещё не видела, остаются
    await this.flushMemory(run, step, schemas, messages);
    let text = "";
    try {
      const res = await this.ask(run, step, "summary", {
        model: thread.model,
        messages: [...messages, { role: "user", content: SUMMARY_INSTRUCTION }],
        ...(schemas.length ? { tools: schemas, toolChoice: "none" as const } : {}),
        ...(run.effort ? { reasoningEffort: run.effort } : {}),
        maxTokens: this.answerTokens(run, policy.summaryMaxTokens),
      });
      this.count(run, res);
      text = res.content.trim();
    } catch (e) {
      if (run.ac.signal.aborted || isAbort(e)) throw e;
      this.opts.onError?.(e);
      return messages;
    }
    if (!text) return messages;
    const summary = item("summary", { summary: text, keepFrom });
    this.store.recordItem({ ...summary, tokensAfter: measure(summary) }, step);
    this.seen.delete(thread.id);
    return buildMessages(system, this.store.history(thread.id));
  }

  /** О ком запись журнала: помощник пишется в чат, который его позвал. */
  private who({ thread, turnId }: TurnRun, step?: number): LogWho {
    return {
      threadId: thread.parent?.threadId ?? thread.id,
      ...(thread.parent ? { helper: true } : {}),
      turnId,
      ...(step !== undefined ? { step } : {}),
    };
  }

  /** Служебный запрос целиком, без показа в чате. */
  private async ask(
    run: TurnRun,
    step: number,
    purpose: "memory" | "summary",
    req: ChatRequest,
  ): Promise<ChatResult> {
    const log = this.opts.journal?.ask(this.who(run, step), run.thread.id, req, purpose);
    try {
      const res = await this.model.chat(req, {
        signal: run.ac.signal,
        ...(log ? { onRetry: log.retry } : {}),
      });
      log?.answer(res);
      return res;
    } catch (e) {
      log?.failed(e);
      throw e;
    }
  }

  /** Один шаг: модель → (вызовы инструментов). "done" — модель ответила без вызовов. */
  private async modelStep(run: TurnRun, step: number): Promise<"done" | "continue"> {
    const { thread, turnId } = run;
    const last = step >= run.maxSteps;
    const schemas = this.schemasFor(run);
    // субагент — свой системный промпт (только чтение, отчёт в конце)
    const base =
      typeof this.opts.systemPrompt === "function" ? this.opts.systemPrompt(thread) : this.opts.systemPrompt;
    const system = thread.parent
      ? exploreSystemPrompt(thread.cwd)
      : base +
        (this.opts.subagents ? SUBAGENT_HINT : "") +
        (this.opts.memory ? memoryHint(this.opts.memory) : "") +
        (this.opts.sessionSearch ? SESSION_SEARCH_HINT : "") +
        (this.skills ? SKILLS_HINT : "") +
        (run.web ? WEB_HINT + (this.web?.acts ? BROWSER_HINT : "") : "");

    let messages: ChatMessage[] = buildMessages(system, this.store.history(thread.id));
    messages = await this.compact(run, step, system, schemas, messages);
    if (run.nudge) messages.push({ role: "user", content: run.nudge });
    if (last) messages.push({ role: "user", content: FINAL_STEP_NOTE });
    run.nudge = undefined;

    const req: ChatRequest = {
      model: thread.model,
      messages,
      // Инструменты остаются в запросе и на последнем шаге: префикс промпта не меняется (кэш),
      // а вызывать их запрещает toolChoice.
      ...(schemas.length ? { tools: schemas, toolChoice: last ? "none" : "auto" } : {}),
      ...(run.effort ? { reasoningEffort: run.hurry ? "none" : run.effort } : {}),
      ...(run.maxTokens !== undefined ? { maxTokens: this.answerTokens(run, run.maxTokens) } : {}),
      ...(this.opts.temperature !== undefined ? { temperature: this.opts.temperature } : {}),
    };

    const result = await this.streamStep(run, step, req);
    const { window } = run;
    const images = promptImageTokens(req.messages);
    const reported = result.usage?.promptTokens ?? null;
    const promptTokens =
      reported && images
        ? withImageTokens(reported, this.estimate(run, req.messages, req.tools ?? []) - images, images)
        : reported;
    // с картинками в запросе символы и токены не сопоставить: остаётся прежняя мера
    if (promptTokens && !images) {
      run.calib = { chars: promptChars(req), tokens: promptTokens };
      this.calib.set(thread.id, run.calib);
    }
    this.count(run, result, promptTokens ?? undefined);
    this.setContext(run, (promptTokens ?? estimatePromptTokens(req)) + (result.usage?.completionTokens ?? 0));
    const overflow =
      window !== undefined && (promptTokens ?? estimatePromptTokens(req)) > window
        ? new ContextOverflowError(promptTokens ?? estimatePromptTokens(req), window)
        : null;
    this.opts.onStep?.({
      threadId: thread.id,
      turnId,
      step,
      promptTokens,
      completionTokens: result.usage?.completionTokens ?? null,
      ttftMs: result.timings.ttftMs,
      totalMs: result.timings.totalMs,
      toolCalls: result.toolCalls.length,
      finishReason: result.finishReason,
    });
    // ответ модели на переполненный промпт не засчитываем: настоящий сервер его бы не дал
    if (overflow) throw overflow;
    const cut =
      result.finishReason === "length" &&
      result.reasoning !== "" &&
      !result.content.trim() &&
      !result.toolCalls.length;
    if (cut && !run.hurry) {
      run.hurry = true;
      run.nudge = THINKING_CUT_NUDGE;
      return "continue";
    }
    run.hurry = false;
    if (last) return "done";

    let calls: ToolCall[] = result.toolCalls;
    let repaired = false;
    if (calls.length === 0 && (this.opts.repair ?? true) && result.content) {
      const found = extractTextToolCalls(
        result.content,
        schemas.map((s) => s.name),
      );
      if (found.calls.length > 0) {
        calls = found.calls;
        repaired = true;
      } else if (found.looksLikeCall && run.nudges < 2) {
        run.nudges++;
        run.nudge = REPAIR_NUDGE;
        return "continue";
      }
    }
    if (calls.length === 0) return "done";

    const items = this.toolItems(thread.id, turnId, calls, repaired);
    this.store.startItems(items, step);

    for (const item of items) {
      if (run.ac.signal.aborted) {
        this.store.completeItem({ ...item, status: "failed", content: MSG_INTERRUPTED_BEFORE });
        continue;
      }
      await this.executeCall(run, item, step, schemas);
    }
    return "continue";
  }

  /** Стрим ответа модели: дельты — эфемерно, элементы agentMessage/reasoning — в журнал. */
  private async streamStep(run: TurnRun, step: number, req: ChatRequest): Promise<ChatResult> {
    const { thread, turnId } = run;
    const open: Partial<Record<TextItem["type"], TextItem>> = {};
    const ensure = (type: TextItem["type"]): TextItem => {
      const existing = open[type];
      if (existing) return existing;
      const item: TextItem = {
        id: newId("itm"),
        threadId: thread.id,
        turnId,
        createdAt: new Date().toISOString(),
        type,
        text: "",
      };
      this.store.startItem(item, step);
      open[type] = item;
      return item;
    };
    let result: ChatResult | undefined;
    const sent = this.estimate(run, req.messages, req.tools ?? []);
    const live: TokenUsage = { read: Math.max(0, sent - (this.seen.get(thread.id) ?? 0)), written: 0, sent };
    const pace = { from: 0, at: 0, tokens: 0, ms: 0 };
    const log = this.opts.journal?.ask(this.who(run, step), thread.id, req, "step");
    try {
      const call = { signal: run.ac.signal, ...(log ? { onRetry: log.retry } : {}) };
      for await (const ev of this.model.stream(req, call)) {
        // одно событие стрима — примерно один токен; точное число придёт в конце шага
        if (ev.type !== "done" && this.countsTokens !== false) {
          live.written++;
          run.partial = live;
          const now = performance.now();
          pace.from ||= now;
          const writeMs = writingMs({ ttftMs: pace.from, totalMs: now });
          if (writeMs) live.writeMs = writeMs;
          // вызов инструмента сервер отдаёт целиком в конце: такая пауза — не скорость
          if (pace.at && now - pace.at < 1000) {
            pace.tokens++;
            pace.ms += now - pace.at;
          }
          pace.at = now;
          if (pace.ms > 800) this.setSpeed(run, pace.tokens * this.perEvent, pace.ms);
          if (Date.now() - run.usageShownAt >= USAGE_EVERY_MS) this.usageChanged(run);
        }
        if (ev.type === "text" || ev.type === "reasoning") {
          if (!ev.delta) continue;
          const type = ev.type === "text" ? "agentMessage" : "reasoning";
          const item = ensure(type);
          item.text += ev.delta;
          this.emit({ threadId: thread.id, turnId, itemId: item.id, kind: ev.type, text: ev.delta });
        } else if (ev.type === "done") {
          result = ev.result;
        }
      }
      if (!result) throw new ModelError("protocol", "Стрим модели закончился без итогового события");
      log?.answer(result);
      if (result.usage && live.written >= 30 && !result.toolCalls.length)
        this.perEvent = result.usage.completionTokens / live.written;
      if (result.reasoning && !open.reasoning) ensure("reasoning");
      if (result.content && !open.agentMessage) ensure("agentMessage");
      if (open.reasoning) open.reasoning.text = result.reasoning || open.reasoning.text;
      if (open.agentMessage) open.agentMessage.text = result.content || open.agentMessage.text;
      return result;
    } catch (e) {
      if (!result)
        log?.failed(e, { text: open.agentMessage?.text ?? "", reasoning: open.reasoning?.text ?? "" });
      throw e;
    } finally {
      // и при успехе, и при обрыве: начатые элементы закрываются тем, что успело прийти
      if (open.reasoning) this.store.completeItem(open.reasoning);
      if (open.agentMessage) this.store.completeItem(open.agentMessage);
    }
  }

  private async executeCall(
    run: TurnRun,
    item: ToolCallItem,
    step: number,
    schemas: ToolSchema[],
  ): Promise<void> {
    const from = performance.now() - run.waited;
    await this.runCall(run, item, step, schemas);
    const { journal } = this.opts;
    const done = journal && this.store.getItem(item.id)?.item;
    if (done?.type === "toolCall")
      journal?.tool(this.who(run, step), done, performance.now() - run.waited - from);
  }

  private async runCall(
    run: TurnRun,
    item: ToolCallItem,
    step: number,
    schemas: ToolSchema[],
  ): Promise<void> {
    const { thread, turnId, ac } = run;
    const fail = (content: string, invalidArgs = false) =>
      this.store.completeItem({
        ...item,
        status: "failed",
        content,
        ...(invalidArgs ? { metadata: { invalidArgs: true } } : {}),
      });

    // BUG-017: модель скопировала заглушку сжатой истории вместо настоящих аргументов
    if (PLACEHOLDER_IN_ARGS.test(item.arguments)) {
      fail(MSG_PLACEHOLDER_ARGS, true);
      return;
    }
    const schema = schemas.find((s) => s.name === item.tool);
    if (!schema && run.mode === "plan" && PLAN_HIDDEN_TOOLS.has(item.tool)) {
      fail(item.tool === BROWSER ? MSG_PLAN_BROWSER : MSG_PLAN_BLOCKED, true);
      return;
    }
    if (!schema && !run.web && WEB_TOOLS.has(item.tool)) {
      fail(MSG_WEB_OFF, true);
      return;
    }
    if (!schema) {
      fail(`Нет инструмента «${item.tool}». Доступны: ${schemas.map((s) => s.name).join(", ")}.`, true);
      return;
    }
    const check = validateToolArgs({ id: item.callId, name: item.tool, arguments: item.arguments }, schema);
    if (!check.ok) {
      fail(check.error, true);
      return;
    }
    if (item.tool === ASK_USER) {
      await this.askUser(run, step, item, check.args);
      return;
    }
    if (item.tool === TASK) {
      await this.runTask(run, item, check.args);
      return;
    }
    if (item.tool === SESSION_SEARCH && this.opts.sessionSearch) {
      this.store.updateItem({ ...item, status: "running" });
      try {
        const r = sessionSearch(check.args, (terms, limit, archived) =>
          this.store.searchTurns(terms, { exceptThread: thread.id, archived, limit }),
        );
        this.store.completeItem({
          ...item,
          status: r.isError ? "failed" : "completed",
          content: r.content,
          metadata: { hits: r.hits },
        });
      } catch (e) {
        fail(`Поиск не удался: ${describeError(e)}`);
      }
      return;
    }
    const base = { threadId: thread.id, turnId, cwd: thread.cwd, signal: ac.signal, web: run.web };
    if (item.tool === BROWSER && this.web) {
      await this.browse(run, step, item, check.args, base);
      return;
    }
    if (WEB_TOOLS.has(item.tool) && this.web) {
      const verdict = this.web.check(thread.id, thread.cwd, item.tool, check.args, () =>
        this.items(thread.id),
      );
      if (!(await this.permitted(run, step, item, verdict, base))) return;
      const running: ToolCallItem = { ...item, status: "running" };
      this.store.updateItem(running);
      try {
        const r = await raceAbort(this.web.run(thread.id, item.tool, check.args, ac.signal), ac.signal);
        const refusal = this.web.landing(
          thread.cwd,
          r,
          (rule) => this.sessionAllowed.get(thread.id)?.has(rule) === true,
        );
        if (refusal) {
          fail(refusal);
          return;
        }
        this.store.completeItem({
          ...running,
          status: r.isError ? "failed" : "completed",
          content: r.isError ? r.content : markForeign(r.content),
          ...(r.metadata
            ? { metadata: { ...r.metadata, ...(r.links?.length ? { links: r.links } : {}) } }
            : {}),
        });
      } catch (e) {
        fail(ac.signal.aborted ? MSG_INTERRUPTED_DURING : `Страница не прочитана: ${describeError(e)}`);
      }
      return;
    }
    // запись, которая переживёт чат: после чтения сайтов — только с согласия человека (P5-04)
    const lasting = lastingRequest(item.tool, check.args);
    const askLasting = lasting !== null && this.readWeb(thread.id) ? lasting : null;
    if ((item.tool === SKILL_VIEW || item.tool === SKILL_MANAGE) && this.skills) {
      if (
        askLasting &&
        !(await this.permitted(run, step, item, { action: "ask", request: askLasting }, base))
      )
        return;
      this.store.updateItem({ ...item, status: "running" });
      try {
        const r =
          item.tool === SKILL_VIEW
            ? this.skills.view(check.args, thread.cwd)
            : this.skills.manage(check.args, thread.cwd, { threadId: thread.id, turnId, itemId: item.id });
        this.store.completeItem({
          ...item,
          status: r.isError ? "failed" : "completed",
          content: r.content,
          ...(r.skill
            ? {
                metadata: {
                  skillFile: r.skill,
                  ...(r.change !== undefined ? { memoryChange: r.change } : {}),
                },
              }
            : {}),
        });
      } catch (e) {
        fail(`Навык недоступен: ${describeError(e)}`);
      }
      return;
    }
    if (item.tool === MEMORY && this.memory) {
      if (
        askLasting &&
        !(await this.permitted(run, step, item, { action: "ask", request: askLasting }, base))
      )
        return;
      this.store.updateItem({ ...item, status: "running" });
      try {
        const r = this.memory.apply(check.args, { threadId: thread.id, turnId, itemId: item.id });
        this.store.completeItem({
          ...item,
          status: r.isError ? "failed" : "completed",
          content: r.content,
          ...(r.file
            ? {
                metadata: {
                  memoryFile: r.file,
                  ...(r.change !== undefined ? { memoryChange: r.change } : {}),
                },
              }
            : {}),
        });
      } catch (e) {
        fail(`Память не записана: ${describeError(e)}`);
      }
      return;
    }
    const call: ToolInvocation = { callId: item.callId, name: item.tool, args: check.args };
    const verdict = this.tools.permission
      ? this.tools.permission(call, base)
      : ((a) => (a ? { action: "ask" as const, request: a } : { action: "allow" as const }))(
          this.tools.approval?.(call, base) ?? null,
        );
    // режим «план»: bash — всегда с одобрением (если правила не запрещают его совсем)
    const effective: PermissionCheck =
      run.mode === "plan" && item.tool === "bash" && verdict.action === "allow"
        ? { action: "ask", request: planBashRequest(String(call.args.command ?? "")) }
        : askLasting && verdict.action !== "deny"
          ? { action: "ask", request: askLasting }
          : verdict;
    if (!(await this.permitted(run, step, item, effective, base))) return;

    // точка восстановления до побочных эффектов (P2-05)
    const before = MUTATING_TOOLS.has(item.tool)
      ? await this.snapshot(run, step, item.id, "tool")
      : undefined;

    // persist-before-execute: статус running на диске до любых побочных эффектов
    const running: ToolCallItem = { ...item, status: "running" };
    this.store.updateItem(running);

    const ctx: ToolContext = {
      ...base,
      onOutput: (chunk) =>
        this.emit({ threadId: thread.id, turnId, itemId: item.id, kind: "toolOutput", text: chunk }),
    };
    try {
      const outcome = await raceAbort(this.tools.execute(call, ctx), ac.signal);
      const check = await this.checkLost(run, item.tool, before);
      const metadata = { ...outcome.metadata, ...check.metadata };
      this.store.completeItem({
        ...running,
        status: outcome.isError ? "failed" : "completed",
        // предупреждение — после обрезки: длинный вывод не должен его вытеснить
        content: truncateToFit(outcome.content, this.opts.outputLimit ?? DEFAULT_OUTPUT_LIMIT) + check.notice,
        ...(Object.keys(metadata).length ? { metadata } : {}),
        ...(outcome.images?.length ? { images: outcome.images } : {}),
      });
      this.recordFiles(run, step, outcome.fileChanges ?? []);
    } catch (e) {
      const content = ac.signal.aborted ? MSG_INTERRUPTED_DURING : `Ошибка инструмента: ${describeError(e)}`;
      this.store.completeItem({ ...running, status: "failed", content });
    }
  }

  /**
   * Действие на сайте (P5-05): спросить, если нужно, и выполнить. Сайт может в ответ на обычное нажатие
   * захотеть большего — отправить форму, — тогда спрашиваем ещё раз.
   */
  private async browse(
    run: TurnRun,
    step: number,
    item: ToolCallItem,
    args: Record<string, unknown>,
    base: Omit<ToolContext, "onOutput">,
  ): Promise<void> {
    const web = this.web as Web;
    const { thread, ac } = run;
    const running: ToolCallItem = { ...item, status: "running" };
    const fail = (content: string) => this.store.completeItem({ ...running, status: "failed", content });
    const allowed = (rule: string) => this.sessionAllowed.get(thread.id)?.has(rule) === true;
    try {
      const call = { chat: thread.id, cwd: thread.cwd, args, allowed, signal: ac.signal };
      const history = () => this.items(thread.id);
      let plan: Plan | undefined = await raceAbort(web.plan({ ...call, history }), ac.signal);
      while (plan) {
        if (!(await this.permitted(run, step, item, plan.check, base))) return;
        if (plan.writes) await this.snapshot(run, step, item.id, "tool");
        this.store.updateItem(running);
        const r: BrowseOutcome = await raceAbort(plan.run(ac.signal), ac.signal);
        const refusal = web.landing(thread.cwd, r, allowed);
        if (refusal) {
          await web.leave(thread.id);
          fail(refusal);
          return;
        }
        plan = r.next;
        if (plan) continue;
        this.store.completeItem({
          ...running,
          status: r.isError ? "failed" : "completed",
          content: r.isError ? r.content : markForeign(r.content),
          ...(r.metadata || r.links?.length
            ? { metadata: { ...r.metadata, ...(r.links?.length ? { links: r.links } : {}) } }
            : {}),
          ...(r.images?.length ? { images: r.images } : {}),
        });
        this.recordFiles(run, step, r.fileChanges ?? []);
      }
    } catch (e) {
      fail(ac.signal.aborted ? MSG_INTERRUPTED_DURING : `Действие не выполнено: ${describeError(e)}`);
    }
  }

  /** Изменённые файлы — в ленту хода. */
  private recordFiles(run: TurnRun, step: number, changes: FileChange[]): void {
    const { thread, turnId } = run;
    for (const fc of changes)
      this.store.recordItem(
        {
          id: newId("itm"),
          threadId: thread.id,
          turnId,
          createdAt: new Date().toISOString(),
          type: "fileChange",
          path: isAbsolute(fc.path) ? fc.path : resolve(thread.cwd, fc.path),
          kind: fc.kind,
          ...(fc.diff !== undefined ? { diff: fc.diff } : {}),
          ...(fc.movedTo !== undefined ? { movedTo: fc.movedTo } : {}),
        },
        step,
      );
  }

  /** Правила и карточка. false — выполнять нельзя: причина уже записана в вызов. */
  private async permitted(
    run: TurnRun,
    step: number,
    item: ToolCallItem,
    check: PermissionCheck,
    ctx: Omit<ToolContext, "onOutput">,
  ): Promise<boolean> {
    const fail = (content: string) => {
      this.store.completeItem({ ...item, status: "failed", content });
      return false;
    };
    if (check.action === "allow") return true;
    if (check.action === "deny") return fail(check.reason);
    const { request } = check;
    if (this.refused(run.thread.id, request)) return fail(MSG_SITE_REFUSED);
    if (this.guessedAlone(run, request)) {
      const metadata = { ...item.metadata, unseen: request.detail };
      this.store.completeItem({ ...item, status: "failed", content: MSG_UNSEEN_ALONE, metadata });
      return false;
    }
    const decision = await this.askApproval(run, step, request);
    if (decision === "acceptAlways" && request.rule) {
      try {
        this.tools.remember?.(request.rule, ctx);
      } catch (e) {
        this.opts.onError?.(e); // не сохранилось — вызов всё равно выполняется (одобрен)
      }
    }
    if (decision === "decline") return fail(request.kind === "site" ? MSG_SITE_DECLINED : MSG_DECLINED);
    if (decision === "cancel") {
      fail(MSG_CANCELLED);
      run.ac.abort();
      return false;
    }
    return true;
  }

  /**
   * Человек уже отказал ровно в этом действии на сайте и с тех пор ничего не написал. Другие значения
   * в форме — другое действие; отказ действовать на сайте относится ко всему сайту.
   */
  private refused(threadId: string, action: ApprovalAction): boolean {
    if (action.kind !== "site") return false;
    const key = (a: ApprovalAction) => (a.chat ? a.summary : `${a.summary}\n${a.detail}`);
    for (const i of this.items(threadId).reverse()) {
      if (i.type === "userMessage") return false;
      if (i.type === "approvalRequest" && i.decision && key(i.action) === key(action))
        return i.decision === "decline";
    }
    return false;
  }

  /**
   * Запуск по расписанию просит адрес, который модель составила сама, и просит впервые. Сначала пусть
   * попробует обойтись: адрес не открывается в любом случае, а карточка появится, если он нужен и правда.
   */
  private guessedAlone({ thread, turnId }: TurnRun, action: ApprovalAction): boolean {
    if (action.note !== NOTE_UNSEEN || !thread.schedule || this.store.firstTurn(thread.id) !== turnId)
      return false;
    if (action.rule && this.sessionAllowed.get(thread.id)?.has(action.rule)) return false;
    return !this.items(thread.id).some((i) => i.type === "toolCall" && i.metadata?.unseen === action.detail);
  }

  /** Есть ли в чате текст с сайтов — свой или из старого чата, найденного через session_search. */
  private readWeb(threadId: string, checked = new Set<string>()): boolean {
    if (checked.has(threadId)) return false;
    checked.add(threadId);
    const items = this.items(threadId);
    if (hasWebText(items)) return true;
    return items.some(
      (i) =>
        i.type === "toolCall" &&
        i.tool === SESSION_SEARCH &&
        ((i.metadata?.hits ?? []) as Array<{ threadId: string }>).some((h) =>
          this.readWeb(h.threadId, checked),
        ),
    );
  }

  private items(threadId: string): Item[] {
    return this.store.history(threadId).map((h) => h.item);
  }

  /** Инструменты для модели на этот ход: в «плане» без записи; ask_user — в конце, если есть UI. */
  private schemasFor(run: TurnRun): ToolSchema[] {
    let s = this.tools.schemas();
    // субагент explore: только чтение, без task/ask_user (вложенных субагентов и вопросов нет)
    if (run.thread.parent) return s.filter((x) => EXPLORE_TOOLS.has(x.name));
    if (run.mode === "plan") s = s.filter((x) => !PLAN_HIDDEN_TOOLS.has(x.name));
    if (this.opts.subagents) s = [...s, taskSchema];
    if (this.memory) s = [...s, memorySchema];
    if (this.opts.sessionSearch) s = [...s, sessionSearchSchema];
    if (this.skills) s = [...s, skillViewSchema, skillManageSchema];
    if (run.web) s = [...s, webSearchSchema, webFetchSchema];
    if (run.web && this.web?.acts && run.mode !== "plan") s = [...s, browserSchema];
    return this.opts.askUser ? [...s, askUserSchema] : s;
  }

  /**
   * task (P2-08): дочерний тред explore, ход в нём, родителю — только отчёт. Трейс субагента идёт
   * дельтами toolOutput в карточку вызова; прерывание родителя прерывает и субагента.
   */
  private async runTask(run: TurnRun, item: ToolCallItem, args: Record<string, unknown>): Promise<void> {
    const running: ToolCallItem = { ...item, status: "running" };
    this.store.updateItem(running);
    const { thread, turnId, ac } = run;
    const description = String(args.description ?? "").trim() || "поиск";
    const child = this.store.createThread({
      cwd: thread.cwd,
      model: thread.model,
      title: `explore: ${description}`.slice(0, 80),
      ...(thread.effort ? { effort: thread.effort } : {}),
      parent: { threadId: thread.id, itemId: item.id },
    });
    const trace: string[] = [];
    const off = this.store.subscribe((e) => {
      if (e.threadId !== child.id || e.type !== "item/completed" || e.item.type !== "toolCall") return;
      const line = traceLine(e.item.tool, e.item.arguments);
      if (trace.length < TRACE_LIMIT) trace.push(line);
      this.emit({ threadId: thread.id, turnId, itemId: item.id, kind: "toolOutput", text: `→ ${line}\n` });
    });
    const onAbort = () => this.interrupt(child.id);
    ac.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const { turnId: childTurn } = this.submit(child.id, {
        text: String(args.prompt ?? ""),
        maxSteps: EXPLORE_MAX_STEPS,
      });
      const done = await this.waitTurn(childTurn);
      const hist = this.store.history(child.id).filter((h) => h.item.turnId === childTurn);
      const steps = Math.max(0, ...hist.map((h) => h.step));
      const calls = hist.filter((h) => h.item.type === "toolCall").length;
      let report = "";
      for (const h of hist)
        if (h.item.type === "agentMessage" && h.item.text.trim()) report = h.item.text.trim();
      if (report.length > REPORT_LIMIT) report = `${report.slice(0, REPORT_LIMIT)}\n[отчёт обрезан]`;
      const status =
        done.status === "completed"
          ? ""
          : ` · ход субагента: ${done.status}${done.error ? ` (${done.error})` : ""}`;
      const head = `Отчёт субагента explore «${description}» (шагов ${steps}, вызовов ${calls}${status}):`;
      this.store.completeItem({
        ...running,
        status: ac.signal.aborted ? "failed" : report ? "completed" : "failed",
        content: ac.signal.aborted
          ? MSG_INTERRUPTED_DURING
          : report
            ? `${head}\n${report}`
            : `${head}\nСубагент не дал отчёта. Ищи сам или поставь задачу уже.`,
        metadata: {
          childThreadId: child.id,
          childTurnId: childTurn,
          status: done.status,
          steps,
          toolCalls: calls,
          trace,
        },
      });
    } finally {
      off();
      ac.signal.removeEventListener("abort", onAbort);
    }
  }

  /** Дождаться конца хода (своего или чужого треда). */
  private waitTurn(turnId: string): Promise<Turn> {
    return new Promise((resolve) => {
      let off = () => {};
      const check = () => {
        const t = this.store.getTurn(turnId);
        if (t && (t.status === "completed" || t.status === "failed" || t.status === "interrupted")) {
          off();
          resolve(t);
          return true;
        }
        return false;
      };
      off = this.store.subscribe((e) => {
        if (e.type === "turn/completed" && e.turnId === turnId) check();
      });
      check();
    });
  }

  /** Режим изменился с прошлого хода — служебное сообщение в историю (префикс не трогаем). */
  private syncMode(run: TurnRun): void {
    let last: AgentMode = "build";
    for (const { item } of this.store.history(run.thread.id))
      if (item.type === "modeSwitch") last = item.mode;
    if (last === run.mode) return;
    this.store.recordItem(
      {
        id: newId("itm"),
        threadId: run.thread.id,
        turnId: run.turnId,
        createdAt: new Date().toISOString(),
        type: "modeSwitch",
        mode: run.mode,
        text: MODE_TEXT[run.mode],
      },
      0,
    );
  }

  /** «Интернет» включили или выключили с прошлого хода — то же, что со сменой режима. */
  private syncWeb(run: TurnRun): void {
    let last = false;
    for (const { item } of this.store.history(run.thread.id)) if (item.type === "webSwitch") last = item.on;
    if (last === run.web) return;
    this.store.recordItem(
      {
        id: newId("itm"),
        threadId: run.thread.id,
        turnId: run.turnId,
        createdAt: new Date().toISOString(),
        type: "webSwitch",
        on: run.web,
        text: WEB_TEXT[run.web ? "on" : "off"],
      },
      0,
    );
  }

  /** ask_user: вопрос клиенту, ход ждёт ответа; прерывание хода — вопрос снимается. */
  private async askUser(
    run: TurnRun,
    _step: number,
    item: ToolCallItem,
    args: Record<string, unknown>,
  ): Promise<void> {
    const running: ToolCallItem = { ...item, status: "running" };
    this.store.updateItem(running);
    const handler = this.opts.askUser;
    if (!handler) {
      this.store.completeItem({ ...running, status: "failed", content: MSG_NO_USER });
      return;
    }
    const options = Array.isArray(args.options) ? args.options.map(String).filter(Boolean).slice(0, 6) : [];
    try {
      const a = await raceAbort(
        handler(
          {
            threadId: run.thread.id,
            turnId: run.turnId,
            itemId: item.id,
            requestId: newId("qst"),
            question: String(args.question ?? ""),
            ...(options.length ? { options } : {}),
          },
          run.ac.signal,
        ),
        run.ac.signal,
      );
      this.store.completeItem({
        ...running,
        status: "completed",
        content: answerText(a),
        metadata: { answer: a.answer ?? null, skipped: Boolean(a.skipped) },
      });
    } catch (e) {
      const content = run.ac.signal.aborted ? MSG_INTERRUPTED_DURING : `Вопрос не задан: ${describeError(e)}`;
      this.store.completeItem({ ...running, status: "failed", content });
    }
  }

  /**
   * Пропали ли файлы пользователя из-за команды (BUG-033). Файловые инструменты ничего не теряют
   * молча — после них проверяем только, не вернулось ли потерянное. Ошибка проверки ход не валит.
   */
  private async checkLost(
    run: TurnRun,
    tool: string,
    before: string | undefined,
  ): Promise<{ notice: string; metadata: Record<string, unknown> }> {
    const none = { notice: "", metadata: {} };
    const snaps = this.opts.snapshots;
    if (!snaps || !before || (tool !== "bash" && !run.lost.length)) return none;
    try {
      const { lost, back } = await snaps.losses(run.thread.cwd, {
        before,
        start: run.startTree ?? before,
        pending: run.lost,
      });
      const fresh = tool === "bash" ? lost : [];
      run.lost = [...run.lost.filter((f) => !back.includes(f)), ...fresh];
      return {
        notice: fresh.length ? `\n\n${lostNotice(fresh)}` : "",
        metadata: lostMetadata(fresh, back),
      };
    } catch (e) {
      this.opts.onError?.(e);
      return none;
    }
  }

  /** Снимок папки треда в журнал. Ошибка не валит ход: пишется snapshot с error. */
  private async snapshot(
    run: TurnRun,
    step: number,
    beforeItemId: string,
    reason: "turn" | "tool",
  ): Promise<string | undefined> {
    const snaps = this.opts.snapshots;
    if (!snaps) return undefined;
    const { thread, turnId } = run;
    let extra: { tree: string } | { error: string };
    try {
      extra = { tree: await snaps.take(thread.cwd) };
    } catch (e) {
      extra = { error: describeError(e) };
      this.opts.onError?.(e);
    }
    this.store.recordItem(
      {
        id: newId("itm"),
        threadId: thread.id,
        turnId,
        createdAt: new Date().toISOString(),
        type: "snapshot",
        beforeItemId,
        reason,
        ...extra,
      },
      step,
    );
    return "tree" in extra ? extra.tree : undefined;
  }

  /**
   * Rewind (P2-05): файлы — к снимку до `itemId` (ближайшая точка восстановления не раньше
   * него), история — без `itemId` и всего после. Сначала файлы: не удалось — история не трогается.
   */
  async rewind(threadId: string, itemId: string, opts: { files?: boolean } = {}): Promise<RewindResult> {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new Error(`Тред ${threadId} не найден`);
    if (this.active.has(threadId) || this.store.activeTurn(threadId) || this.store.nextQueuedTurn(threadId)) {
      throw new Error("Откат невозможен, пока идёт ход или есть ходы в очереди: прерви их");
    }
    const hist = this.store.history(threadId);
    const at = hist.findIndex((e) => e.item.id === itemId);
    if (at < 0) throw new Error(`Элемент ${itemId} не найден в треде ${threadId}`);
    const index = new Map(hist.map((e, i) => [e.item.id, i]));
    let point: Extract<Item, { type: "snapshot" }> | undefined;
    let pointAt = Number.POSITIVE_INFINITY;
    for (const { item } of hist) {
      if (item.type !== "snapshot") continue;
      const b = index.get(item.beforeItemId) ?? -1;
      if (b >= at && b < pointAt) {
        point = item;
        pointAt = b;
      }
    }
    const result: RewindResult = { filesRestored: false };
    if (opts.files !== false && point) {
      if (!point.tree) {
        result.warning = `Файлы не возвращены: снимок не удался (${point.error ?? "нет снимка"})`;
      } else if (!this.opts.snapshots) {
        result.warning = "Файлы не возвращены: снимки выключены";
      } else {
        result.backup = await this.opts.snapshots.restore(thread.cwd, point.tree);
        result.filesRestored = true;
        result.tree = point.tree;
      }
    }
    this.context.delete(threadId); // старая цифра относилась к убранной части истории
    this.seen.delete(threadId);
    for (const l of this.contextListeners) l(threadId);
    const r = this.store.rewindThread(threadId, itemId, result.filesRestored ? result.tree : undefined);
    if (r.text !== undefined) result.text = r.text;
    this.calib.delete(threadId);
    return result;
  }

  /** Снимок до хода и «после» (снимок следующего хода; нет — текущая папка). */
  private turnTrees(threadId: string, turnId: string): { base: string; head?: string } {
    const snaps = this.store
      .history(threadId)
      .map((e) => e.item)
      .filter((i): i is Extract<Item, { type: "snapshot" }> => i.type === "snapshot" && i.reason === "turn");
    const at = snaps.findIndex((s) => s.turnId === turnId);
    const base = snaps[at]?.tree;
    if (at < 0 || !base) throw new Error("Для этого хода нет снимка: изменения не посчитать");
    const head = snaps.slice(at + 1).find((s) => s.tree)?.tree;
    return head ? { base, head } : { base };
  }

  /** Review (P2-06): изменения файлов за ход. */
  async review(
    threadId: string,
    turnId: string,
  ): Promise<{ turnId: string; latest: boolean; files: FileDiff[] }> {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new Error(`Тред ${threadId} не найден`);
    const snaps = this.opts.snapshots;
    if (!snaps) throw new Error("Снимки выключены: review недоступен");
    const { base, head } = this.turnTrees(threadId, turnId);
    return { turnId, latest: head === undefined, files: await snaps.diff(thread.cwd, base, head) };
  }

  /**
   * Откат в review: файлы `paths` (по умолчанию — все изменённые ходом) — к состоянию до хода.
   * История не обрезается; в неё пишется `revert`, чтобы модель знала, что её правки убраны.
   */
  async revert(
    threadId: string,
    turnId: string,
    paths?: string[],
  ): Promise<{ reverted: string[]; backup: string }> {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new Error(`Тред ${threadId} не найден`);
    const snaps = this.opts.snapshots;
    if (!snaps) throw new Error("Снимки выключены: откат недоступен");
    if (this.active.has(threadId) || this.store.activeTurn(threadId)) {
      throw new Error("Откат невозможен, пока идёт ход: прерви его");
    }
    const { base, head } = this.turnTrees(threadId, turnId);
    const changed = (await snaps.diff(thread.cwd, base, head)).map((f) => f.path);
    const targets = paths ?? changed;
    const unknown = targets.filter((p) => !changed.includes(p));
    if (unknown.length) throw new Error(`Ход не менял: ${unknown.join(", ")}`);
    const backup = await snaps.restorePaths(thread.cwd, base, targets);
    if (targets.length) {
      this.store.recordItem(
        {
          id: newId("itm"),
          threadId,
          turnId,
          createdAt: new Date().toISOString(),
          type: "revert",
          scope: paths ? "file" : "turn",
          paths: targets,
          tree: base,
          backup,
        },
        0,
      );
    }
    return { reverted: targets, backup };
  }

  /** Fork (P2-05): новый тред с копией истории до `fromItemId`; файлы не трогаются. */
  fork(threadId: string, fromItemId?: string): Thread {
    return this.store.forkThread(threadId, fromItemId);
  }

  private async askApproval(run: TurnRun, step: number, action: ApprovalAction): Promise<ApprovalDecision> {
    const { thread, turnId, ac } = run;
    const key = action.rule ?? `${action.kind}:${action.summary}`;
    let allowed = this.sessionAllowed.get(thread.id);
    if (!action.once && allowed?.has(key)) return "accept";

    const item: Extract<Item, { type: "approvalRequest" }> = {
      id: newId("itm"),
      threadId: thread.id,
      turnId,
      createdAt: new Date().toISOString(),
      type: "approvalRequest",
      requestId: newId("apr"),
      action,
    };
    this.store.startItem(item, step);

    let decision: ApprovalDecision = "decline";
    const asked = performance.now();
    if (this.opts.requestApproval) {
      try {
        decision = await raceAbort(
          this.opts.requestApproval(
            { threadId: thread.id, turnId, itemId: item.id, requestId: item.requestId, action },
            ac.signal,
          ),
          ac.signal,
        );
      } catch {
        decision = "cancel";
      }
    }
    run.waited += performance.now() - asked;
    this.store.resolveApproval(item, decision);
    const lasts = decision === "acceptForSession" || decision === "acceptAlways";
    if (!action.once && (lasts || (action.chat && decision === "accept"))) {
      if (!allowed) {
        allowed = new Set();
        this.sessionAllowed.set(thread.id, allowed);
      }
      allowed.add(key);
    }
    return decision;
  }

  private emit(delta: ItemDelta): void {
    for (const l of this.deltaListeners) {
      try {
        l(delta);
      } catch {
        // подписчик не должен ронять ход
      }
    }
  }
}

function abortError(): Error {
  const e = new Error("Прервано");
  e.name = "AbortError";
  return e;
}

function isAbort(e: unknown): boolean {
  return (e instanceof ModelError && e.kind === "aborted") || (e instanceof Error && e.name === "AbortError");
}

function describeError(e: unknown): string {
  if (e instanceof ModelError) return `${e.kind}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

/** Не даёт зависшему инструменту держать ход после прерывания. */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((res, rej) => {
    const onAbort = () => rej(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        res(v);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        rej(err);
      },
    );
  });
}

/** Карточка одобрения bash в режиме «план» (правила вызов разрешили бы, но план — только с вопросом). */
function planBashRequest(command: string): ApprovalAction {
  const c = command.trim();
  return {
    kind: "command",
    summary: `bash (режим «план»): ${c.length > 120 ? `${c.slice(0, 120)}…` : c}`,
    detail: c,
    rule: `bash:${alwaysPattern("bash", c)}`,
  };
}
