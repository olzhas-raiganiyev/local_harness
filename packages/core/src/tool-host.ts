import type { ToolSchema } from "@harness/model";
import type { ApprovalAction, ApprovalDecision } from "@harness/protocol";

/** Вызов, уже прошедший проверку аргументов по схеме. */
export interface ToolInvocation {
  callId: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolContext {
  threadId: string;
  turnId: string;
  /** Рабочая папка треда (абсолютный путь). */
  cwd: string;
  /** Срабатывает при прерывании хода: инструмент обязан остановиться. */
  signal: AbortSignal;
  /** Живой вывод для UI (эфемерная дельта toolOutput). */
  onOutput: (chunk: string) => void;
}

export interface FileChange {
  path: string;
  kind: "create" | "modify" | "delete" | "move";
  diff?: string;
  movedTo?: string;
}

/** Результат по каналам OpenCode: content — модели, metadata — карточке UI. */
export interface ToolOutcome {
  content: string;
  isError?: boolean;
  metadata?: Record<string, unknown>;
  fileChanges?: FileChange[];
}

/**
 * Что ядро ждёт от набора инструментов. Реализация — `@harness/tools` (P1-05);
 * ядро зависит только от этого интерфейса.
 */
export interface ToolHost {
  schemas(): ToolSchema[];
  /** Нужна ли этому вызову карточка одобрения. null — выполнять сразу. Правила allow/ask/deny — P2-04. */
  approval?(call: ToolInvocation, ctx: Omit<ToolContext, "onOutput">): ApprovalAction | null;
  execute(call: ToolInvocation, ctx: ToolContext): Promise<ToolOutcome>;
}

export interface ApprovalRequest {
  threadId: string;
  turnId: string;
  itemId: string;
  requestId: string;
  action: ApprovalAction;
}

/** Мост к клиенту (approval/request). Ход ждёт ответа; signal — прерывание хода. */
export type ApprovalHandler = (req: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalDecision>;
