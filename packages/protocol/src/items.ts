import { z } from "zod";

/** Идентификаторы — непрозрачные строки, их выдаёт ядро. */
export const ThreadId = z.string().min(1);
export const TurnId = z.string().min(1);
export const ItemId = z.string().min(1);
export const ScheduleId = z.string().min(1);
/** Время — ISO 8601 в UTC. */
export const Timestamp = z.iso.datetime();

/** Режим агента (P2-07): build — может менять файлы; plan — только изучает и планирует. */
export const AgentMode = z.enum(["build", "plan"]);
export type AgentMode = z.infer<typeof AgentMode>;

/** Режимы рассуждений (0.19.0): сколько модель думает перед ответом; none — сразу отвечает. */
export const ReasoningEffort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]);
export type ReasoningEffort = z.infer<typeof ReasoningEffort>;

/**
 * Режим, который модель умеет: у Qwen4 нет «средних» рассуждений, а чат мог быть начат на Qwen3.8.
 * Берём ближайший более сильный. Список пуст (сервер не сообщил) или рассуждения выключены — как есть.
 */
export function fitEffort(wanted: ReasoningEffort, efforts: readonly ReasoningEffort[]): ReasoningEffort {
  if (wanted === "none" || efforts.length === 0 || efforts.includes(wanted)) return wanted;
  const order = ReasoningEffort.options;
  const known = order.filter((e) => efforts.includes(e));
  return known.find((e) => order.indexOf(e) > order.indexOf(wanted)) ?? known.at(-1) ?? wanted;
}

/** git worktree треда (P2-09): своя ветка и папка; основная папка не трогается до «слить». */
export const Worktree = z.object({
  repo: z.string().startsWith("/"),
  path: z.string().startsWith("/"),
  branch: z.string(),
  baseBranch: z.string().nullable(),
  baseCommit: z.string(),
  subdir: z.string(),
  state: z.enum(["active", "merged", "removed", "kept"]),
});
export type Worktree = z.infer<typeof Worktree>;

