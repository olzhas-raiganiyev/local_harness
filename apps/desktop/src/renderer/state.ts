import type {
  ApprovalDecision,
  DurableEvent,
  Item,
  ItemDelta,
  ServerParams,
  Thread,
  TokenUsage,
  Turn,
} from "@harness/protocol";

/** Модель чата одного треда, собранная из durable-событий и эфемерных дельт. Чистые функции — тестируются без DOM. */
export interface ItemView {
  item: Item;
  done: boolean;
  /** Живой текст агента/рассуждений до item/completed. */
  stream: string;
  /** Живой вывод инструмента (toolOutput). */
  output: string;
  /** Когда пришёл item/completed — для длительности шагов. */
  doneAt?: string;
}

export interface TurnView {
  id: string;
  status: Turn["status"];
  error?: string;
  /** Текст сообщения, пока ход ждёт в очереди: элемента у него ещё нет. */
  text?: string;
  startedAt?: string;
  endedAt?: string;
  usage?: TokenUsage;
  /** Ход остановил лимит шагов (P6-01). */
  limit?: number;
}

export type ApprovalRequest = ServerParams<"approval/request">;
export type QuestionRequest = ServerParams<"question/ask">;

/** Токены последнего законченного хода. */
export const lastUsage = (v: ThreadView): TokenUsage | undefined =>
  Object.values(v.turns).findLast((t) => t.usage)?.usage;

export interface ThreadView {
  thread: Thread;
  /** Последний применённый seq: события с seq ≤ lastSeq игнорируются (replay + живой поток). */
  lastSeq: number;
  items: Record<string, ItemView>;
  order: string[];
  turns: Record<string, TurnView>;
  /** Запросы одобрения, ждущие ответа (requestId → запрос). */
  approvals: Record<string, ApprovalRequest>;
  /** Вопросы агента (ask_user), ждущие ответа (requestId → вопрос). */
  questions: Record<string, QuestionRequest>;
}

export function emptyView(thread: Thread): ThreadView {
  return { thread, lastSeq: 0, items: {}, order: [], turns: {}, approvals: {}, questions: {} };
}

export function applyEvent(v: ThreadView, e: DurableEvent): ThreadView {
  if (e.seq <= v.lastSeq || e.threadId !== v.thread.id) return v;
  const next: ThreadView = { ...v, lastSeq: e.seq };
  switch (e.type) {
    case "thread/started":
      next.thread = e.thread;
      break;
    case "thread/archived":
      next.thread = { ...v.thread, archived: true };
      break;
    case "turn/queued":
      if (!v.turns[e.turnId])
        next.turns = { ...v.turns, [e.turnId]: { id: e.turnId, status: "queued", text: e.text } };
      break;
    case "turn/started":
      next.turns = { ...v.turns, [e.turnId]: { id: e.turnId, status: "running", startedAt: e.at } };
      break;
    case "turn/completed": {
      const startedAt = v.turns[e.turnId]?.startedAt;
      next.turns = {
        ...v.turns,
        [e.turnId]: {
          id: e.turnId,
          status: e.status,
          ...(startedAt ? { startedAt } : {}),
          endedAt: e.at,
          ...(e.error !== undefined ? { error: e.error } : {}),
          ...(e.usage ? { usage: e.usage } : {}),
          ...(e.limit ? { limit: e.limit } : {}),
        },
      };
      // ход закрыт — его висящие одобрения больше не актуальны
      next.approvals = Object.fromEntries(
        Object.entries(v.approvals).filter(([, a]) => a.turnId !== e.turnId),
      );
      next.questions = Object.fromEntries(
        Object.entries(v.questions).filter(([, q]) => q.turnId !== e.turnId),
      );
      break;
    }
    case "thread/modeChanged":
      next.thread = { ...v.thread, mode: e.mode };
      break;
    case "thread/effortChanged":
      next.thread = { ...v.thread, effort: e.effort };
      break;
    case "thread/modelChanged":
      next.thread = { ...v.thread, model: e.model };
      break;
    case "thread/webChanged":
      next.thread = { ...v.thread, web: e.on };
      break;
    case "thread/worktreeChanged":
      next.thread = { ...v.thread, worktree: e.worktree };
      break;
    case "item/started": {
      const prev = v.items[e.item.id];
      next.items = {
        ...v.items,
        [e.item.id]: { item: e.item, done: false, stream: prev?.stream ?? "", output: prev?.output ?? "" },
      };
      if (!prev) next.order = [...v.order, e.item.id];
      break;
    }
    case "item/completed": {
      const prev = v.items[e.item.id];
      next.items = {
        ...v.items,
        [e.item.id]: { item: e.item, done: true, stream: "", output: prev?.output ?? "", doneAt: e.at },
      };
      if (!prev) next.order = [...v.order, e.item.id];
      break;
    }
    case "approval/resolved": {
      const { [e.requestId]: _gone, ...rest } = v.approvals;
      next.approvals = rest;
      break;
    }
    case "thread/rewound": {
      // Rewind (P2-05): элемент и всё после него уходят; ходы без элементов — тоже
      const at = v.order.indexOf(e.itemId);
      if (at < 0) break;
      const keep = v.order.slice(0, at);
      next.order = keep;
      next.items = Object.fromEntries(keep.map((id) => [id, v.items[id] as ItemView]));
      const live = new Set(keep.map((id) => v.items[id]?.item.turnId));
      // от этого хода осталась часть: на лимите он уже не стоит
      const cut = v.items[e.itemId]?.item.turnId;
      next.turns = Object.fromEntries(
        Object.entries(v.turns)
          .filter(([id]) => live.has(id))
          .map(([id, t]) => {
            const { limit, ...rest } = t;
            return [id, id === cut || !limit ? rest : t];
          }),
      );
      next.approvals = {};
      next.questions = {};
      break;
    }
  }
  return next;
}

