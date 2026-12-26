import { z } from "zod";
import { BrowserCommand, BrowserEvent, BrowserTabId } from "./browser.js";
import { DurableEvent, ItemDelta } from "./events.js";
import {
  AgentMode,
  ApprovalAction,
  ApprovalDecision,
  ItemId,
  ReasoningEffort,
  ScheduleId,
  Thread,
  ThreadId,
  ThreadInfo,
  Timestamp,
  TurnId,
  TurnMode,
} from "./items.js";
import { LogBody, LogEntry, LogFilter, LogId } from "./log.js";
import { Schedule, ScheduleNotice, ScheduleTask } from "./schedule.js";

const Empty = z.object({}).strict();

/** Правка памяти или навыка из журнала (P3-07). */
export const MemoryLogEntry = z.object({
  id: z.number().int(),
  at: Timestamp,
  /** Что правили: USER.md, MEMORY.md или навык. */
  kind: z.enum(["user", "memory", "skill"]),
  /** Имя файла памяти или навыка. */
  name: z.string(),
  action: z.enum(["add", "replace", "remove", "edit", "external", "revert", "undo", "archive"]),
  source: z.enum(["agent", "user", "external"]),
  before: z.string().optional(),
  after: z.string().optional(),
  /** Происхождение: тред и ход; у ручных правок и откатов их нет. */
  threadId: ThreadId.optional(),
  threadTitle: z.string().optional(),
  turnId: TurnId.optional(),
  /** Слова человека, на которых держится запись: агент сделал её сам, разбирая чат (0.25.0). */
  quote: z.string().optional(),
  /** Почему запись изменила еженедельная уборка (0.26.0). */
  why: z.string().optional(),
  /** revert — к состоянию после какой правки; undo — какую правку отменили. */
  target: z.number().int().optional(),
  /** Эту правку уже отменили. */
  undone: z.boolean(),
});
export type MemoryLogEntry = z.infer<typeof MemoryLogEntry>;

/** Чем кончилась последняя уборка памяти (0.26.0, P6-06). */
export const TidySummary = z.object({
  at: Timestamp,
  /** Записи: убраны и исправлены. */
  removed: z.number().int(),
  changed: z.number().int(),
  /** Навыки, ушедшие в архив. */
  archived: z.number().int(),
  /** Старые копии картинок, расшифровки и выводы команд. */
  files: z.number().int(),
  bytes: z.number().int(),
});
export type TidySummary = z.infer<typeof TidySummary>;

/** Разбор законченных чатов (0.25.0, P6-05). */
export const LearnState = z.object({
  /** Чат, который агент разбирает сейчас. */
  now: z.object({ threadId: ThreadId, title: z.string() }).optional(),
  /** Сколько чатов ещё не разобрано. */
  waiting: z.number().int().nonnegative(),
  /** Сейчас идёт уборка (0.26.0). */
  tidying: z.boolean().optional(),
  tidied: TidySummary.optional(),
});
export type LearnState = z.infer<typeof LearnState>;

export const MemoryFileView = z.object({
  target: z.enum(["user", "memory"]),
  title: z.string(),
  path: z.string().startsWith("/"),
  /** Файл дословно — для ручной правки. */
  text: z.string(),
  used: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
});
export type MemoryFileView = z.infer<typeof MemoryFileView>;

/** Модели сервера (0.20.0). */
export const ModelState = z.object({
  /** Модель, с которой работает ядро; null — ни одной не загружено или сервер не отвечает. */
  current: z
    .object({ key: z.string(), efforts: z.array(ReasoningEffort), effort: ReasoningEffort })
    .nullable(),
  models: z.array(
    z.object({
      key: z.string(),
      loaded: z.boolean(),
      /** Окно контекста загруженной модели, в токенах. */
      window: z.number().nullable(),
      sizeBytes: z.number().nullable(),
    }),
  ),
  /** Идёт переключение на эту модель. */
  loading: z.string().optional(),
  /** Почему работать не с чем или чем кончилось неудачное переключение. */
  problem: z.string().optional(),
});
export type ModelState = z.infer<typeof ModelState>;