export const Thread = z.object({
  id: ThreadId,
  title: z.string(),
  /** Абсолютный путь рабочей папки (проекта). */
  cwd: z.string().startsWith("/"),
  model: z.string(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  archived: z.boolean(),
  /** Форк: от какого треда и элемента. */
  forkedFrom: z.object({ threadId: ThreadId, itemId: ItemId.optional() }).optional(),
  /** Режим агента; нет — build. */
  mode: AgentMode.optional(),
  /** Включён ли «Интернет»: инструменты web_search и web_fetch (P5-03); нет — выключен. */
  web: z.boolean().optional(),
  /** Режим рассуждений, выбранный в чате (0.19.0); нет — как настроено у модели. */
  effort: ReasoningEffort.optional(),
  /**
   * Дочерний тред субагента (P2-08): родительский тред и вызов `task`, который его запустил.
   * Такие треды не показываются в общем списке.
   */
  parent: z.object({ threadId: ThreadId, itemId: ItemId }).optional(),
  /** Тред работает в своём git worktree (P2-09); cwd — внутри него. */
  worktree: Worktree.optional(),
  /** Задача расписания, которая начала этот тред (0.24.0); самой задачи уже может не быть. */
  schedule: ScheduleId.optional(),
});
export type Thread = z.infer<typeof Thread>;

/**
 * Токены одного запроса пользователя (0.13.0), вместе с субагентами. Каждый шаг отправляет модели
 * весь разговор заново, но почти всё сервер берёт из кэша, поэтому новое и повторы — отдельно.
 */
export const TokenUsage = z.object({
  /** Новое: то, чего модель в этом треде ещё не читала. */
  read: z.number().int().nonnegative(),
  /** Написано моделью: ответы, рассуждения, вызовы инструментов. */
  written: z.number().int().nonnegative(),
  /** Всего отправлено модели по шагам, с повторами. */
  sent: z.number().int().nonnegative(),
  /** Сколько миллисекунд модель писала `written`: без чтения промпта и работы инструментов (0.19.0). */
  writeMs: z.number().int().nonnegative().optional(),
});
export type TokenUsage = z.infer<typeof TokenUsage>;

/**
 * Живые сведения о треде для списка (0.12.0): в журнал не пишутся. waiting — ход ждёт пользователя
 * (одобрение или вопрос); since — когда начался идущий ход.
 */
export const ThreadInfo = z.object({
  status: z.enum(["idle", "queued", "running", "waiting"]),
  since: Timestamp.optional(),
  /** Начало первого сообщения пользователя: у старых тредов заголовок — просто имя папки. */
  preview: z.string().optional(),
  /** Сколько токенов занял последний шаг и сколько всего помещается; до первого шага нет. */
  context: z.object({ used: z.number().int().nonnegative(), window: z.number().int().positive() }).optional(),
  /** Токены идущего хода; растут, пока модель пишет (0.13.0). */
  usage: TokenUsage.optional(),
  /** Скорость последнего шага, токенов в секунду; пока модель пишет — оценка (0.19.0). */
  speed: z.number().positive().optional(),
  /** Запуск по расписанию закончился, а чат ещё не открывали (0.24.0). */
  unseen: z.boolean().optional(),
});
export type ThreadInfo = z.infer<typeof ThreadInfo>;

export const TurnStatus = z.enum(["queued", "running", "completed", "interrupted", "failed"]);
export type TurnStatus = z.infer<typeof TurnStatus>;

/** Режим нового промпта, пока агент занят (OpenCode): steer — вмешаться в текущий ход, queue — после него. */
export const TurnMode = z.enum(["steer", "queue"]);
export type TurnMode = z.infer<typeof TurnMode>;

export const Turn = z.object({
  id: TurnId,
  threadId: ThreadId,
  status: TurnStatus,
  mode: TurnMode,
  createdAt: Timestamp,
  startedAt: Timestamp.optional(),
  endedAt: Timestamp.optional(),
  error: z.string().optional(),
});
export type Turn = z.infer<typeof Turn>;

/** acceptAlways — разрешить и сохранить правило для этой папки на диск (P2-04). */
export const ApprovalDecision = z.enum(["accept", "acceptForSession", "acceptAlways", "decline", "cancel"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

export const ApprovalAction = z.object({
  /** `site` — действие на сайте: нажать, ввести, отправить, скачать (P5-05). */
  kind: z.enum(["command", "fileWrite", "network", "memory", "tool", "site"]),
  /** Короткая строка для карточки: «bash: rm -rf build/». */
  summary: z.string(),
  /** Подробности: команда, путь, diff, URL. */
  detail: z.string().optional(),
  /** Правило, которое сработало (allow/ask/deny), для варианта «всегда для этого правила». */
  rule: z.string().optional(),
  /** Почему спрашиваем: одна-две фразы для карточки. */
  note: z.string().optional(),
  /** Спрашивать каждый раз: ответы «всегда» действуют как «один раз». */
  once: z.boolean().optional(),
  /** Согласия хватает до конца чата: и простое «да» запоминается (P5-05). */
  chat: z.boolean().optional(),
});
export type ApprovalAction = z.infer<typeof ApprovalAction>;

const itemBase = {
  id: ItemId,
  threadId: ThreadId,
  turnId: TurnId,
  createdAt: Timestamp,
};

export const UserMessageItem = z.object({
  ...itemBase,
  type: z.literal("userMessage"),
  text: z.string(),
  /** Абсолютные пути вложений (файлы, картинки). */
  attachments: z.array(z.string()).optional(),
});

export const AgentMessageItem = z.object({ ...itemBase, type: z.literal("agentMessage"), text: z.string() });

export const ReasoningItem = z.object({ ...itemBase, type: z.literal("reasoning"), text: z.string() });

export const ToolCallStatus = z.enum(["pending", "running", "completed", "failed"]);

export const ToolCallItem = z.object({
  ...itemBase,
  type: z.literal("toolCall"),
  callId: z.string(),
  tool: z.string(),
  /** Сырые аргументы — строка JSON, как прислала модель. */
  arguments: z.string(),
  status: ToolCallStatus,
  /** Канал content — то, что увидела модель (OpenCode: output/content/metadata). */
  content: z.string().optional(),
  /** Канал metadata — для UI-карточки (exit code, число строк, превью). */
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Картинки, которые модель увидела вместе с content: уменьшенные копии на диске (P4-03). */
  images: z
    .array(
      z.object({
        file: z.string().startsWith("/"),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        tokens: z.number().int().nonnegative(),
      }),
    )
    .optional(),
  /** Вызов восстановлен ремонтом из текста. */
  repaired: z.boolean().optional(),
});

export const FileChangeItem = z.object({
  ...itemBase,
  type: z.literal("fileChange"),
  path: z.string().startsWith("/"),
  kind: z.enum(["create", "modify", "delete", "move"]),
  /** Unified diff (для create/modify). */
  diff: z.string().optional(),
  movedTo: z.string().optional(),
});

export const ApprovalRequestItem = z.object({
  ...itemBase,
  type: z.literal("approvalRequest"),
  requestId: z.string(),
  action: ApprovalAction,
  decision: ApprovalDecision.optional(),
});

/**
 * Сжатие контекста (P2-03, D-046). Журнал не меняется — элемент только задаёт, как собрать промпт.
 * prune — фаза 1: результаты (и длинные аргументы) вызовов из `pruned` заменяются заглушкой
 * (без `pruned` — все вызовы до keepFrom); summary — фаза 2: всё до keepFrom заменяется резюме.
 * Без keepFrom (старый формат) — резюме заменяет всё до самого элемента.
 */
export const CompactionItem = z.object({
  ...itemBase,
  type: z.literal("compaction"),
  kind: z.enum(["prune", "summary"]).optional(),
  /** Первый элемент защищённого хвоста: он и всё после идут в промпт дословно. */
  keepFrom: ItemId.optional(),
  /** prune: id вызовов (toolCall), чьи результаты свёрнуты (D-047). */
  pruned: z.array(ItemId).optional(),
  /** prune: id вызовов, чьи длинные аргументы сокращены до начала (BUG-017: не последние шаги). */
  prunedArgs: z.array(ItemId).optional(),
  /** Резюме по шаблону «Цель / Прогресс / Решения / Файлы / Следующие шаги / Критичный контекст»; у prune — пусто. */
  summary: z.string(),
  tokensBefore: z.number().int().nonnegative(),
  tokensAfter: z.number().int().nonnegative(),
});

/**
 * Инструкции проекта (AGENTS.md, fallback CLAUDE.md) и окружение (D-044).
 * snapshot — замороженный префикс треда, пишется один раз в первом ходе и идёт в системный промпт.
 * update — изменения файлов посреди сессии: отдельное сообщение в истории, префикс не меняется.
 */
export const InstructionsItem = z.object({
  ...itemBase,
  type: z.literal("instructions"),
  kind: z.enum(["snapshot", "update"]),
  /** Все действующие файлы инструкций на момент записи: путь и SHA-256 содержимого. */
  files: z.array(z.object({ path: z.string().startsWith("/"), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
  /** Файлы памяти (P3-02), состояние которых описывает этот текст; нет — памяти в нём нет. */
  memory: z
    .array(z.object({ path: z.string().startsWith("/"), sha256: z.string().regex(/^[0-9a-f]{64}$/) }))
    .optional(),
  /** Навыки (P3-05), которые модель видит в списке: путь SKILL.md и SHA-256 имени с описанием. */
  skills: z
    .array(z.object({ path: z.string().startsWith("/"), sha256: z.string().regex(/^[0-9a-f]{64}$/) }))
    .optional(),
  /** Текст для модели: snapshot — инструкции, память и окружение, update — только изменения. */
  text: z.string(),
});

/**
 * Точка восстановления (P2-05, D-051): снимок файлов папки в теневом git до элемента `beforeItemId`
 * (сообщения пользователя — начало хода, или изменяющего вызова). `tree` — хэш дерева git;
 * `error` — снимок не удался (откат через эту точку файлы не вернёт).
 */
export const SnapshotItem = z.object({
  ...itemBase,
  type: z.literal("snapshot"),
  beforeItemId: ItemId,
  reason: z.enum(["turn", "tool"]),
  tree: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  error: z.string().optional(),
});

/**
 * Пользователь откатил изменения хода `turnId` в review (P2-06): файлы `paths` — как до того хода
 * (снимок `tree`); `backup` — снимок до отката. Модель видит это сообщением в истории.
 */
export const RevertItem = z.object({
  ...itemBase,
  type: z.literal("revert"),
  scope: z.enum(["file", "turn"]),
  paths: z.array(z.string()),
  tree: z.string(),
  backup: z.string(),
});

/** Смена режима агента (P2-07): пишется в начале хода, модель видит `text` сообщением. */
export const ModeSwitchItem = z.object({
  ...itemBase,
  type: z.literal("modeSwitch"),
  mode: AgentMode,
  text: z.string(),
});

/** Пользователь включил или выключил «Интернет» (P5-03): пишется в начале хода, как смена режима. */
export const WebSwitchItem = z.object({
  ...itemBase,
  type: z.literal("webSwitch"),
  on: z.boolean(),
  text: z.string(),
});

/**
 * Служебный пинок (P3-06): «есть ли что запомнить или сделать навыком?». Модель видит `text`
 * сообщением на этом месте истории; пользователю показывать не обязательно.
 */
export const NudgeItem = z.object({
  ...itemBase,
  type: z.literal("nudge"),
  /** skillHint — для такой работы уже есть свой навык (0.25.0, P6-05). */
  kind: z.enum(["memory", "skill", "compaction", "schedule", "skillHint"]),
  text: z.string(),
});

export const Item = z.discriminatedUnion("type", [
  UserMessageItem,
  AgentMessageItem,
  ReasoningItem,
  ToolCallItem,
  FileChangeItem,
  ApprovalRequestItem,
  CompactionItem,
  InstructionsItem,
  SnapshotItem,
  RevertItem,
  ModeSwitchItem,
  WebSwitchItem,
  NudgeItem,
]);
export type Item = z.infer<typeof Item>;
export type ItemType = Item["type"];
