import type { ApprovalAction } from "@harness/protocol";

/**
 * Контракт совпадает со структурой `ToolHost` из `@harness/core` (D-027):
 * tools не зависит от core, core принимает этот объект как есть.
 */
export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolInvocation {
  callId: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolContext {
  threadId: string;
  turnId: string;
  /** Рабочая папка треда — граница для путей и песочницы. */
  cwd: string;
  signal: AbortSignal;
  onOutput: (chunk: string) => void;
}

export interface FileChange {
  path: string;
  kind: "create" | "modify" | "delete" | "move";
  diff?: string;
  movedTo?: string;
}

/** Каналы OpenCode: content — модели, metadata — карточке UI, fileChanges — review-панели. */
export interface ToolOutcome {
  content: string;
  isError?: boolean;
  metadata?: Record<string, unknown>;
  fileChanges?: FileChange[];
}

export interface ToolHostLike {
  schemas(): ToolSchema[];
  approval?(call: ToolInvocation, ctx: Omit<ToolContext, "onOutput">): ApprovalAction | null;
  execute(call: ToolInvocation, ctx: ToolContext): Promise<ToolOutcome>;
}

/** Ошибка, понятная модели: что не так и как исправить. Не traceback. */
export class ToolError extends Error {
  override name = "ToolError";
}