/** Запросы клиент → сервер. */
export const ClientRequests = {
  "thread/start": {
    params: z.object({
      cwd: z.string().startsWith("/"),
      model: z.string().optional(),
      title: z.string().optional(),
      /** Отдельный git worktree и ветка для треда (P2-09); папка должна быть в git-репозитории. */
      worktree: z.boolean().optional(),
      /** Сразу с «Интернетом» (P5-03). */
      web: z.boolean().optional(),
      /** Сразу с режимом рассуждений (0.19.0). */
      effort: ReasoningEffort.optional(),
    }),
    result: z.object({ thread: Thread }),
  },
  /**
   * worktree треда (P2-09): status — сколько изменений; merge — закоммитить и слить в текущую ветку
   * основной папки, убрать worktree; remove — удалить worktree и ветку; keep — оставить ветку и
   * папку как есть. merge/remove/keep архивируют тред.
   */
  "thread/worktree": {
    params: z.object({ threadId: ThreadId, action: z.enum(["status", "merge", "remove", "keep"]) }),
    result: z.object({
      thread: Thread,
      message: z.string(),
      status: z.object({ changed: z.number().int(), ahead: z.number().int() }).optional(),
    }),
  },
  "thread/resume": {
    params: z.object({ threadId: ThreadId }),
    result: z.object({ thread: Thread, lastSeq: z.number().int().nonnegative() }),
  },
  /** Новый тред в той же папке с копией истории до `fromItemId` (не включая); без него — всей. */
  "thread/fork": {
    params: z.object({ threadId: ThreadId, fromItemId: ItemId.optional() }),
    result: z.object({ thread: Thread }),
  },
  /**
   * Rewind (P2-05): убрать из истории `itemId` и всё после него; `files` (по умолчанию да) —
   * вернуть файлы папки к состоянию до этого элемента. `text` — текст убранного сообщения
   * пользователя (UI подставит его в поле ввода); `backup` — снимок до отката (отменить откат).
   */
  "thread/rewind": {
    params: z.object({ threadId: ThreadId, itemId: ItemId, files: z.boolean().default(true) }),
    result: z.object({
      filesRestored: z.boolean(),
      tree: z.string().optional(),
      backup: z.string().optional(),
      text: z.string().optional(),
      warning: z.string().optional(),
    }),
  },
  /**
   * Review (P2-06): что изменил ход — от снимка до хода до снимка следующего хода (для последнего
   * хода — до текущего состояния папки). Пути — относительно папки треда.
   */
  "review/turn": {
    params: z.object({ threadId: ThreadId, turnId: TurnId }),
    result: z.object({
      turnId: TurnId,
      /** Ход последний: «после» — это текущая папка (в ней могли быть и ручные правки). */
      latest: z.boolean(),
      files: z.array(
        z.object({
          path: z.string(),
          status: z.enum(["added", "modified", "deleted", "typechange"]),
          additions: z.number().int().nonnegative(),
          deletions: z.number().int().nonnegative(),
          binary: z.boolean(),
          diff: z.string().optional(),
          truncated: z.boolean().optional(),
        }),
      ),
    }),
  },
  /** Откатить изменения хода: файлы `paths` (или все изменённые ходом) — к состоянию до хода. */
  "review/revert": {
    params: z.object({ threadId: ThreadId, turnId: TurnId, paths: z.array(z.string().min(1)).optional() }),
    result: z.object({ reverted: z.array(z.string()), backup: z.string() }),
  },
  /** Режим агента треда (P2-07): build / plan; действует со следующего хода. */
  "thread/setMode": {
    params: z.object({ threadId: ThreadId, mode: AgentMode }),
    result: z.object({ thread: Thread }),
  },
  /** Включить или выключить «Интернет» в треде (P5-03); действует со следующего хода. */
  "thread/setWeb": {
    params: z.object({ threadId: ThreadId, on: z.boolean() }),
    result: z.object({ thread: Thread }),
  },
  /** Режим рассуждений треда (0.19.0); действует со следующего хода. */
  "thread/setEffort": {
    params: z.object({ threadId: ThreadId, effort: ReasoningEffort }),
    result: z.object({ thread: Thread }),
  },
  /**
   * Модель, с которой работает ядро (0.19.0). `efforts` — какие режимы рассуждений она умеет, от
   * слабого к сильному; пусто — не умеет или сервер не сообщил. `effort` — режим, если в чате не выбран.
   */
  "model/info": {
    params: Empty,
    result: z.object({ key: z.string(), efforts: z.array(ReasoningEffort), effort: ReasoningEffort }),
  },
  /** Скачанные модели и та, с которой ядро работает сейчас (0.20.0). Спрашивает сервер заново. */
  "model/list": { params: Empty, result: ModelState },
  /**
   * Работать с этой моделью (0.20.0). Если она не загружена, ядро выгрузит нынешнюю и загрузит её —
   * только по этому запросу человека, сам агент моделей не загружает (BUG-048). Ответ приходит сразу,
   * конец загрузки — уведомлением model/changed.
   */
  "model/use": { params: z.object({ key: z.string().min(1) }), result: ModelState },
  "thread/archive": {
    params: z.object({ threadId: ThreadId }),
    result: Empty,
  },
  "thread/list": {
    params: z.object({ includeArchived: z.boolean().optional() }),
    result: z.object({
      threads: z.array(Thread),
      /** Живые сведения по id треда; дальше обновляются уведомлением thread/info. */
      info: z.record(ThreadId, ThreadInfo).optional(),
    }),
  },
  /** Replay durable-событий после seq. После ответа сервер шлёт живые события с seq > syncSeq. */
  "thread/events": {
    params: z.object({ threadId: ThreadId, after: z.number().int().nonnegative() }),
    result: z.object({ events: z.array(DurableEvent), syncSeq: z.number().int().nonnegative() }),
  },
  /** Возвращается сразу после записи в inbox, не дожидаясь хода агента. */
  "turn/start": {
    params: z.object({
      threadId: ThreadId,
      text: z.string().min(1),
      mode: TurnMode.default("queue"),
      attachments: z.array(z.string().startsWith("/")).optional(),
    }),
    result: z.object({ turnId: TurnId }),
  },
  "turn/interrupt": {
    params: z.object({ threadId: ThreadId, turnId: TurnId.optional() }),
    result: Empty,
  },
  /** Человек открыл чат запуска по расписанию (0.24.0): пометка `unseen` снимается. */
  "thread/seen": { params: z.object({ threadId: ThreadId }), result: Empty },
  /** Задачи по расписанию (0.24.0, P6-02); дальше обновляются уведомлением schedule/changed. */
  "schedule/list": { params: Empty, result: z.object({ schedules: z.array(Schedule) }) },
  /** Новая задача, с `id` — правка прежней. Создаёт и меняет задачи только человек, не агент. */
  "schedule/save": {
    params: ScheduleTask.extend({ id: ScheduleId.optional() }),
    result: z.object({ schedule: Schedule }),
  },
  /** Выключенная задача не запускается; пропущенное за это время не догоняется. */
  "schedule/setEnabled": {
    params: z.object({ id: ScheduleId, on: z.boolean() }),
    result: z.object({ schedule: Schedule }),
  },
  /** Чаты прошлых запусков остаются. */
  "schedule/remove": { params: z.object({ id: ScheduleId }), result: Empty },
  /** «Запустить сейчас»: следующий запуск по часам от этого не меняется. */
  "schedule/run": { params: z.object({ id: ScheduleId }), result: z.object({ threadId: ThreadId }) },
  /** Память между сессиями (P3-07): общая для всех тредов. */
  "memory/read": {
    params: Empty,
    result: z.object({
      enabled: z.boolean(),
      files: z.array(MemoryFileView),
      /** Нет — разбор чатов выключен; дальше обновляется уведомлением learn/changed. */
      learn: LearnState.optional(),
    }),
  },
  /** Ручная правка файла целиком; `base` — текст, который видел пользователь: чужую запись не затрёт. */
  "memory/write": {
    params: z.object({ target: z.enum(["user", "memory"]), text: z.string(), base: z.string() }),
    result: z.object({ file: MemoryFileView }),
  },
  /** Журнал правок памяти и навыков, новые сверху; `id` — только одна правка. */
  "memory/log": {
    params: z.object({
      id: z.number().int().optional(),
      limit: z.number().int().positive().max(500).default(100),
    }),
    result: z.object({ entries: z.array(MemoryLogEntry) }),
  },
  /** Вернуть оба файла памяти к состоянию после правки `id` (0 — до первой). Навыки не трогает. */
  "memory/revert": {
    params: z.object({ id: z.number().int().nonnegative() }),
    result: z.object({ changed: z.array(z.string()) }),
  },
  /** Отменить одну правку памяти или навыка, остальные остаются. */
  "memory/undo": {
    params: z.object({ id: z.number().int().positive() }),
    result: Empty,
  },
  /** Навыки: свои, встроенные и проекта `cwd`. */
  "skills/list": {
    params: z.object({ cwd: z.string().startsWith("/").optional() }),
    result: z.object({
      enabled: z.boolean(),
      dir: z.string().optional(),
      skills: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          source: z.enum(["user", "builtin", "project"]),
          path: z.string().startsWith("/"),
          body: z.string(),
          /** Файл дословно — для ручной правки; только у своих навыков (0.25.0). */
          text: z.string().optional(),
          /** Сколько дней навыком не пользовались, если уже больше двух недель; потом он уйдёт в архив (0.26.0). */
          idleDays: z.number().int().optional(),
        }),
      ),
      /** Навыки в архиве: `memory/undo` с номером `change` вернёт навык (0.26.0). */
      archived: z
        .array(
          z.object({ change: z.number().int(), name: z.string(), description: z.string(), at: Timestamp }),
        )
        .optional(),
    }),
  },
  /** Правка своего навыка целиком (0.25.0); пустой `text` — удалить, `base` — что видел пользователь. */
  "skills/write": {
    params: z.object({ name: z.string(), text: z.string(), base: z.string() }),
    result: Empty,
  },
  /**
   * Готовый вид документа Office для вкладки (0.21.0, U-05): PDF или книга (`Workbook` в JSON). Ответ — путь
   * к файлу в папке демона: приложение и демон на одном Mac. Не вышло — `problem` словами для человека,
   * `need` — чего не хватает.
   */
  "document/preview": {
    params: z.object({ path: z.string().startsWith("/"), as: z.enum(["pdf", "table"]) }),
    result: z.union([
      z.object({ file: z.string().startsWith("/") }),
      z.object({ problem: z.string(), need: z.enum(["libreoffice", "docs"]).optional() }),
    ]),
  },
  /**
   * Диктовка (0.27.0, U-02): загрузить модель речи, пока человек говорит. Повтор раз в полминуты держит её
   * в памяти; минуту не просят — выгружается. Чего-то не хватает — `problem` словами для человека.
   */
  "dictation/prepare": {
    params: Empty,
    result: z.object({ problem: z.string().optional(), need: z.enum(["audio"]).optional() }),
  },
  /**
   * Что сказано в записи (WAV 16 кГц, моно); пустой текст — речи не слышно. Чат и набранное в поле — только
   * чтобы узнать названия. Демон запись не хранит и не удаляет: она принадлежит приложению.
   */
  "dictation/text": {
    params: z.object({
      path: z.string().startsWith("/"),
      threadId: ThreadId.optional(),
      draft: z.string().max(100_000).optional(),
    }),
    result: z.union([
      z.object({ text: z.string() }),
      z.object({ problem: z.string(), need: z.enum(["audio"]).optional() }),
    ]),
  },
  /**
   * Журнал (0.22.0, U-06), новые записи первыми: старше `before` или новее `after`. `next` — откуда искать
   * дальше; его нет — раньше ничего не осталось.
   */
  "log/list": {
    params: LogFilter.extend({
      before: LogId.optional(),
      after: LogId.optional(),
      limit: z.number().int().min(1).max(500).default(100),
    }),
    result: z.object({ entries: z.array(LogEntry), next: LogId.optional() }),
  },
  "log/read": {
    params: z.object({ id: LogId }),
    result: z.object({ entry: LogEntry, body: LogBody }),
  },
  /** Журнал текстом для сообщения об ошибке. Ответ — файл в папке демона; забирает его приложение. */
  "log/export": {
    params: LogFilter,
    result: z.object({ file: z.string().startsWith("/"), records: z.number().int() }),
  },
  /** Приложение сообщает о своей ошибке: окно, браузер агента, главный процесс. */
  "log/report": {
    params: z.object({
      where: z.enum(["window", "browser", "app"]),
      text: z.string().max(5_000),
      stack: z.string().max(20_000).optional(),
      threadId: ThreadId.optional(),
    }),
    result: Empty,
  },
  /** Клиент берётся открывать страницы агента (P5-02). Окно одно: новое заменяет прежнее. */
  "browser/attach": { params: Empty, result: Empty },
  /** Событие страницы. Принимается только от того, кто сделал browser/attach. */
  "browser/event": { params: BrowserEvent, result: Empty },
} as const;

