import type { ModelError } from "./errors.js";
import type { ReasoningEffort } from "./reasoning.js";

/** JSON Schema параметров инструмента (как в OpenAI tools). */
export type JsonSchema = Record<string, unknown>;

export interface ToolSchema {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Сырые аргументы — строка JSON, как её прислала модель. */
  arguments: string;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  /** JPEG на диске: в запрос попадает при отправке, чтобы история не держала мегабайты base64 (P4-03). */
  | { type: "image_file"; file: string; tokens: number };

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string | ContentPart[] };

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSchema[];
  toolChoice?: "auto" | "none" | "required";
  reasoningEffort?: ReasoningEffort;
  maxTokens?: number;
  temperature?: number;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  /** Сколько токенов промпта сервер взял из кэша. LM Studio не сообщает. */
  cachedTokens?: number;
  /** Сколько из completionTokens ушло на рассуждения. */
  reasoningTokens?: number;
}

export interface ChatResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  usage: Usage | null;
  timings: { ttftMs: number | null; totalMs: number };
}

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "reasoning"; delta: string }
  | { type: "tool_call"; index: number; name?: string; argumentsDelta: string }
  | { type: "done"; result: ChatResult };

export interface CallOptions {
  signal?: AbortSignal;
  /** Попытка номер `attempt` не удалась, будет ещё одна. */
  onRetry?: (error: ModelError, attempt: number) => void;
}

/** Единый интерфейс модели для ядра. Адаптеры: Chat Completions (основной), позже Responses и Anthropic. */
export interface ModelClient {
  /** Стрим событий; последнее событие — `done` с полным результатом. */
  stream(req: ChatRequest, opts?: CallOptions): AsyncGenerator<StreamEvent, ChatResult>;
  /** Полный ответ (внутри — тот же стрим). */
  chat(req: ChatRequest, opts?: CallOptions): Promise<ChatResult>;
}
