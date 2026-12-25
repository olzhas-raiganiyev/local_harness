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
  /** Включён ли «Интернет»: что посоветовать, когда команде нужна сеть (P5-03). */
  web?: boolean;
  onOutput: (chunk: string) => void;
}

export interface FileChange {
  path: string;
  kind: "create" | "modify" | "delete" | "move";
  diff?: string;
  movedTo?: string;
}

/** Картинка для модели: уменьшенная копия на диске, не меняется вместе с исходным файлом (P4-03). */
export interface ImageRef {
  file: string;
  width: number;
  height: number;
  /** Своя оценка: сервер картинки в prompt_tokens не считает. */
  tokens: number;
}

/** Картинка от инструмента, ещё не сохранённая: воркер писать наружу не может, сохраняет хост. */
export interface RawImage {
  /** JPEG в base64. */
  data: string;
  width: number;
  height: number;
}

/** Каналы OpenCode: content — модели, metadata — карточке UI, fileChanges — review-панели. */
export interface ToolOutcome {
  content: string;
  isError?: boolean;
  metadata?: Record<string, unknown>;
  fileChanges?: FileChange[];
  /** Картинки, которые увидит модель вместе с content. */
  images?: ImageRef[];
  /** Внутри пакета: хост сохраняет их и отдаёт как images. */
  rawImages?: RawImage[];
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