/** Уведомления сервер → клиент. */
export const ServerNotifications = {
  "thread/event": DurableEvent,
  "item/delta": ItemDelta,
  /** Сведения о треде изменились. Приходит всем клиентам, а не только подписанным на тред. */
  "thread/info": z.object({ threadId: ThreadId, info: ThreadInfo }),
  /** Модель сменили, загрузили или выгрузили (0.20.0). Приходит всем клиентам. */
  "model/changed": ModelState,
  /** Задачи, их запуски или задержки изменились (0.24.0). Приходит всем клиентам. */
  "schedule/changed": z.object({ schedules: z.array(Schedule) }),
  /** Запуск закончился, ждёт человека или не смог начаться (0.24.0). Приходит всем клиентам. */
  "schedule/notice": ScheduleNotice,
  /** Разбор чата начался, закончился или записал новое (0.25.0). Приходит всем клиентам. */
  "learn/changed": LearnState,
} as const;

/**
 * Запросы сервер → клиент. Ход агента стоит на паузе, пока клиент не ответит (Codex).
 * Варианты ответа: один раз / всегда для этого правила в сессии / отказать / отменить ход.
 */
export const ServerRequests = {
  "approval/request": {
    params: z.object({
      threadId: ThreadId,
      turnId: TurnId,
      itemId: ItemId,
      requestId: z.string(),
      action: ApprovalAction,
    }),
    result: z.object({ decision: ApprovalDecision }),
  },
  /**
   * Вопрос агента пользователю (инструмент ask_user, P2-07). Ход ждёт ответа; `options` — варианты
   * для кнопок, свободный ответ разрешён всегда. `skipped` — пользователь не стал отвечать.
   */
  "question/ask": {
    params: z.object({
      threadId: ThreadId,
      turnId: TurnId,
      itemId: ItemId,
      requestId: z.string(),
      question: z.string(),
      options: z.array(z.string()).optional(),
    }),
    result: z.object({ answer: z.string().optional(), skipped: z.boolean().optional() }),
  },
  /** Страницы агента (P5-02): новая пустая вкладка, закрыть её, команда движку Chromium. */
  "browser/open": {
    params: z.object({
      requestId: z.string(),
      tab: BrowserTabId,
      /** Локальные узлы (`localhost:3000`), которые человек разрешил этой вкладке; остальные закрыты. */
      local: z.array(z.string()).optional(),
      /** Чей это чат: по нему приложение показывает страницу в панели «Браузер» (P5-06). */
      chat: z.string().optional(),
    }),
    result: Empty,
  },
  "browser/close": { params: z.object({ requestId: z.string(), tab: BrowserTabId }), result: Empty },
  "browser/send": {
    params: z.object({
      requestId: z.string(),
      tab: BrowserTabId,
      method: BrowserCommand,
      params: z.record(z.string(), z.unknown()).optional(),
      /** Фрейм с другого сайта живёт в своём процессе, у него своя сессия. */
      session: z.string().optional(),
    }),
    result: z.object({ result: z.unknown() }),
  },
  /** Скачать адрес во временный файл демона (P5-05): куда его положить, решает демон. */
  "browser/download": {
    params: z.object({
      requestId: z.string(),
      tab: BrowserTabId,
      url: z.string().regex(/^https?:\/\//i),
      file: z.string().startsWith("/"),
      maxBytes: z.number().int().positive(),
    }),
    result: z.object({ name: z.string(), type: z.string(), bytes: z.number().int().nonnegative() }),
  },
} as const;

export type ClientMethod = keyof typeof ClientRequests;
export type ServerNotificationMethod = keyof typeof ServerNotifications;
export type ServerRequestMethod = keyof typeof ServerRequests;

export type ClientParams<M extends ClientMethod> = z.input<(typeof ClientRequests)[M]["params"]>;
export type ClientResult<M extends ClientMethod> = z.infer<(typeof ClientRequests)[M]["result"]>;
export type NotificationParams<M extends ServerNotificationMethod> = z.infer<(typeof ServerNotifications)[M]>;
export type ServerParams<M extends ServerRequestMethod> = z.infer<(typeof ServerRequests)[M]["params"]>;
export type ServerResult<M extends ServerRequestMethod> = z.infer<(typeof ServerRequests)[M]["result"]>;

export function isClientMethod(m: string): m is ClientMethod {
  return Object.hasOwn(ClientRequests, m);
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function fmt(e: z.ZodError): string {
  return e.issues.map((i) => `${i.path.join(".") || "(корень)"}: ${i.message}`).join("; ");
}

/** Проверка параметров запроса клиента (на стороне сервера). */
export function parseClientParams<M extends ClientMethod>(
  method: M,
  params: unknown,
): ParseResult<z.infer<(typeof ClientRequests)[M]["params"]>> {
  const r = ClientRequests[method].params.safeParse(params ?? {});
  return r.success ? { ok: true, value: r.data as never } : { ok: false, error: fmt(r.error) };
}

/** Проверка результата (на стороне клиента). */
export function parseClientResult<M extends ClientMethod>(
  method: M,
  result: unknown,
): ParseResult<ClientResult<M>> {
  const r = ClientRequests[method].result.safeParse(result);
  return r.success ? { ok: true, value: r.data as never } : { ok: false, error: fmt(r.error) };
}

export function parseNotification<M extends ServerNotificationMethod>(
  method: M,
  params: unknown,
): ParseResult<NotificationParams<M>> {
  const r = ServerNotifications[method].safeParse(params);
  return r.success ? { ok: true, value: r.data as never } : { ok: false, error: fmt(r.error) };
}
