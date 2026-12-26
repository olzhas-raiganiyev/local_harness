import { z } from "zod";
import {
  AgentMode,
  ApprovalDecision,
  Item,
  ItemId,
  ReasoningEffort,
  Thread,
  ThreadId,
  Timestamp,
  TokenUsage,
  TurnId,
  TurnMode,
  TurnStatus,
  Worktree,
} from "./items.js";

/**
 * Durable-события треда: пишутся в журнал (SQLite, append-only) и имеют монотонный seq.
 * UI после переподключения запрашивает thread/events {after: seq} и получает пропущенное (OpenCode).
 */
const durableBase = {
  seq: z.number().int().nonnegative(),
  threadId: ThreadId,
  at: Timestamp,
};

export const DurableEvent = z.discriminatedUnion("type", [
  z.object({ ...durableBase, type: z.literal("thread/started"), thread: Thread }),
  z.object({ ...durableBase, type: z.literal("thread/archived") }),
  z.object({
    ...durableBase,
    type: z.literal("turn/queued"),
    turnId: TurnId,
    mode: TurnMode,
    text: z.string(),
  }),
  z.object({ ...durableBase, type: z.literal("turn/started"), turnId: TurnId }),
  z.object({
    ...durableBase,
    type: z.literal("turn/completed"),
    turnId: TurnId,
    status: TurnStatus.extract(["completed", "interrupted", "failed"]),
    error: z.string().optional(),
    /** Нет, если сервер не сообщает токены или ход не дошёл до модели (0.13.0). */
    usage: TokenUsage.optional(),
    /** Лимит шагов, на котором ход остановился: задача могла остаться недоделанной (0.23.0). */
    limit: z.number().int().positive().optional(),
  }),
  z.object({ ...durableBase, type: z.literal("item/started"), item: Item }),
  z.object({ ...durableBase, type: z.literal("item/completed"), item: Item }),
  /** Состояние worktree треда изменилось (P2-09): слит, удалён, оставлен. */
  z.object({ ...durableBase, type: z.literal("thread/worktreeChanged"), worktree: Worktree }),
  /** Режим агента изменён (P2-07): действует со следующего хода. */
  z.object({ ...durableBase, type: z.literal("thread/modeChanged"), mode: AgentMode }),
  /** «Интернет» включён или выключен (P5-03): действует со следующего хода. */
  z.object({ ...durableBase, type: z.literal("thread/webChanged"), on: z.boolean() }),
  /** Режим рассуждений сменили (0.19.0): действует со следующего хода. */
  z.object({ ...durableBase, type: z.literal("thread/effortChanged"), effort: ReasoningEffort }),
  /** Тред продолжает другая модель (0.20.0): прежняя уже не загружена или человек выбрал другую. */
  z.object({ ...durableBase, type: z.literal("thread/modelChanged"), model: z.string() }),
  /** История обрезана: элемент `itemId` и всё после него убраны (P2-05, Rewind). */
  z.object({
    ...durableBase,
    type: z.literal("thread/rewound"),
    itemId: ItemId,
    /** Снимок, к которому вернулись файлы (если откатывались). */
    tree: z.string().optional(),
  }),
  z.object({
    ...durableBase,
    type: z.literal("approval/resolved"),
    requestId: z.string(),
    decision: ApprovalDecision,
  }),
]);
export type DurableEvent = z.infer<typeof DurableEvent>;
export type DurableEventType = DurableEvent["type"];

/**
 * Эфемерная дельта: стрим текста, рассуждений, аргументов или вывода инструмента.
 * Не пишется в журнал и не попадает в replay: итог приходит в item/completed.
 */
export const ItemDelta = z.object({
  threadId: ThreadId,
  turnId: TurnId,
  itemId: ItemId,
  kind: z.enum(["text", "reasoning", "toolArguments", "toolOutput"]),
  text: z.string(),
});
export type ItemDelta = z.infer<typeof ItemDelta>;