/** Сколько ход ждал человека (одобрения и вопросы): это не время работы агента. */
export function waitedMs(v: ThreadView, turnId: string): number {
  let ms = 0;
  for (const id of v.order) {
    const it = v.items[id];
    if (!it?.doneAt || it.item.turnId !== turnId) continue;
    const asks =
      it.item.type === "approvalRequest" || (it.item.type === "toolCall" && it.item.tool === "ask_user");
    if (asks) ms += Math.max(0, Date.parse(it.doneAt) - Date.parse(it.item.createdAt)) || 0;
  }
  return ms;
}

export function applyDelta(v: ThreadView, d: ItemDelta): ThreadView {
  const it = v.items[d.itemId];
  if (!it || it.done || d.threadId !== v.thread.id) return v;
  const upd: ItemView =
    d.kind === "toolOutput" ? { ...it, output: it.output + d.text } : { ...it, stream: it.stream + d.text };
  return { ...v, items: { ...v.items, [d.itemId]: upd } };
}

export function addApproval(v: ThreadView, req: ApprovalRequest): ThreadView {
  if (req.threadId !== v.thread.id) return v;
  return { ...v, approvals: { ...v.approvals, [req.requestId]: req } };
}

export function removeApproval(v: ThreadView, requestId: string): ThreadView {
  const { [requestId]: _gone, ...rest } = v.approvals;
  return { ...v, approvals: rest };
}

export function addQuestion(v: ThreadView, req: QuestionRequest): ThreadView {
  if (req.threadId !== v.thread.id) return v;
  return { ...v, questions: { ...v.questions, [req.requestId]: req } };
}

export function removeQuestion(v: ThreadView, requestId: string): ThreadView {
  const { [requestId]: _gone, ...rest } = v.questions;
  return { ...v, questions: rest };
}

/** Висящий вопрос для элемента toolCall ask_user. */
export function questionFor(v: ThreadView, itemId: string): QuestionRequest | undefined {
  return Object.values(v.questions).find((q) => q.itemId === itemId);
}

/** Идущий ход (для кнопок «Стоп» и «Вмешаться»). */
export function activeTurn(v: ThreadView): TurnView | undefined {
  return Object.values(v.turns).find((t) => t.status === "running" || t.status === "queued");
}

/** Агент мог менять файлы после этого сообщения: перед каждым изменяющим вызовом он делает снимок. */
export function filesTouchedAfter(v: ThreadView, itemId: string): boolean {
  const at = v.order.indexOf(itemId);
  return v.order.some((id, k) => {
    const i = v.items[id]?.item;
    return at >= 0 && k > at && i?.type === "snapshot" && i.reason === "tool";
  });
}

/** Текст элемента для показа: живой поток, пока элемент не завершён. */
export function itemText(iv: ItemView): string {
  const i = iv.item;
  if (i.type === "agentMessage" || i.type === "reasoning") return iv.done ? i.text : iv.stream || i.text;
  return "";
}

export const DECISION_LABEL: Record<ApprovalDecision, string> = {
  accept: "Разрешено один раз",
  acceptForSession: "Разрешено до конца сессии",
  acceptAlways: "Разрешено всегда для этой папки (сохранено)",
  decline: "Отказано",
  cancel: "Ход отменён",
};

/** Запрос агента к человеку: разрешение или вопрос. */
export type PendingAsk = { approval: ApprovalRequest } | { question: QuestionRequest };

/** Запросы, пришедшие во время догонки: ставятся после replay, кроме уже решённых в нём. */
export function applyAsks(view: ThreadView, asks: PendingAsk[], events: DurableEvent[]): ThreadView {
  return asks.reduce((v, ask) => {
    if ("question" in ask) return v.items[ask.question.itemId]?.done ? v : addQuestion(v, ask.question);
    const { requestId } = ask.approval;
    const resolved = events.some((e) => e.type === "approval/resolved" && e.requestId === requestId);
    return resolved ? v : addApproval(v, ask.approval);
  }, view);
}
