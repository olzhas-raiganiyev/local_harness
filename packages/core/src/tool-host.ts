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
  /** Включён ли «Интернет»: что посоветовать, когда команде нужна сеть (P5-03). */
  web?: boolean;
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
  /** Адреса, которые модель увидела в ответе: открыть их можно без вопроса (P5-04). */
  links?: string[];
  fileChanges?: FileChange[];
  /** Картинки, которые модель увидит вместе с content (P4-03). */
  images?: { file: string; width: number; height: number; tokens: number }[];
}

/**
 * Что ядро ждёт от набора инструментов. Реализация — `@harness/tools` (P1-05);
 * ядро зависит только от этого интерфейса.
 */
export interface ToolHost {
  schemas(): ToolSchema[];
  /** Старый хук: нужна ли карточка одобрения (null — выполнять). Если есть `permission` — не используется. */
  approval?(call: ToolInvocation, ctx: Omit<ToolContext, "onOutput">): ApprovalAction | null;
  /** Правила allow/ask/deny (P2-04): выполнить, отказать с причиной или спросить. */
  permission?(call: ToolInvocation, ctx: Omit<ToolContext, "onOutput">): PermissionCheck;
  /** Сохранить «всегда» (`<разрешение>:<шаблон>` из `ApprovalAction.rule`) для папки треда. */
  remember?(rule: string, ctx: Omit<ToolContext, "onOutput">): void;
  execute(call: ToolInvocation, ctx: ToolContext): Promise<ToolOutcome>;
}

export type PermissionCheck =
  { action: "allow" } | { action: "deny"; reason: string } | { action: "ask"; request: ApprovalAction };

export interface ApprovalRequest {
  threadId: string;
  turnId: string;
  itemId: string;
  requestId: string;
  action: ApprovalAction;
}

/** Мост к клиенту (approval/request). Ход ждёт ответа; signal — прерывание хода. */
export type ApprovalHandler = (req: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalDecision>;
